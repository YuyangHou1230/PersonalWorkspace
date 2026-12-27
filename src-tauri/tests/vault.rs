mod common;

use common::{scan_dir_for_bytes, TestCore};
use personal_workspace_lib::domain::*;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::service::{backup, credentials, vault};
use personal_workspace_lib::state::lock_if_idle;
use std::time::{Duration, Instant};

#[test]
fn vault_setup_requires_confirmation_and_never_stores_plaintext() {
    let tc = TestCore::new();
    let err = vault::vault_setup(
        &tc.core(),
        VaultSetupRequest {
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
            master_password_confirm: "different-password-12345".to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "MASTER_PASSWORD_MISMATCH");
    let err = vault::vault_setup(
        &tc.core(),
        VaultSetupRequest {
            master_password: "short".to_string(),
            master_password_confirm: "short".to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "WEAK_MASTER_PASSWORD");
    tc.setup_vault();
    let status = vault::vault_status(&tc.core()).unwrap();
    assert_eq!(status.vault_state, VaultState::Unlocked);
    assert_eq!(status.envelope_version, Some(1));
    let hits = scan_dir_for_bytes(&tc.data_dir, common::TEST_MASTER_PASSWORD.as_bytes());
    assert!(hits.is_empty(), "master password must not appear on disk: {:?}", hits);
}

#[test]
fn vault_wrong_password_and_lock_hide_credentials() {
    let tc = TestCore::new();
    tc.setup_vault();
    let credential = tc.create_credential(
        "示例站点",
        "password",
        common::TEST_CREDENTIAL_SECRET,
    );
    vault::vault_lock(&tc.core()).unwrap();
    let status = vault::vault_status(&tc.core()).unwrap();
    assert_eq!(status.vault_state, VaultState::Locked);
    let err = credentials::credential_get(
        &tc.core(),
        ItemIdRequest {
            item_id: credential.item_id.clone(),
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "VAULT_LOCKED");
    let err = vault::vault_unlock(
        &tc.core(),
        VaultUnlockRequest {
            master_password: "wrong-master-password-000".to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "MASTER_PASSWORD_INCORRECT");
    vault::vault_unlock(
        &tc.core(),
        VaultUnlockRequest {
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    let detail = credentials::credential_get(
        &tc.core(),
        ItemIdRequest {
            item_id: credential.item_id.clone(),
        },
    )
    .unwrap();
    assert_eq!(detail.secret_fields.len(), 1);
    assert_eq!(detail.secret_fields[0].field, "password");
    assert!(detail.secret_fields[0].is_set);
    assert!(!serde_json::to_string(&detail).unwrap().contains(common::TEST_CREDENTIAL_SECRET));
}

#[test]
fn credential_secret_roundtrip_and_update_does_not_store_old_values() {
    let tc = TestCore::new();
    tc.setup_vault();
    let credential = tc.create_credential(
        "示例站点",
        "password",
        common::TEST_CREDENTIAL_SECRET,
    );
    let revealed = credentials::credential_reveal_field(
        &tc.core(),
        CredentialRevealFieldRequest {
            item_id: credential.item_id.clone(),
            field_key: "password".to_string(),
        },
    )
    .unwrap();
    assert_eq!(revealed.value, common::TEST_CREDENTIAL_SECRET);
    let updated = credentials::credential_update(
        &tc.core(),
        CredentialUpdateRequest {
            item_id: credential.item_id.clone(),
            expected_version: credential.version,
            title: None,
            credential_kind: None,
            login_url: None,
            username: None,
            email: None,
            private_notes: None,
            folder_id: None,
            tag_ids: None,
            upsert_fields: Some(vec![SecretFieldInputDto {
                field_key: "password".to_string(),
                label: "密码".to_string(),
                field_type: SecretFieldType::Password,
                value: common::TEST_CREDENTIAL_SECRET_NEW.to_string(),
            }]),
            remove_field_keys: None,
            favorite: None,
        },
    )
    .unwrap();
    assert_eq!(updated.version, credential.version + 1);
    let revealed_new = credentials::credential_reveal_field(
        &tc.core(),
        CredentialRevealFieldRequest {
            item_id: credential.item_id.clone(),
            field_key: "password".to_string(),
        },
    )
    .unwrap();
    assert_eq!(revealed_new.value, common::TEST_CREDENTIAL_SECRET_NEW);
    let history = credentials::credential_history(
        &tc.core(),
        ItemIdRequest {
            item_id: credential.item_id.clone(),
        },
    )
    .unwrap();
    let serialized = serde_json::to_string(&history).unwrap();
    assert!(!serialized.contains(common::TEST_CREDENTIAL_SECRET));
    assert!(!serialized.contains(common::TEST_CREDENTIAL_SECRET_NEW));
    assert!(history.entries.iter().any(|e| e.action == CredentialChangeAction::SecretsUpdated));
    let old_hits = scan_dir_for_bytes(&tc.data_dir, common::TEST_CREDENTIAL_SECRET.as_bytes());
    assert!(old_hits.is_empty(), "old secret plaintext on disk: {:?}", old_hits);
    let new_hits = scan_dir_for_bytes(&tc.data_dir, common::TEST_CREDENTIAL_SECRET_NEW.as_bytes());
    assert!(new_hits.is_empty(), "new secret plaintext on disk: {:?}", new_hits);
    vault::vault_lock(&tc.core()).unwrap();
    let err = credentials::credential_reveal_field(
        &tc.core(),
        CredentialRevealFieldRequest {
            item_id: credential.item_id,
            field_key: "password".to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "VAULT_LOCKED");
}

#[test]
fn master_password_change_invalidates_old_and_creates_new_backup() {
    let tc = TestCore::new();
    tc.setup_vault();
    let credential = tc.create_credential(
        "示例站点",
        "password",
        common::TEST_CREDENTIAL_SECRET,
    );
    let old_backup = backup::create_backup(&tc.core(), BackupKind::Manual).unwrap();
    let changed = vault::vault_change_master_password(
        &tc.core(),
        VaultChangeMasterPasswordRequest {
            current_password: common::TEST_MASTER_PASSWORD.to_string(),
            new_password: common::TEST_MASTER_PASSWORD_NEW.to_string(),
            confirm_new_password: common::TEST_MASTER_PASSWORD_NEW.to_string(),
        },
    )
    .unwrap();
    assert!(changed.changed);
    assert!(changed.backup.verified);
    assert_eq!(changed.vault.envelope_version, Some(2));
    vault::vault_lock(&tc.core()).unwrap();
    let old_unlock = vault::vault_unlock(
        &tc.core(),
        VaultUnlockRequest {
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(old_unlock.code, "MASTER_PASSWORD_INCORRECT");
    vault::vault_unlock(
        &tc.core(),
        VaultUnlockRequest {
            master_password: common::TEST_MASTER_PASSWORD_NEW.to_string(),
        },
    )
    .unwrap();
    let revealed = credentials::credential_reveal_field(
        &tc.core(),
        CredentialRevealFieldRequest {
            item_id: credential.item_id,
            field_key: "password".to_string(),
        },
    )
    .unwrap();
    assert_eq!(revealed.value, common::TEST_CREDENTIAL_SECRET);

    // Old backup requires the old master password.
    let old_with_new = backup::backup_restore_preview(
        &tc.core(),
        BackupRestorePreviewRequest {
            backup_path: old_backup.file_path.clone(),
            master_password: common::TEST_MASTER_PASSWORD_NEW.to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(old_with_new.code, "BACKUP_PASSWORD_INCORRECT");
    let old_with_old = backup::backup_restore_preview(
        &tc.core(),
        BackupRestorePreviewRequest {
            backup_path: old_backup.file_path.clone(),
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    backup::backup_restore_cancel(
        &tc.core(),
        BackupRestoreCancelRequest {
            preview_id: old_with_old.preview_id,
        },
    )
    .unwrap();
    // New backup requires the new master password.
    let new_with_old = backup::backup_restore_preview(
        &tc.core(),
        BackupRestorePreviewRequest {
            backup_path: changed.backup.file_path.clone(),
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(new_with_old.code, "BACKUP_PASSWORD_INCORRECT");
    let new_with_new = backup::backup_restore_preview(
        &tc.core(),
        BackupRestorePreviewRequest {
            backup_path: changed.backup.file_path,
            master_password: common::TEST_MASTER_PASSWORD_NEW.to_string(),
        },
    )
    .unwrap();
    assert!(new_with_new.vault_present);
    backup::backup_restore_cancel(
        &tc.core(),
        BackupRestoreCancelRequest {
            preview_id: new_with_new.preview_id,
        },
    )
    .unwrap();
}

#[test]
fn password_generate_respects_charset_and_exclusion() {
    let generated = credentials::password_generate(PasswordGenerateRequest {
        length: 32,
        include_uppercase: true,
        include_lowercase: true,
        include_digits: true,
        include_symbols: true,
        exclude_ambiguous: Some(true),
    })
    .unwrap();
    assert_eq!(generated.value.chars().count(), 32);
    assert!(generated.value.chars().any(|c| c.is_ascii_uppercase()));
    assert!(generated.value.chars().any(|c| c.is_ascii_lowercase()));
    assert!(generated.value.chars().any(|c| c.is_ascii_digit()));
    assert!(generated.value.chars().any(|c| !c.is_ascii_alphanumeric()));
    for forbidden in ['0', 'O', '1', 'l', 'I'] {
        assert!(!generated.value.contains(forbidden));
    }
    let err = credentials::password_generate(PasswordGenerateRequest {
        length: 20,
        include_uppercase: false,
        include_lowercase: false,
        include_digits: false,
        include_symbols: false,
        exclude_ambiguous: None,
    })
    .unwrap_err();
    assert_eq!(err.code, "VALIDATION_FAILED");
}

#[test]
fn auto_lock_timeout_and_session_lock_trigger_lock() {
    let tc = TestCore::new();
    tc.setup_vault();
    {
        let core = tc.core();
        let mut session = core.vault.lock().unwrap();
        session.last_activity = Some(Instant::now() - Duration::from_secs(3600));
    }
    let locked = lock_if_idle(&tc.core()).unwrap();
    assert!(locked);
    assert_eq!(vault::vault_status(&tc.core()).unwrap().vault_state, VaultState::Locked);
}

#[test]
fn clipboard_clear_condition_preserves_other_text() {
    let secret = common::TEST_CREDENTIAL_SECRET;
    assert!(personal_workspace_lib::security::clipboard_should_clear(
        Some(secret),
        secret
    ));
    assert!(!personal_workspace_lib::security::clipboard_should_clear(
        Some("用户后来复制的普通文字"),
        secret
    ));
    assert!(!personal_workspace_lib::security::clipboard_should_clear(
        None,
        secret
    ));
}

#[test]
fn clipboard_timer_is_bound_to_latest_generation() {
    let secret = common::TEST_CREDENTIAL_SECRET;
    assert!(personal_workspace_lib::security::clipboard_timer_should_clear(
        2,
        2,
        Some(secret),
        secret
    ));
    // Older timer for the same secret must not clear a newer copy generation.
    assert!(!personal_workspace_lib::security::clipboard_timer_should_clear(
        1,
        2,
        Some(secret),
        secret
    ));
    // User copied ordinary text in the meantime.
    assert!(!personal_workspace_lib::security::clipboard_timer_should_clear(
        2,
        2,
        Some("用户后来复制的普通文字"),
        secret
    ));
    assert!(!personal_workspace_lib::security::clipboard_timer_should_clear(
        2,
        2,
        None,
        secret
    ));
}

#[test]
fn credential_favorite_create_update_list_and_lock() {
    let tc = TestCore::new();
    tc.setup_vault();
    let created = credentials::credential_create(
        &tc.core(),
        CredentialCreateRequest {
            title: "收藏凭据".to_string(),
            credential_kind: CredentialKind::Login,
            login_url: Some("https://example.invalid/login".to_string()),
            username: Some("demo-user".to_string()),
            email: None,
            private_notes: None,
            folder_id: None,
            tag_ids: Vec::new(),
            fields: vec![SecretFieldInputDto {
                field_key: "password".to_string(),
                label: "密码".to_string(),
                field_type: SecretFieldType::Password,
                value: common::TEST_CREDENTIAL_SECRET.to_string(),
            }],
            favorite: Some(true),
        },
    )
    .unwrap();
    assert!(created.favorite);
    let favorites = credentials::credential_list(
        &tc.core(),
        CredentialListRequest {
            folder_id: None,
            tag_id: None,
            status: None,
            kind: None,
            favorite: Some(true),
            limit: Some(20),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(favorites.total, 1);
    assert_eq!(favorites.items[0].item_id, created.item_id);
    let non_favorites = credentials::credential_list(
        &tc.core(),
        CredentialListRequest {
            folder_id: None,
            tag_id: None,
            status: None,
            kind: None,
            favorite: Some(false),
            limit: Some(20),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(non_favorites.total, 0);
    let updated = credentials::credential_update(
        &tc.core(),
        CredentialUpdateRequest {
            item_id: created.item_id.clone(),
            expected_version: created.version,
            title: None,
            credential_kind: None,
            login_url: None,
            username: None,
            email: None,
            private_notes: None,
            folder_id: None,
            tag_ids: None,
            upsert_fields: None,
            remove_field_keys: None,
            favorite: Some(false),
        },
    )
    .unwrap();
    assert!(!updated.favorite);
    let history = credentials::credential_history(
        &tc.core(),
        ItemIdRequest {
            item_id: created.item_id.clone(),
        },
    )
    .unwrap();
    assert!(history
        .entries
        .iter()
        .any(|e| e.field_keys.iter().any(|k| k == "favorite")));
    let no_favorites = credentials::credential_list(
        &tc.core(),
        CredentialListRequest {
            folder_id: None,
            tag_id: None,
            status: None,
            kind: None,
            favorite: Some(true),
            limit: Some(20),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(no_favorites.total, 0);
    personal_workspace_lib::service::vault::vault_lock(&tc.core()).unwrap();
    let locked = credentials::credential_list(
        &tc.core(),
        CredentialListRequest {
            folder_id: None,
            tag_id: None,
            status: None,
            kind: None,
            favorite: Some(true),
            limit: Some(20),
            offset: Some(0),
        },
    )
    .unwrap_err();
    assert_eq!(locked.code, "VAULT_LOCKED");
}

#[test]
fn credential_update_noop_keeps_version_and_allows_followup_update() {
    let tc = TestCore::new();
    tc.setup_vault();
    let cred = tc.create_credential("无变更更新", "password", common::TEST_CREDENTIAL_SECRET);
    let noop = credentials::credential_update(
        &tc.core(),
        CredentialUpdateRequest {
            item_id: cred.item_id.clone(),
            expected_version: cred.version,
            title: None,
            credential_kind: None,
            login_url: None,
            username: None,
            email: None,
            private_notes: None,
            folder_id: None,
            tag_ids: None,
            upsert_fields: None,
            remove_field_keys: None,
            favorite: None,
        },
    )
    .unwrap();
    assert_eq!(noop.item_id, cred.item_id);
    assert_eq!(noop.version, cred.version);
    assert_eq!(noop.title, cred.title);
    let updated = credentials::credential_update(
        &tc.core(),
        CredentialUpdateRequest {
            item_id: cred.item_id.clone(),
            expected_version: noop.version,
            title: Some("后续更新".to_string()),
            credential_kind: None,
            login_url: None,
            username: None,
            email: None,
            private_notes: None,
            folder_id: None,
            tag_ids: None,
            upsert_fields: None,
            remove_field_keys: None,
            favorite: None,
        },
    )
    .unwrap();
    assert_eq!(updated.version, cred.version + 1);
    assert_eq!(updated.title, "后续更新");
}

#[test]
fn update_auto_lock_service_updates_status_and_setting() {
    let tc = TestCore::new();
    tc.setup_vault();
    let status = personal_workspace_lib::service::system::update_auto_lock_via_service(&tc.core(), 10)
        .unwrap();
    assert_eq!(status.auto_lock_minutes, 10);
    let settings = personal_workspace_lib::service::system::settings_get(&tc.core()).unwrap();
    assert_eq!(settings.auto_lock_minutes, 10);
    let session_status = vault::vault_status(&tc.core()).unwrap();
    assert_eq!(session_status.auto_lock_minutes, 10);
}
