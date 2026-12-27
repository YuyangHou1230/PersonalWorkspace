use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::repo;
use crate::security::{
    self, derive_kdf_key, random_bytes, unwrap_dek, wrap_new_dek, KdfParams, VaultEnvelopeRow,
    KEY_LEN, NONCE_LEN, SALT_LEN,
};
use crate::state::AppCore;
use rusqlite::params;
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

pub fn validate_master_password_shape(password: &str) -> ApiResult<()> {
    let count = char_count(password);
    if !(12..=256).contains(&count) {
        return Err(ApiError::from_code("WEAK_MASTER_PASSWORD"));
    }
    Ok(())
}

fn derive_backup_key(password: &str, envelope: &VaultEnvelopeRow) -> ApiResult<Zeroizing<[u8; 32]>> {
    derive_kdf_key(password, &envelope.backup_kdf_salt, &envelope.backup_kdf)
}

pub fn vault_status(core: &AppCore) -> ApiResult<VaultStatusResponse> {
    core.vault_status_snapshot()
}

pub fn vault_setup(core: &AppCore, req: VaultSetupRequest) -> ApiResult<VaultStatusResponse> {
    if req.master_password != req.master_password_confirm {
        return Err(ApiError::from_code("MASTER_PASSWORD_MISMATCH"));
    }
    validate_master_password_shape(&req.master_password)?;

    let existing = core.with_conn(|conn| repo::get_vault_envelope_optional(conn))?;
    if existing.is_some() {
        return Err(ApiError::from_code("VAULT_ALREADY_INITIALIZED"));
    }

    let vault_id = new_id();
    let kdf = KdfParams::default();
    let backup_kdf = KdfParams::default();
    let kdf_salt = random_bytes(SALT_LEN);
    let backup_kdf_salt = random_bytes(SALT_LEN);
    let mut dek = Zeroizing::new([0u8; 32]);
    dek.copy_from_slice(&random_bytes(KEY_LEN));

    let kek = derive_kdf_key(&req.master_password, &kdf_salt, &kdf)?;
    let backup_key = derive_kdf_key(&req.master_password, &backup_kdf_salt, &backup_kdf)?;
    let (wrapped_dek, wrap_nonce) = wrap_new_dek(
        &vault_id,
        1,
        &kdf,
        &kdf_salt,
        &backup_kdf,
        &backup_kdf_salt,
        &dek,
        &kek,
    )?;
    let now = now_iso();
    let row = VaultEnvelopeRow {
        vault_id: vault_id.clone(),
        envelope_version: 1,
        kdf_salt,
        kdf,
        wrapped_dek,
        wrap_nonce,
        backup_kdf_salt,
        backup_kdf,
        created_at: now.clone(),
        updated_at: now.clone(),
        rotated_at: None,
    };
    core.with_tx(|conn| {
        if repo::get_vault_envelope_optional(conn)?.is_some() {
            return Err(ApiError::from_code("VAULT_ALREADY_INITIALIZED"));
        }
        repo::insert_vault_envelope(conn, &row)
    })?;
    {
        let mut session = core.vault.lock().map_err(|_| ApiError::internal())?;
        session.initialized = true;
        session.unlocked = true;
        session.vault_id = Some(vault_id);
        session.dek = Some(dek);
        session.backup_key = Some(backup_key);
        session.unlocked_at = Some(now);
        session.envelope_version = Some(1);
        session.rotated_at = None;
        session.last_activity = Some(Instant::now());
        session.auto_lock_at = Some(
            (chrono::Utc::now() + chrono::Duration::minutes(session.auto_lock_minutes.max(1)))
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        );
        session.failed_attempts = 0;
        session.backoff_until = None;
    }
    core.emit_vault_unlocked();
    vault_status(core)
}

pub fn vault_unlock(core: &AppCore, req: VaultUnlockRequest) -> ApiResult<VaultStatusResponse> {
    let password = Zeroizing::new(req.master_password);
    let envelope = core
        .with_conn(|conn| repo::get_vault_envelope_optional(conn))?
        .ok_or_else(ApiError::vault_not_initialized)?;

    {
        let session = core.vault.lock().map_err(|_| ApiError::internal())?;
        if let Some(until) = session.backoff_until {
            let now = Instant::now();
            if until > now {
                let remaining_ms = until.duration_since(now).as_millis() as i64;
                let secs = ((remaining_ms + 999) / 1000).max(1);
                return Err(ApiError::master_password_incorrect(format!(
                    "主密码不正确，请在 {} 秒后重试",
                    secs
                )));
            }
        }
    }

    if char_count(password.as_str()) > 256 || password.is_empty() {
        return Err(ApiError::master_password_incorrect("主密码不正确，请重试"));
    }

    let result = (|| -> ApiResult<(Zeroizing<[u8; 32]>, Zeroizing<[u8; 32]>)> {
        let kek = derive_kdf_key(password.as_str(), &envelope.kdf_salt, &envelope.kdf)?;
        let dek = unwrap_dek(&envelope, &kek)?;
        let backup_key = derive_backup_key(password.as_str(), &envelope)?;
        Ok((dek, backup_key))
    })();

    match result {
        Ok((dek, backup_key)) => {
            let now = now_iso();
            {
                let mut session = core.vault.lock().map_err(|_| ApiError::internal())?;
                session.initialized = true;
                session.unlocked = true;
                session.vault_id = Some(envelope.vault_id.clone());
                session.dek = Some(dek);
                session.backup_key = Some(backup_key);
                session.unlocked_at = Some(now);
                session.envelope_version = Some(envelope.envelope_version);
                session.rotated_at = envelope.rotated_at.clone();
                session.failed_attempts = 0;
                session.backoff_until = None;
                session.last_activity = Some(Instant::now());
                session.auto_lock_at = Some(
                    (chrono::Utc::now()
                        + chrono::Duration::minutes(session.auto_lock_minutes.max(1)))
                    .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                );
            }
            core.emit_vault_unlocked();
            vault_status(core)
        }
        Err(_) => {
            let mut session = core.vault.lock().map_err(|_| ApiError::internal())?;
            session.failed_attempts = session.failed_attempts.saturating_add(1);
            if session.failed_attempts >= 5 {
                let step = (session.failed_attempts - 5) / 5;
                let secs = (1 + step * 2).min(10) as u64;
                session.backoff_until = Some(Instant::now() + Duration::from_secs(secs));
                return Err(ApiError::master_password_incorrect(format!(
                    "主密码不正确，请在 {} 秒后重试",
                    secs
                )));
            }
            Err(ApiError::master_password_incorrect(
                "主密码不正确，请重试",
            ))
        }
    }
}

pub fn vault_lock(core: &AppCore) -> ApiResult<VaultStatusResponse> {
    core.lock_vault(VaultLockReason::Manual)
}

pub fn vault_change_master_password(
    core: &AppCore,
    req: VaultChangeMasterPasswordRequest,
) -> ApiResult<VaultChangeMasterPasswordResponse> {
    core.require_unlocked()?;
    if req.new_password != req.confirm_new_password {
        return Err(ApiError::from_code("MASTER_PASSWORD_MISMATCH"));
    }
    validate_master_password_shape(&req.new_password)?;
    if req.new_password == req.current_password {
        return Err(ApiError::from_code("MASTER_PASSWORD_UNCHANGED"));
    }
    let current_password = Zeroizing::new(req.current_password);
    let new_password = Zeroizing::new(req.new_password);
    let old_envelope = core
        .with_conn(|conn| repo::get_vault_envelope_optional(conn))?
        .ok_or_else(ApiError::vault_not_initialized)?;

    let old_kek = derive_kdf_key(
        current_password.as_str(),
        &old_envelope.kdf_salt,
        &old_envelope.kdf,
    )?;
    let dek = unwrap_dek(&old_envelope, &old_kek).map_err(|_| {
        ApiError::master_password_incorrect("当前主密码不正确，请重试")
    })?;
    // Confirm the password also matches the active session key.
    {
        let session = core.vault.lock().map_err(|_| ApiError::internal())?;
        let active = session.dek_ref()?;
        if !security::constant_time_eq(&*active, &*dek) {
            return Err(ApiError::master_password_incorrect(
                "当前主密码不正确，请重试",
            ));
        }
    }
    let old_backup_key = {
        let session = core.vault.lock().map_err(|_| ApiError::internal())?;
        Zeroizing::new(*session.backup_key_ref()?)
    };

    let new_kdf = KdfParams::default();
    let new_backup_kdf = KdfParams::default();
    let new_kdf_salt = random_bytes(SALT_LEN);
    let new_backup_kdf_salt = random_bytes(SALT_LEN);
    let new_version = old_envelope.envelope_version + 1;
    let new_kek = derive_kdf_key(new_password.as_str(), &new_kdf_salt, &new_kdf)?;
    let (new_wrapped, new_nonce) = wrap_new_dek(
        &old_envelope.vault_id,
        new_version,
        &new_kdf,
        &new_kdf_salt,
        &new_backup_kdf,
        &new_backup_kdf_salt,
        &*dek,
        &new_kek,
    )?;
    let new_backup_key = derive_kdf_key(
        new_password.as_str(),
        &new_backup_kdf_salt,
        &new_backup_kdf,
    )?;
    let now = now_iso();
    let new_envelope = VaultEnvelopeRow {
        vault_id: old_envelope.vault_id.clone(),
        envelope_version: new_version,
        kdf_salt: new_kdf_salt,
        kdf: new_kdf,
        wrapped_dek: new_wrapped,
        wrap_nonce: new_nonce,
        backup_kdf_salt: new_backup_kdf_salt,
        backup_kdf: new_backup_kdf,
        created_at: old_envelope.created_at.clone(),
        updated_at: now.clone(),
        rotated_at: Some(now),
    };
    core.with_tx(|conn| repo::update_vault_envelope(conn, &new_envelope))?;
    {
        let mut session = core.vault.lock().map_err(|_| ApiError::internal())?;
        session.backup_key = Some(new_backup_key);
        session.envelope_version = Some(new_version);
        session.rotated_at = new_envelope.rotated_at.clone();
    }

    let backup = match crate::service::backup::create_backup(core, BackupKind::PostPasswordChange) {
        Ok(b) => b,
        Err(_) => {
            let _ = core.with_tx(|conn| repo::update_vault_envelope(conn, &old_envelope));
            if let Ok(mut session) = core.vault.lock() {
                session.backup_key = Some(old_backup_key);
                session.envelope_version = Some(old_envelope.envelope_version);
                session.rotated_at = old_envelope.rotated_at.clone();
            }
            return Err(ApiError::from_code("MASTER_PASSWORD_CHANGE_BACKUP_FAILED"));
        }
    };
    core.emit_vault_status();
    Ok(VaultChangeMasterPasswordResponse {
        changed: true,
        backup,
        vault: vault_status(core)?,
    })
}

pub fn vault_update_auto_lock(
    core: &AppCore,
    req: VaultUpdateAutoLockRequest,
) -> ApiResult<VaultStatusResponse> {
    if !matches!(req.minutes, 1 | 5 | 10 | 15) {
        return Err(ApiError::validation("自动锁定时间只能为 1、5、10 或 15 分钟"));
    }
    core.with_tx(|conn| {
        repo::set_setting_raw(conn, "auto_lock_minutes", &serde_json::json!(req.minutes))
    })?;
    {
        let mut session = core.vault.lock().map_err(|_| ApiError::internal())?;
        session.auto_lock_minutes = req.minutes;
        if session.unlocked {
            session.auto_lock_at = Some(
                (chrono::Utc::now() + chrono::Duration::minutes(req.minutes))
                    .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            );
        }
    }
    core.emit_vault_status();
    vault_status(core)
}

pub fn read_envelope_for_backup(core: &AppCore) -> ApiResult<VaultEnvelopeRow> {
    core.with_conn(|conn| repo::get_vault_envelope_optional(conn))?
        .ok_or_else(ApiError::vault_not_initialized)
}

pub fn count_envelope_rows(conn: &rusqlite::Connection) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM vault_key_envelopes",
        params![],
        |row| row.get(0),
    )
    .unwrap_or(0)
}
