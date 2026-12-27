mod common;

use common::{scan_dir_for_bytes, TestCore};
use personal_workspace_lib::domain::*;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::error::ApiError;
use personal_workspace_lib::service::{backup, capture, credentials, notes};

#[test]
fn capture_draft_roundtrip_and_clear_and_rejects_credential_type() {
    let tc = TestCore::new();
    let empty = capture::capture_draft_get(&tc.core()).unwrap();
    assert!(empty.draft.is_none());
    let saved = capture::capture_draft_save(
        &tc.core(),
        CaptureDraftContent {
            kind: "note".to_string(),
            title: "未提交的捕获".to_string(),
            body: Some("普通文本内容".to_string()),
            website: None,
            folder_id: None,
            tag_ids: None,
        },
    )
    .unwrap();
    assert!(!saved.saved_at.is_empty());
    let got = capture::capture_draft_get(&tc.core()).unwrap().draft.unwrap();
    assert_eq!(got.content.kind, "note");
    assert_eq!(got.content.body.as_deref(), Some("普通文本内容"));
    tc.reopen();
    let got_after_reopen = capture::capture_draft_get(&tc.core()).unwrap().draft.unwrap();
    assert_eq!(got_after_reopen.content.title, "未提交的捕获");
    let err = capture::capture_draft_save(
        &tc.core(),
        CaptureDraftContent {
            kind: "credential".to_string(),
            title: "不应保存".to_string(),
            body: Some("密码不能进入捕获草稿".to_string()),
            website: None,
            folder_id: None,
            tag_ids: None,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "VALIDATION_FAILED");
    capture::capture_draft_clear(&tc.core()).unwrap();
    assert!(capture::capture_draft_get(&tc.core()).unwrap().draft.is_none());
}

#[test]
fn contract_unknown_fields_rejected_camel_case_accepted_and_error_shape() {
    let unknown = serde_json::json!({
        "title": "标题",
        "markdownBody": "正文",
        "unexpectedField": "should be rejected"
    });
    let err = personal_workspace_lib::dto::parse_request::<NoteCreateRequest>(unknown).unwrap_err();
    assert_eq!(err.code, "INVALID_REQUEST");
    assert!(!serde_json::to_string(&err).unwrap().contains("should be rejected"));
    let valid = serde_json::json!({
        "title": "标题",
        "markdownBody": "正文",
        "folderId": null,
        "tagIds": [],
        "sensitivity": null,
        "favorite": false,
        "pinned": false
    });
    let parsed = personal_workspace_lib::dto::parse_request::<NoteCreateRequest>(valid).unwrap();
    assert_eq!(parsed.markdown_body, "正文");
    let error_json = serde_json::to_value(ApiError::from_code("VAULT_LOCKED")).unwrap();
    let obj = error_json.as_object().unwrap();
    assert_eq!(obj.len(), 3);
    assert!(obj.contains_key("code"));
    assert!(obj.contains_key("message"));
    assert!(obj.contains_key("retryable"));
    assert_eq!(obj["code"], "VAULT_LOCKED");
    assert_eq!(obj["retryable"], false);
    let unlocked = ApiError::from_code("DB_BUSY");
    assert_eq!(unlocked.retryable, true);
}

#[test]
fn synthetic_secret_markers_absent_from_disk_and_backup() {
    let tc = TestCore::new();
    tc.setup_vault();
    let credential = tc.create_credential(
        "示例站点",
        "password",
        common::TEST_CREDENTIAL_SECRET,
    );
    let _ = backup::create_backup(&tc.core(), BackupKind::Manual).unwrap();
    let hits = scan_dir_for_bytes(&tc.data_dir, common::TEST_CREDENTIAL_SECRET.as_bytes());
    assert!(hits.is_empty(), "credential secret leaked to disk: {:?}", hits);
    let master_hits = scan_dir_for_bytes(&tc.data_dir, common::TEST_MASTER_PASSWORD.as_bytes());
    assert!(master_hits.is_empty(), "master password leaked to disk: {:?}", master_hits);
    // Metadata is allowed to be indexed; secret value must never be in the index.
    let indexed: i64 = tc
        .core()
        .with_conn(|conn| {
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM search_index_documents
                 WHERE title LIKE '%' || ?1 || '%' OR body LIKE '%' || ?1 || '%'
                    OR extra LIKE '%' || ?1 || '%' OR tags LIKE '%' || ?1 || '%'
                    OR folder LIKE '%' || ?1 || '%'",
                rusqlite::params![common::TEST_CREDENTIAL_SECRET],
                |row| row.get(0),
            )?;
            Ok(count)
        })
        .unwrap();
    assert_eq!(indexed, 0);
    let _ = (credential.item_id, credentials::inbox_list, notes::note_list);
}

#[test]
fn draft_list_locked_returns_only_has_drafts_boolean() {
    use personal_workspace_lib::domain::*;
    use personal_workspace_lib::service::{mcp, software};
    let tc = TestCore::new();
    tc.setup_vault();
    let vault_folder = tc.create_folder("保险库", FolderScope::Vault, Sensitivity::Normal);
    let conn = mcp::mcp_connection_create(
        &tc.core(),
        McpConnectionCreateRequest {
            name: "草稿 Agent".to_string(),
            scopes: vec![McpScope::CredentialCreateDraft],
            folder_ids: vec![vault_folder.id.clone()],
            allow_private: false,
            expires_at: None,
        },
    )
    .unwrap();
    let result = mcp::handle_tool_call(
        &tc.core(),
        Some(conn.token.as_str()),
        "credential_create_draft",
        serde_json::json!({
            "requestId": "req-draft-list-1",
            "serviceName": "示例服务",
            "credentialKind": "login",
            "folderId": vault_folder.id,
            "username": "demo-user"
        }),
    );
    assert!(!common::tool_is_error(&result), "unexpected: {:?}", result);
    let software_draft = software::software_create(
        &tc.core(),
        SoftwareCreateRequest {
            name: "草稿软件".to_string(),
            software_kind: SoftwareKind::Desktop,
            website: None,
            download_url: None,
            platforms: Vec::new(),
            category: None,
            status: None,
            rating: None,
            purpose: None,
            pros: None,
            cons: None,
            notes: None,
            folder_id: None,
            tag_ids: Vec::new(),
            sensitivity: None,
            favorite: None,
            save_as_draft: Some(true),
        },
    )
    .unwrap();
    assert!(software_draft.item.is_draft);
    let software_list = credentials::draft_list(
        &tc.core(),
        DraftListRequest {
            kind: DraftKind::Software,
        },
    )
    .unwrap();
    assert!(software_list.has_drafts);
    assert_eq!(software_list.items.unwrap().len(), 1);
    personal_workspace_lib::service::vault::vault_lock(&tc.core()).unwrap();
    let locked = credentials::draft_list(
        &tc.core(),
        DraftListRequest {
            kind: DraftKind::Credential,
        },
    )
    .unwrap();
    let value = serde_json::to_value(&locked).unwrap();
    let obj = value.as_object().unwrap();
    assert_eq!(obj.len(), 1);
    assert_eq!(obj.get("hasDrafts").and_then(|v| v.as_bool()), Some(true));
    assert!(!value.to_string().contains("示例服务"));
    assert!(!value.to_string().contains("demo-user"));
    personal_workspace_lib::service::vault::vault_unlock(
        &tc.core(),
        VaultUnlockRequest {
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    let unlocked = credentials::draft_list(
        &tc.core(),
        DraftListRequest {
            kind: DraftKind::Credential,
        },
    )
    .unwrap();
    assert!(unlocked.has_drafts);
    assert_eq!(unlocked.locked, Some(false));
    let items = unlocked.items.unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].service_name.as_deref(), Some("示例服务"));
    assert_eq!(items[0].username.as_deref(), Some("demo-user"));
}

#[test]
fn capture_draft_scope_rejects_vault_folder_vault_tag_secret_fields_and_credential() {
    use personal_workspace_lib::service::organize;
    let tc = TestCore::new();
    tc.setup_vault();
    let vault_folder = tc.create_folder("保险库目录", FolderScope::Vault, Sensitivity::Normal);
    let vault_tag = organize::tag_create(
        &tc.core(),
        TagCreateRequest {
            name: "保险库标签".to_string(),
            scope: FolderScope::Vault,
        },
    )
    .unwrap();
    let err = capture::capture_draft_save(
        &tc.core(),
        CaptureDraftContent {
            kind: "note".to_string(),
            title: "不能写入保险库目录".to_string(),
            body: Some("普通正文".to_string()),
            website: None,
            folder_id: Some(vault_folder.id.clone()),
            tag_ids: None,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "FOLDER_SCOPE_MISMATCH");
    let err = capture::capture_draft_save(
        &tc.core(),
        CaptureDraftContent {
            kind: "note".to_string(),
            title: "不能绑定保险库标签".to_string(),
            body: Some("普通正文".to_string()),
            website: None,
            folder_id: None,
            tag_ids: Some(vec![vault_tag.id.clone()]),
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "VALIDATION_FAILED");
    let err = capture::capture_draft_save(
        &tc.core(),
        CaptureDraftContent {
            kind: "credential".to_string(),
            title: "不能捕获凭据".to_string(),
            body: Some(common::TEST_CREDENTIAL_SECRET.to_string()),
            website: None,
            folder_id: None,
            tag_ids: None,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "VALIDATION_FAILED");
    assert!(capture::capture_draft_get(&tc.core()).unwrap().draft.is_none());
    // Unknown fields (e.g. secret material) are rejected by the DTO parser.
    let err = personal_workspace_lib::dto::parse_request::<CaptureDraftContent>(
        serde_json::json!({
            "type": "note",
            "title": "含未知秘密字段",
            "secret": common::TEST_CREDENTIAL_SECRET
        }),
    )
    .unwrap_err();
    assert_eq!(err.code, "INVALID_REQUEST");
    assert!(capture::capture_draft_get(&tc.core()).unwrap().draft.is_none());
}

#[test]
fn trash_purge_requires_confirm_deletes_only_trashed_and_respects_vault_lock() {
    use personal_workspace_lib::service::trash;
    use personal_workspace_lib::service::vault;
    let tc = TestCore::new();
    tc.setup_vault();
    let active = tc.create_note("仍在使用的笔记", "保留正文");
    let trashed_note = tc.create_note("回收站笔记", "待永久删除");
    let credential = tc.create_credential("回收站凭据", "password", common::TEST_CREDENTIAL_SECRET);
    let trashed_cred = credentials::credential_delete(
        &tc.core(),
        CredentialDeleteRequest {
            item_id: credential.item_id.clone(),
            expected_version: None,
        },
    )
    .unwrap();
    assert!(!trashed_cred.deleted_at.is_empty());
    notes::note_delete(
        &tc.core(),
        NoteDeleteRequest {
            item_id: trashed_note.id.clone(),
            expected_version: None,
        },
    )
    .unwrap();

    // Active items passed to trash_purge are skipped; locked vault credentials are not purged.
    vault::vault_lock(&tc.core()).unwrap();
    let err = trash::trash_purge(
        &tc.core(),
        TrashPurgeRequest {
            item_ids: vec![
                active.id.clone(),
                trashed_note.id.clone(),
                credential.item_id.clone(),
            ],
            confirm: true,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "VAULT_LOCKED");
    // Transaction rolled back; trashed note remains in trash.
    let still_trashed = notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: trashed_note.id.clone(),
        },
    )
    .unwrap();
    assert!(
        still_trashed.deleted_at.is_some(),
        "rolled-back item must remain soft-deleted in trash"
    );
    let trashed_list = trash::trash_list(
        &tc.core(),
        TrashListRequest {
            limit: Some(50),
            offset: Some(0),
        },
    )
    .unwrap();
    assert!(trashed_list.items.iter().any(|i| i.item_id == trashed_note.id));

    vault::vault_unlock(
        &tc.core(),
        VaultUnlockRequest {
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    let err = trash::trash_purge(
        &tc.core(),
        TrashPurgeRequest {
            item_ids: vec![trashed_note.id.clone()],
            confirm: false,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "VALIDATION_FAILED");
    let still_trashed_after_cancel = notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: trashed_note.id.clone(),
        },
    )
    .unwrap();
    assert!(still_trashed_after_cancel.deleted_at.is_some());
    let purged = trash::trash_purge(
        &tc.core(),
        TrashPurgeRequest {
            item_ids: vec![
                active.id.clone(),
                trashed_note.id.clone(),
                credential.item_id.clone(),
            ],
            confirm: true,
        },
    )
    .unwrap();
    assert_eq!(purged.purged_ids.len(), 2);
    assert!(purged.purged_ids.contains(&trashed_note.id));
    assert!(purged.purged_ids.contains(&credential.item_id));
    assert!(!purged.purged_ids.contains(&active.id));
    assert_eq!(
        notes::note_get(
            &tc.core(),
            ItemIdRequest {
                item_id: trashed_note.id.clone(),
            },
        )
        .unwrap_err()
        .code,
        "NOT_FOUND"
    );
    assert_eq!(
        notes::note_get(
            &tc.core(),
            ItemIdRequest {
                item_id: active.id.clone(),
            },
        )
        .unwrap()
        .markdown_body,
        "保留正文"
    );
    let remaining = trash::trash_list(
        &tc.core(),
        TrashListRequest {
            limit: Some(50),
            offset: Some(0),
        },
    )
    .unwrap();
    assert!(remaining.items.is_empty());
    let err = trash::trash_empty(
        &tc.core(),
        TrashEmptyRequest { confirm: false },
    )
    .unwrap_err();
    assert_eq!(err.code, "VALIDATION_FAILED");
    let emptied = trash::trash_empty(
        &tc.core(),
        TrashEmptyRequest { confirm: true },
    )
    .unwrap();
    assert_eq!(emptied.purged_count, 0);
    assert!(notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: active.id,
        },
    )
    .is_ok());
}
