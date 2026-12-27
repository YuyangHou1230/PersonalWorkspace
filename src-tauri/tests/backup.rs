mod common;

use common::{scan_dir_for_bytes, TestCore};
use personal_workspace_lib::db::{self, Migration, WorkspacePaths};
use personal_workspace_lib::domain::*;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::error::ApiResult;
use personal_workspace_lib::events::NoopEventSink;
use personal_workspace_lib::repo;
use personal_workspace_lib::service::{attachments, backup, credentials, mcp, notes, system, vault};
use personal_workspace_lib::state::{AiTransport, AppCore};
use rusqlite::Connection;
use std::path::PathBuf;
use std::sync::Arc;

struct SelectedBackupDir {
    path: PathBuf,
}

impl SelectedBackupDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "pw-selected-backup-{tag}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&path).unwrap();
        Self { path }
    }

    fn as_string(&self) -> String {
        self.path.to_string_lossy().to_string()
    }

    fn probe_entries(&self) -> Vec<String> {
        std::fs::read_dir(&self.path)
            .map(|entries| {
                entries
                    .flatten()
                    .map(|entry| entry.file_name().to_string_lossy().to_string())
                    .filter(|name| name.starts_with(".write-probe-"))
                    .collect()
            })
            .unwrap_or_default()
    }
}

impl Drop for SelectedBackupDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn set_backup_dir(core: &AppCore, dir: Option<&str>) -> ApiResult<BackupStatusResponse> {
    backup::backup_settings_update(
        core,
        BackupSettingsUpdateRequest {
            backup_dir: Some(dir.map(|value| value.to_string())),
            schedule_enabled: None,
            retention_count: None,
        },
    )
}

fn list_pwbak_files(dir: &std::path::Path) -> Vec<String> {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .filter(|entry| entry.path().is_file())
                .map(|entry| entry.file_name().to_string_lossy().to_string())
                .filter(|name| name.ends_with(".pwbak"))
                .collect()
        })
        .unwrap_or_default()
}

const INIT_SQL: &str = include_str!("../migrations/0001_init.sql");

fn assert_no_restore_artifacts(data_dir: &std::path::Path) {
    let root = data_dir.join("workspace");
    assert!(
        !root.join(".restore-journal.json").exists(),
        "restore journal must be removed"
    );
    if let Ok(entries) = std::fs::read_dir(&root) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            assert!(
                !name.starts_with(".restore-apply-")
                    && !name.starts_with(".restore-rollback-"),
                "leftover restore directory: {}",
                name
            );
        }
    }
    if let Ok(entries) = std::fs::read_dir(root.join("restore-staging")) {
        assert_eq!(
            entries.count(),
            0,
            "restore staging must be empty after success/failure"
        );
    }
}

fn create_workspace_db_at(
    base: &std::path::Path,
    item_id: &str,
    title: &str,
    body: &str,
) -> std::path::PathBuf {
    let paths = WorkspacePaths::new(base);
    paths.ensure_dirs().unwrap();
    {
        let (conn, _) = db::open_and_migrate(&paths).unwrap();
        conn.execute(
            "INSERT INTO items(id,item_type,title,source_kind,created_at,updated_at)
             VALUES (?1,'note',?2,'user','2026-12-15T00:00:00.000Z','2026-12-15T00:00:00.000Z')",
            rusqlite::params![item_id, title],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO notes(item_id,markdown_body) VALUES (?1,?2)",
            rusqlite::params![item_id, body],
        )
        .unwrap();
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;")
            .unwrap();
    }
    paths.db_path
}

#[test]
fn backup_roundtrip_restore_into_clean_workspace() {
    let tc = TestCore::new();
    tc.setup_vault();
    let folder = tc.create_folder("工作", FolderScope::Workspace, Sensitivity::Normal);
    let note = tc.create_note("备份笔记", "备份正文内容 中文检索");
    let software = tc.create_software("备份软件", Some("https://example.invalid/backup"));
    let credential = tc.create_credential("备份站点", "password", common::TEST_CREDENTIAL_SECRET);
    let source = tc.data_dir.join("backup-attachment.txt");
    std::fs::write(&source, b"SYNTHETIC-BACKUP-ATTACHMENT").unwrap();
    let att = attachments::attachment_add(
        &tc.core(),
        AttachmentAddRequest {
            item_id: note.id.clone(),
            source_path: source.to_string_lossy().to_string(),
            file_name: None,
        },
    )
    .unwrap();
    // Add agent authorization + audit record; both must be excluded from backups.
    let connection_resp = mcp::mcp_connection_create(
        &tc.core(),
        McpConnectionCreateRequest {
            name: "测试 Agent".to_string(),
            scopes: vec![McpScope::NoteCreate],
            folder_ids: vec![folder.id.clone()],
            allow_private: false,
            expires_at: None,
        },
    )
    .unwrap();
    tc.core()
        .with_tx(|conn| {
            repo::insert_audit(
                conn,
                "mcp",
                Some(connection_resp.connection.id.as_str()),
                "note_create",
                Some(note.id.as_str()),
                "success",
                "allowed",
                None,
            )
        })
        .unwrap();

    let created = backup::create_backup(&tc.core(), BackupKind::Manual).unwrap();
    assert!(created.verified);
    assert!(std::path::Path::new(&created.file_path).exists());
    let status = backup::backup_status(&tc.core()).unwrap();
    assert_eq!(status.state, BackupState::Succeeded);
    assert_eq!(status.last_success_file_name.as_deref(), Some(created.file_name.as_str()));
    let list = backup::backup_list(
        &tc.core(),
        BackupListRequest {
            limit: Some(10),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(list.total, 1);

    // Wrong password must not touch any workspace state.
    let err = backup::backup_restore_preview(
        &tc.core(),
        BackupRestorePreviewRequest {
            backup_path: created.file_path.clone(),
            master_password: "wrong-backup-password-000".to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "BACKUP_PASSWORD_INCORRECT");
    assert_eq!(
        notes::note_get(
            &tc.core(),
            ItemIdRequest {
                item_id: note.id.clone(),
            },
        )
        .unwrap()
        .markdown_body,
        "备份正文内容 中文检索"
    );

    // Corrupt backup must be rejected and isolated staging cleaned.
    let corrupt_path = tc.data_dir.join("corrupt.pwbak");
    let mut bytes = std::fs::read(&created.file_path).unwrap();
    let middle = bytes.len() / 2;
    bytes[middle] ^= 0xFF;
    std::fs::write(&corrupt_path, &bytes).unwrap();
    let corrupt_err = backup::backup_restore_preview(
        &tc.core(),
        BackupRestorePreviewRequest {
            backup_path: corrupt_path.to_string_lossy().to_string(),
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(corrupt_err.code, "BACKUP_CORRUPTED");

    // Restore into a clean workspace (new device flow).
    let clean = TestCore::new();
    let preview = backup::backup_restore_preview(
        &clean.core(),
        BackupRestorePreviewRequest {
            backup_path: created.file_path.clone(),
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    assert!(preview.attachments_verified);
    assert!(preview.vault_present);
    assert_eq!(preview.counts.notes, 1);
    assert_eq!(preview.counts.software, 1);
    assert_eq!(preview.counts.credentials, 1);
    assert_eq!(preview.counts.attachments, 1);
    let finalized = backup::backup_restore_finalize(
        &clean.core(),
        BackupRestoreFinalizeRequest {
            preview_id: preview.preview_id,
        },
    )
    .unwrap();
    assert!(finalized.restored);
    assert_eq!(finalized.vault_state, VaultState::Locked);
    let locked_err = credentials::credential_get(
        &clean.core(),
        ItemIdRequest {
            item_id: credential.item_id.clone(),
        },
    )
    .unwrap_err();
    assert_eq!(locked_err.code, "VAULT_LOCKED");
    vault::vault_unlock(
        &clean.core(),
        VaultUnlockRequest {
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    let restored_note = notes::note_get(
        &clean.core(),
        ItemIdRequest {
            item_id: note.id.clone(),
        },
    )
    .unwrap();
    assert_eq!(restored_note.markdown_body, "备份正文内容 中文检索");
    let restored_software = personal_workspace_lib::service::software::software_get(
        &clean.core(),
        ItemIdRequest {
            item_id: software.id,
        },
    )
    .unwrap();
    assert_eq!(restored_software.name, "备份软件");
    let revealed = credentials::credential_reveal_field(
        &clean.core(),
        CredentialRevealFieldRequest {
            item_id: credential.item_id.clone(),
            field_key: "password".to_string(),
        },
    )
    .unwrap();
    assert_eq!(revealed.value, common::TEST_CREDENTIAL_SECRET);
    let attachments_list = attachments::attachment_list(
        &clean.core(),
        ItemIdRequest {
            item_id: note.id.clone(),
        },
    )
    .unwrap();
    assert_eq!(attachments_list.attachments.len(), 1);
    assert_eq!(attachments_list.attachments[0].sha256, att.sha256);
    let read = attachments::attachment_read(
        &clean.core(),
        AttachmentReadRequest {
            attachment_id: att.id.clone(),
            max_bytes: None,
        },
    )
    .unwrap();
    use base64::Engine as _;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(read.base64_data.as_bytes())
        .unwrap();
    assert_eq!(decoded, b"SYNTHETIC-BACKUP-ATTACHMENT");
    let (conn_count, audit_count): (i64, i64) = clean
        .core()
        .with_conn(|conn| {
            let c: i64 = conn.query_row("SELECT COUNT(*) FROM agent_connections", [], |r| r.get(0))?;
            let a: i64 = conn.query_row("SELECT COUNT(*) FROM audit_log", [], |r| r.get(0))?;
            Ok((c, a))
        })
        .unwrap();
    assert_eq!(conn_count, 0, "agent authorizations must not be restored");
    assert_eq!(audit_count, 0, "audit records are excluded from backups");

    // Finalizing onto a non-empty workspace must fail without overwriting.
    let preview_again = backup::backup_restore_preview(
        &tc.core(),
        BackupRestorePreviewRequest {
            backup_path: created.file_path.clone(),
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    let not_empty = backup::backup_restore_finalize(
        &tc.core(),
        BackupRestoreFinalizeRequest {
            preview_id: preview_again.preview_id,
        },
    )
    .unwrap_err();
    assert_eq!(not_empty.code, "BACKUP_TARGET_NOT_EMPTY");
    assert_eq!(
        notes::note_get(
            &tc.core(),
            ItemIdRequest {
                item_id: note.id,
            },
        )
        .unwrap()
        .markdown_body,
        "备份正文内容 中文检索"
    );
}

#[test]
fn migration_prebackup_and_rollback() {
    let dir = std::env::temp_dir().join(format!("pw-migration-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let paths = WorkspacePaths::new(&dir);
    {
        let (conn, info) = db::open_and_migrate_with(
            &paths,
            &[Migration {
                version: 1,
                name: "0001_init",
                sql: INIT_SQL,
            }],
        )
        .unwrap();
        assert_eq!(info.current_schema_version, 1);
        assert_eq!(info.applied_this_launch, 1);
        assert!(info.pre_migration_snapshot_path.is_some());
        conn.execute(
            "INSERT INTO items(id,item_type,title,source_kind,created_at,updated_at)
             VALUES ('keep-me','note','迁移前数据','user','2026-12-15T00:00:00.000Z','2026-12-15T00:00:00.000Z')",
            [],
        )
        .unwrap();
    }
    let failing = Migration {
        version: 2,
        name: "0002_fail",
        sql: "CREATE TABLE tmp_ok(a INTEGER); INSERT INTO missing_table(a) VALUES (1);",
    };
    let err = db::open_and_migrate_with(
        &paths,
        &[
            Migration {
                version: 1,
                name: "0001_init",
                sql: INIT_SQL,
            },
            failing,
        ],
    )
    .err()
    .unwrap();
    assert_eq!(err.code, "MIGRATION_FAILED");
    let snapshots: Vec<_> = std::fs::read_dir(&paths.pre_migration_dir)
        .unwrap()
        .flatten()
        .filter(|e| {
            e.path()
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.starts_with("pre-migration-v1") && n.ends_with(".db"))
                .unwrap_or(false)
        })
        .collect();
    assert!(!snapshots.is_empty(), "pre-migration snapshot must exist");
    let conn = Connection::open(&paths.db_path).unwrap();
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
    assert_eq!(version, 1);
    let title: String = conn
        .query_row("SELECT title FROM items WHERE id='keep-me'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(title, "迁移前数据");
    drop(conn);
    let _ = std::fs::remove_dir_all(&dir);
    let _ = scan_dir_for_bytes;
}

#[test]
fn backup_snapshot_includes_committed_wal_rows_with_open_reader() {
    let tc = TestCore::new();
    tc.setup_vault();
    let before = tc.create_note("WAL 前记录", "前一条正文");
    // Hold a WAL read snapshot open so a plain wal_checkpoint(TRUNCATE) can be busy.
    let reader = Connection::open(&tc.core().paths.db_path).unwrap();
    reader.execute_batch("BEGIN").unwrap();
    let _: i64 = reader
        .query_row("SELECT COUNT(*) FROM items", [], |r| r.get(0))
        .unwrap();
    let after = tc.create_note("WAL 后记录", "最新已提交 WAL 正文");
    let created = backup::create_backup(&tc.core(), BackupKind::Manual).unwrap();
    assert!(created.verified);
    drop(reader);

    let clean = TestCore::new();
    let preview = backup::backup_restore_preview(
        &clean.core(),
        BackupRestorePreviewRequest {
            backup_path: created.file_path.clone(),
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    assert_eq!(preview.counts.notes, 2);
    backup::backup_restore_finalize(
        &clean.core(),
        BackupRestoreFinalizeRequest {
            preview_id: preview.preview_id,
        },
    )
    .unwrap();
    vault::vault_unlock(
        &clean.core(),
        VaultUnlockRequest {
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    assert_eq!(
        notes::note_get(
            &clean.core(),
            ItemIdRequest {
                item_id: before.id,
            },
        )
        .unwrap()
        .markdown_body,
        "前一条正文"
    );
    assert_eq!(
        notes::note_get(
            &clean.core(),
            ItemIdRequest {
                item_id: after.id,
            },
        )
        .unwrap()
        .markdown_body,
        "最新已提交 WAL 正文"
    );
}

#[test]
fn backup_restore_corrupted_staging_fails_without_touching_target() {
    let tc = TestCore::new();
    tc.setup_vault();
    let note = tc.create_note("损坏恢复测试", "原始正文");
    let source = tc.data_dir.join("corrupt-attachment.txt");
    std::fs::write(&source, b"CORRUPT-TEST-ATTACHMENT").unwrap();
    let att = attachments::attachment_add(
        &tc.core(),
        AttachmentAddRequest {
            item_id: note.id.clone(),
            source_path: source.to_string_lossy().to_string(),
            file_name: None,
        },
    )
    .unwrap();
    let created = backup::create_backup(&tc.core(), BackupKind::Manual).unwrap();

    // 1. Corrupt attachment inside isolated staging after preview.
    let target = TestCore::new();
    let preview = backup::backup_restore_preview(
        &target.core(),
        BackupRestorePreviewRequest {
            backup_path: created.file_path.clone(),
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    let staging = target
        .data_dir
        .join("workspace")
        .join("restore-staging")
        .join(&preview.preview_id);
    let blob = staging
        .join("attachments")
        .join(&att.sha256[..2])
        .join(&att.sha256);
    let mut bytes = std::fs::read(&blob).unwrap();
    bytes[0] ^= 0xFF;
    std::fs::write(&blob, &bytes).unwrap();
    let err = backup::backup_restore_finalize(
        &target.core(),
        BackupRestoreFinalizeRequest {
            preview_id: preview.preview_id,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "BACKUP_CORRUPTED");
    assert_no_restore_artifacts(&target.data_dir);
    let count: i64 = target
        .core()
        .with_conn(|conn| Ok(repo::count_items_by_type(conn, ItemType::Note, true)))
        .unwrap();
    assert_eq!(count, 0, "failed restore must not populate target");
    target.create_note("失败后仍可新建", "正常");

    // 2. Corrupt staging database file after preview.
    let target2 = TestCore::new();
    let preview2 = backup::backup_restore_preview(
        &target2.core(),
        BackupRestorePreviewRequest {
            backup_path: created.file_path.clone(),
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    let staging_db = target2
        .data_dir
        .join("workspace")
        .join("restore-staging")
        .join(&preview2.preview_id)
        .join("workspace.db");
    std::fs::write(&staging_db, b"not a sqlite database").unwrap();
    let err2 = backup::backup_restore_finalize(
        &target2.core(),
        BackupRestoreFinalizeRequest {
            preview_id: preview2.preview_id,
        },
    )
    .unwrap_err();
    assert_eq!(err2.code, "BACKUP_CORRUPTED");
    assert_no_restore_artifacts(&target2.data_dir);
    let count2: i64 = target2
        .core()
        .with_conn(|conn| Ok(repo::count_items_by_type(conn, ItemType::Note, true)))
        .unwrap();
    assert_eq!(count2, 0);
}

#[test]
fn backup_restore_target_conflict_keeps_existing_data_and_cleans_staging() {
    let source = TestCore::new();
    source.setup_vault();
    source.create_note("备份来源", "来源正文");
    let created = backup::create_backup(&source.core(), BackupKind::Manual).unwrap();
    let target = TestCore::new();
    let existing = target.create_note("现有资料", "不得被覆盖");
    let preview = backup::backup_restore_preview(
        &target.core(),
        BackupRestorePreviewRequest {
            backup_path: created.file_path.clone(),
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    let err = backup::backup_restore_finalize(
        &target.core(),
        BackupRestoreFinalizeRequest {
            preview_id: preview.preview_id,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "BACKUP_TARGET_NOT_EMPTY");
    assert_eq!(
        notes::note_get(
            &target.core(),
            ItemIdRequest {
                item_id: existing.id.clone(),
            },
        )
        .unwrap()
        .markdown_body,
        "不得被覆盖"
    );
    assert_no_restore_artifacts(&target.data_dir);
}

#[test]
fn interrupted_restore_journal_rolls_back_or_keeps_committed_workspace() {
    // 1. Applying journal (crash after old DB moved and partial new DB installed).
    let dir = std::env::temp_dir().join(format!("pw-recover-apply-{}", uuid::Uuid::new_v4()));
    let paths = WorkspacePaths::new(&dir);
    paths.ensure_dirs().unwrap();
    let root = paths.root.clone();
    let old_id = "11111111-1111-4111-8111-111111111111";
    let old_db = create_workspace_db_at(
        &dir.join("old-source"),
        old_id,
        "恢复前旧数据",
        "旧正文",
    );
    let rollback = root.join(".restore-rollback-run1");
    std::fs::create_dir_all(&rollback).unwrap();
    std::fs::copy(&old_db, rollback.join("workspace.db")).unwrap();
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(if suffix.is_empty() {
            paths.db_path.clone()
        } else {
            PathBuf::from(format!("{}{}", paths.db_path.to_string_lossy(), suffix))
        });
    }
    std::fs::write(&paths.db_path, b"PARTIAL-NEW-DB").unwrap();
    std::fs::create_dir_all(&paths.attachments_dir).unwrap();
    std::fs::write(paths.attachments_dir.join("partial.bin"), b"partial").unwrap();
    std::fs::create_dir_all(root.join(".restore-apply-run1")).unwrap();
    std::fs::create_dir_all(paths.restore_staging_dir.join("preview-interrupted")).unwrap();
    std::fs::write(
        root.join(".restore-journal.json"),
        serde_json::to_vec(&serde_json::json!({
            "state": "old_moved",
            "runId": "run1",
            "rollbackDirName": ".restore-rollback-run1",
            "applyDirName": ".restore-apply-run1",
            "stagingName": "preview-interrupted",
            "hadOldDb": true,
            "hadOldWal": false,
            "hadOldShm": false,
            "hadOldAttachments": false
        }))
        .unwrap(),
    )
    .unwrap();
    let ai: Arc<dyn AiTransport> = Arc::new(common::MockAiTransport::new());
    let core = AppCore::open(
        WorkspacePaths::new(&dir),
        Arc::new(NoopEventSink),
        ai.clone(),
        "test".to_string(),
    )
    .unwrap();
    let (title, body): (String, String) = core
        .with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT i.title, n.markdown_body FROM items i
                 JOIN notes n ON n.item_id = i.id WHERE i.id = ?1",
                rusqlite::params![old_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?)
        })
        .unwrap();
    assert_eq!(title, "恢复前旧数据");
    assert_eq!(body, "旧正文");
    assert!(!paths.attachments_dir.join("partial.bin").exists());
    assert_no_restore_artifacts(&dir);
    drop(core);

    // 2. Committed journal (crash during cleanup): keep the restored workspace.
    let dir2 = std::env::temp_dir().join(format!("pw-recover-commit-{}", uuid::Uuid::new_v4()));
    let paths2 = WorkspacePaths::new(&dir2);
    paths2.ensure_dirs().unwrap();
    let root2 = paths2.root.clone();
    let new_id = "22222222-2222-4222-8222-222222222222";
    create_workspace_db_at(&dir2, new_id, "新工作区数据", "新正文");
    let old_db2 = create_workspace_db_at(
        &dir2.join("old-source"),
        "33333333-3333-4333-8333-333333333333",
        "旧工作区数据",
        "旧正文",
    );
    let rollback2 = root2.join(".restore-rollback-run2");
    std::fs::create_dir_all(&rollback2).unwrap();
    std::fs::copy(&old_db2, rollback2.join("workspace.db")).unwrap();
    std::fs::create_dir_all(root2.join(".restore-apply-run2")).unwrap();
    std::fs::create_dir_all(paths2.restore_staging_dir.join("preview-committed")).unwrap();
    std::fs::write(
        root2.join(".restore-journal.json"),
        serde_json::to_vec(&serde_json::json!({
            "state": "committed",
            "runId": "run2",
            "rollbackDirName": ".restore-rollback-run2",
            "applyDirName": ".restore-apply-run2",
            "stagingName": "preview-committed",
            "hadOldDb": true,
            "hadOldWal": false,
            "hadOldShm": false,
            "hadOldAttachments": false
        }))
        .unwrap(),
    )
    .unwrap();
    let ai2: Arc<dyn AiTransport> = Arc::new(common::MockAiTransport::new());
    let core2 = AppCore::open(
        WorkspacePaths::new(&dir2),
        Arc::new(NoopEventSink),
        ai2,
        "test".to_string(),
    )
    .unwrap();
    let title2: String = core2
        .with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT title FROM items WHERE id = ?1",
                rusqlite::params![new_id],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(title2, "新工作区数据");
    assert_no_restore_artifacts(&dir2);
    drop(core2);
}

#[test]
fn backup_settings_dir_is_validated_persisted_read_back_and_used_by_real_backups() {
    let tc = TestCore::new();
    tc.setup_vault();
    let selected = SelectedBackupDir::new("roundtrip");
    let selected_str = selected.as_string();
    let marker = selected.path.join("user-file.txt");
    std::fs::write(&marker, b"keep-user-content").unwrap();
    println!("ISOLATED_APP_DATA={}", tc.data_dir.display());
    println!("SELECTED_BACKUP_DIR={}", selected.path.display());

    let status = set_backup_dir(&tc.core(), Some(&selected_str)).unwrap();
    assert_eq!(status.backup_dir, selected_str);
    assert_eq!(
        system::settings_get(&tc.core()).unwrap().backup_dir.as_deref(),
        Some(selected_str.as_str())
    );
    assert!(selected.probe_entries().is_empty(), "probe files must be cleaned up");
    assert_eq!(std::fs::read(&marker).unwrap(), b"keep-user-content");

    tc.create_note("备份目录测试", "真实写入用户选定目录");
    let first = backup::create_backup(&tc.core(), BackupKind::Manual).unwrap();
    println!("BACKUP_FILE_PATH={}", first.file_path);
    println!("DEFAULT_BACKUP_DIR={}", tc.core().paths.backups_dir.display());
    assert!(first.verified);
    let first_path = PathBuf::from(&first.file_path);
    assert_eq!(first_path.parent(), Some(selected.path.as_path()));
    assert_eq!(
        first_path.file_name().and_then(|name| name.to_str()),
        Some(first.file_name.as_str())
    );
    assert!(first_path.is_file());
    assert_eq!(
        std::fs::metadata(&first_path).unwrap().len(),
        first.size_bytes as u64
    );
    assert!(
        !tc.core().paths.backups_dir.join(&first.file_name).exists(),
        "backup must not be written to the default workspace directory"
    );
    assert!(list_pwbak_files(&tc.core().paths.backups_dir).is_empty());
    assert!(selected.probe_entries().is_empty());
    assert_eq!(std::fs::read(&marker).unwrap(), b"keep-user-content");

    // Simulate an application restart: reopen the same isolated app data dir.
    tc.reopen();
    assert_eq!(
        system::settings_get(&tc.core()).unwrap().backup_dir.as_deref(),
        Some(selected_str.as_str())
    );
    let status_after_restart = backup::backup_status(&tc.core()).unwrap();
    assert_eq!(status_after_restart.backup_dir, selected_str);
    assert_eq!(
        status_after_restart.last_success_file_name.as_deref(),
        Some(first.file_name.as_str())
    );
    assert_ne!(status_after_restart.state, BackupState::Failed);

    tc.unlock();
    let second = backup::create_backup(&tc.core(), BackupKind::Manual).unwrap();
    let second_path = PathBuf::from(&second.file_path);
    assert_eq!(second_path.parent(), Some(selected.path.as_path()));
    assert!(second_path.is_file());
    assert_eq!(
        backup::backup_list(
            &tc.core(),
            BackupListRequest {
                limit: Some(10),
                offset: Some(0),
            },
        )
        .unwrap()
        .total,
        2
    );
}

#[test]
fn backup_settings_rejects_invalid_dirs_and_keeps_last_valid_directory() {
    let tc = TestCore::new();
    tc.setup_vault();
    let valid = SelectedBackupDir::new("valid");
    let valid_str = valid.as_string();
    let marker = valid.path.join("existing-user-file.txt");
    std::fs::write(&marker, b"unchanged").unwrap();
    set_backup_dir(&tc.core(), Some(&valid_str)).unwrap();

    // Missing path: rejected and never created.
    let missing = std::env::temp_dir().join(format!(
        "pw-missing-backup-{}",
        uuid::Uuid::new_v4()
    ));
    assert!(!missing.exists());
    let missing_err = set_backup_dir(&tc.core(), Some(&missing.to_string_lossy())).unwrap_err();
    assert_eq!(missing_err.code, "INVALID_PATH");
    assert!(!missing.exists(), "setting validation must not create directories");

    // Regular file: rejected and untouched.
    let regular_file = valid.path.join("not-a-directory.txt");
    std::fs::write(&regular_file, b"file-content").unwrap();
    let file_err =
        set_backup_dir(&tc.core(), Some(&regular_file.to_string_lossy())).unwrap_err();
    assert_eq!(file_err.code, "INVALID_PATH");
    assert_eq!(std::fs::read(&regular_file).unwrap(), b"file-content");

    // Relative, forbidden, and blank paths are rejected.
    assert_eq!(
        set_backup_dir(&tc.core(), Some("relative-backup-dir")).unwrap_err().code,
        "INVALID_PATH"
    );
    assert_eq!(
        set_backup_dir(&tc.core(), Some(r"C:\Windows\System32")).unwrap_err().code,
        "INVALID_PATH"
    );
    assert_eq!(
        set_backup_dir(&tc.core(), Some("   ")).unwrap_err().code,
        "INVALID_PATH"
    );

    // The same validation applies to settings_update (onboarding path).
    let settings_err = system::settings_update(
        &tc.core(),
        SettingsUpdateRequest {
            auto_lock_minutes: None,
            backup_dir: Some(Some(missing.to_string_lossy().to_string())),
            backup_schedule_enabled: None,
            backup_retention_count: None,
            mcp_audit_retention_days: None,
        },
    )
    .unwrap_err();
    assert_eq!(settings_err.code, "INVALID_PATH");

    // Failed updates keep the last valid directory in settings and status.
    assert_eq!(
        system::settings_get(&tc.core()).unwrap().backup_dir.as_deref(),
        Some(valid_str.as_str())
    );
    assert_eq!(backup::backup_status(&tc.core()).unwrap().backup_dir, valid_str);
    assert!(valid.probe_entries().is_empty());
    assert_eq!(std::fs::read(&marker).unwrap(), b"unchanged");

    // A valid update through settings_update is persisted too.
    let second_valid = SelectedBackupDir::new("settings-update-valid");
    let second_str = second_valid.as_string();
    let updated = system::settings_update(
        &tc.core(),
        SettingsUpdateRequest {
            auto_lock_minutes: None,
            backup_dir: Some(Some(second_str.clone())),
            backup_schedule_enabled: None,
            backup_retention_count: None,
            mcp_audit_retention_days: None,
        },
    )
    .unwrap();
    assert_eq!(updated.backup_dir.as_deref(), Some(second_str.as_str()));
    assert_eq!(
        system::settings_get(&tc.core()).unwrap().backup_dir.as_deref(),
        Some(second_str.as_str())
    );
    assert_eq!(backup::backup_status(&tc.core()).unwrap().backup_dir, second_str);

    // Explicit null resets to the default workspace backup directory.
    let reset = set_backup_dir(&tc.core(), None).unwrap();
    assert_eq!(
        PathBuf::from(&reset.backup_dir),
        tc.core().paths.backups_dir.clone()
    );
    assert_eq!(system::settings_get(&tc.core()).unwrap().backup_dir, None);
}

#[test]
fn backup_reports_clear_error_when_selected_directory_disappears_and_keeps_setting() {
    let tc = TestCore::new();
    tc.setup_vault();
    let selected = SelectedBackupDir::new("missing-runtime");
    let selected_str = selected.as_string();
    set_backup_dir(&tc.core(), Some(&selected_str)).unwrap();
    tc.create_note("目录消失测试", "备份应明确失败");

    std::fs::remove_dir_all(&selected.path).unwrap();

    let status = backup::backup_status(&tc.core()).unwrap();
    assert_eq!(status.state, BackupState::Failed);
    assert_eq!(status.last_error_code.as_deref(), Some("BACKUP_DIR_UNAVAILABLE"));
    assert_eq!(status.backup_dir, selected_str);
    assert_eq!(
        system::settings_get(&tc.core()).unwrap().backup_dir.as_deref(),
        Some(selected_str.as_str())
    );

    let err = backup::create_backup(&tc.core(), BackupKind::Manual).unwrap_err();
    assert_eq!(err.code, "BACKUP_DIR_UNAVAILABLE");
    assert!(
        !selected.path.exists(),
        "backup resolution must not silently recreate a missing configured directory"
    );
    assert!(list_pwbak_files(&tc.core().paths.backups_dir).is_empty());
    let list = backup::backup_list(
        &tc.core(),
        BackupListRequest {
            limit: Some(10),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(list.total, 1);
    assert_eq!(list.backups[0].status, BackupRecordStatus::Failed);
    assert_eq!(
        list.backups[0].error_code.as_deref(),
        Some("BACKUP_DIR_UNAVAILABLE")
    );

    // Once the directory is available again the persisted setting keeps working.
    std::fs::create_dir_all(&selected.path).unwrap();
    let created = backup::create_backup(&tc.core(), BackupKind::Manual).unwrap();
    assert_eq!(
        PathBuf::from(&created.file_path).parent(),
        Some(selected.path.as_path())
    );
    assert!(PathBuf::from(&created.file_path).is_file());
}
