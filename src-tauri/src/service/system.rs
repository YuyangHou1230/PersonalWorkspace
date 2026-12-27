use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::repo;
use crate::service::{backup, mcp as mcp_service, vault};
use crate::state::{AppCore, VaultSession};
use rusqlite::params;

pub fn settings_from_conn(conn: &rusqlite::Connection) -> SettingsResponse {
    SettingsResponse {
        auto_lock_minutes: repo::get_setting_i64(conn, "auto_lock_minutes", 5),
        backup_dir: repo::get_setting_opt_string(conn, "backup_dir"),
        backup_schedule_enabled: repo::get_setting_bool(conn, "backup_schedule_enabled", true),
        backup_retention_count: repo::get_setting_i64(conn, "backup_retention_count", 30),
        mcp_audit_retention_days: repo::get_setting_i64(conn, "mcp_audit_retention_days", 30),
        trash_retention_days: 30,
        mcp_bridge_pipe_name: crate::mcp::pipe_name(),
    }
}

pub fn settings_get(core: &AppCore) -> ApiResult<SettingsResponse> {
    core.with_conn(|conn| Ok(settings_from_conn(conn)))
}

pub fn settings_update(core: &AppCore, req: SettingsUpdateRequest) -> ApiResult<SettingsResponse> {
    if let Some(minutes) = req.auto_lock_minutes {
        if !matches!(minutes, 1 | 5 | 10 | 15) {
            return Err(ApiError::validation("自动锁定时间只能为 1、5、10 或 15 分钟"));
        }
    }
    if let Some(count) = req.backup_retention_count {
        if !(1..=30).contains(&count) {
            return Err(ApiError::validation("备份保留数量必须在 1 到 30 之间"));
        }
    }
    if let Some(days) = req.mcp_audit_retention_days {
        if !(1..=30).contains(&days) {
            return Err(ApiError::validation("审计日志保留天数必须在 1 到 30 之间"));
        }
    }
    let validated_backup_dir = match &req.backup_dir {
        Some(Some(dir)) => Some(backup::validate_backup_dir_setting(dir)?),
        _ => None,
    };
    let response = core.with_tx(|conn| {
        if let Some(minutes) = req.auto_lock_minutes {
            repo::set_setting_raw(conn, "auto_lock_minutes", &serde_json::json!(minutes))?;
        }
        if let Some(value) = &validated_backup_dir {
            repo::set_setting_raw(conn, "backup_dir", &serde_json::json!(value))?;
        } else if req.backup_dir.as_ref().map(|dir| dir.is_none()).unwrap_or(false) {
            conn.execute("DELETE FROM settings WHERE key = 'backup_dir'", [])?;
        }
        if let Some(enabled) = req.backup_schedule_enabled {
            repo::set_setting_raw(conn, "backup_schedule_enabled", &serde_json::json!(enabled))?;
        }
        if let Some(count) = req.backup_retention_count {
            repo::set_setting_raw(conn, "backup_retention_count", &serde_json::json!(count))?;
        }
        if let Some(days) = req.mcp_audit_retention_days {
            repo::set_setting_raw(conn, "mcp_audit_retention_days", &serde_json::json!(days))?;
        }
        Ok(settings_from_conn(conn))
    })?;
    {
        let mut session = core.vault.lock().map_err(|_| ApiError::internal())?;
        if let Some(minutes) = req.auto_lock_minutes {
            session.auto_lock_minutes = minutes;
            if session.unlocked {
                session.auto_lock_at = Some(
                    (chrono::Utc::now() + chrono::Duration::minutes(minutes))
                        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                );
            }
        }
    }
    core.emit_vault_status();
    Ok(response)
}

pub fn app_bootstrap(core: &AppCore) -> ApiResult<AppBootstrapResponse> {
    let schema_version = core.with_conn(|conn| crate::db::read_meta_int(conn))?;
    let migration = core
        .migration
        .lock()
        .map_err(|_| ApiError::internal())?
        .clone();
    let vault_status = core.vault_status_snapshot()?;
    let settings = settings_get(core)?;
    let backup_status = backup::backup_status(core)?;
    let unlocked = core.is_unlocked();
    let counts = core.with_conn(|conn| {
        let creds_total = repo::count_credentials_present(conn);
        let truncated = repo::count_table_rows(conn, "attachments").min(0);
        let _ = truncated;
        Ok(BootstrapCountsDto {
            notes: repo::count_items_by_type(conn, ItemType::Note, false),
            software: repo::count_items_by_type(conn, ItemType::Software, false),
            credentials: if unlocked { creds_total } else { 0 },
            attachments: repo::count_table_rows(conn, "attachments"),
            trash_items: repo::count_trash_items(conn),
        })
    })?;
    let locked_credential_items_present = if unlocked {
        false
    } else {
        core.with_conn(|conn| Ok(repo::count_credentials_present(conn) > 0))?
    };
    Ok(AppBootstrapResponse {
        workspace_path: core.paths.root.to_string_lossy().to_string(),
        database_path: core.paths.db_path.to_string_lossy().to_string(),
        schema_version,
        app_version: core.app_version.clone(),
        platform: "windows".to_string(),
        vault: vault_status,
        settings,
        backup: backup_status,
        counts,
        migration: MigrationInfoDto {
            current_schema_version: migration.current_schema_version,
            applied_this_launch: migration.applied_this_launch,
            pre_migration_snapshot_path: migration.pre_migration_snapshot_path,
        },
        locked_credential_items_present,
    })
}

pub fn touch_vault(core: &AppCore) -> ApiResult<VaultStatusResponse> {
    core.touch_user_activity();
    vault::vault_status(core)
}

pub fn shortcut_get(core: &AppCore) -> ApiResult<ShortcutStatusDto> {
    let state = core.shortcut.lock().map_err(|_| ApiError::internal())?;
    Ok(ShortcutStatusDto {
        accelerator: state.accelerator.clone(),
        registered: state.registered,
        error_code: state.error_code.clone(),
    })
}

pub fn shortcut_update(core: &AppCore, req: ShortcutUpdateRequest) -> ApiResult<ShortcutStatusDto> {
    crate::shortcut::validate_accelerator(&req.accelerator)?;
    crate::shortcut::apply_shortcut(core, &req.accelerator)?;
    shortcut_get(core)
}

pub fn vault_session_snapshot_is_unlocked(core: &AppCore) -> bool {
    core.is_unlocked()
}

pub fn mcp_bridge_info(core: &AppCore) -> McpBridgeInfoDto {
    mcp_service::bridge_info(core)
}

pub fn update_auto_lock_via_service(core: &AppCore, minutes: i64) -> ApiResult<VaultStatusResponse> {
    let _current = settings_get(core)?;
    let req = SettingsUpdateRequest {
        auto_lock_minutes: Some(minutes),
        backup_dir: None,
        backup_schedule_enabled: None,
        backup_retention_count: None,
        mcp_audit_retention_days: None,
    };
    settings_update(core, req)?;
    vault::vault_status(core)
}

pub fn reset_session_after_restore(core: &AppCore) -> ApiResult<()> {
    let envelope = core.with_conn(|conn| repo::get_vault_envelope_optional(conn))?;
    let auto_lock = core.with_conn(|conn| Ok(repo::get_setting_i64(conn, "auto_lock_minutes", 5)))?;
    let mut session = core.vault.lock().map_err(|_| ApiError::internal())?;
    *session = VaultSession::locked_default();
    session.auto_lock_minutes = auto_lock;
    if let Some(env) = envelope {
        session.initialized = true;
        session.vault_id = Some(env.vault_id);
        session.envelope_version = Some(env.envelope_version);
        session.rotated_at = env.rotated_at;
    }
    Ok(())
}

pub fn count_all_items(conn: &rusqlite::Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM items", params![], |row| row.get(0))
        .unwrap_or(0)
}
