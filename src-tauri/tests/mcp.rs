mod common;

use common::{tool_error_code, tool_is_error, tool_payload, TestCore};
use personal_workspace_lib::domain::*;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::service::{audit, credentials, mcp, notes, vault};
use serde_json::json;

fn create_connection(
    tc: &TestCore,
    name: &str,
    scopes: Vec<McpScope>,
    folder_ids: Vec<String>,
    allow_private: bool,
) -> McpConnectionCreateResponse {
    mcp::mcp_connection_create(
        &tc.core(),
        McpConnectionCreateRequest {
            name: name.to_string(),
            scopes,
            folder_ids,
            allow_private,
            expires_at: None,
        },
    )
    .unwrap()
}

fn audit_entries(tc: &TestCore) -> Vec<McpAuditEntryDto> {
    audit::mcp_audit_list(
        &tc.core(),
        McpAuditListRequest {
            connection_id: None,
            from: None,
            to: None,
            limit: Some(200),
            offset: Some(0),
        },
    )
    .unwrap()
    .entries
}

#[test]
fn mcp_no_scope_search_denied_and_audited_without_body() {
    let tc = TestCore::new();
    let folder = tc.create_folder("工作", FolderScope::Workspace, Sensitivity::Normal);
    let conn = create_connection(
        &tc,
        "只写笔记 Agent",
        vec![McpScope::NoteCreate],
        vec![folder.id.clone()],
        false,
    );
    let secret_query = "秘密查询词XYZ-DO-NOT-LOG";
    let result = mcp::handle_tool_call(
        &tc.core(),
        Some(conn.token.as_str()),
        "search_items",
        json!({ "query": secret_query }),
    );
    assert!(tool_is_error(&result));
    assert_eq!(tool_error_code(&result).as_deref(), Some("forbidden"));
    assert!(!serde_json::to_string(&result).unwrap().contains(secret_query));
    let entries = audit_entries(&tc);
    assert!(entries.iter().any(|e| e.tool == "search_items"
        && e.result_class == "denied_scope"
        && e.permission_result == "denied"));
    let serialized = serde_json::to_string(&entries).unwrap();
    assert!(!serialized.contains(secret_query));
}

#[test]
fn mcp_credential_draft_rejects_secret_fields_without_echo_or_persist() {
    let tc = TestCore::new();
    tc.setup_vault();
    let vault_folder = tc.create_folder("保险库", FolderScope::Vault, Sensitivity::Normal);
    let conn = create_connection(
        &tc,
        "草稿 Agent",
        vec![McpScope::CredentialCreateDraft],
        vec![vault_folder.id.clone()],
        false,
    );
    let marker = "PRD_SECRET_TEST_DO_NOT_USE_MCP_PASSWORD_FIELD";
    let result = mcp::handle_tool_call(
        &tc.core(),
        Some(conn.token.as_str()),
        "credential_create_draft",
        json!({
            "requestId": "req-cred-1",
            "serviceName": "示例服务",
            "credentialKind": "login",
            "folderId": vault_folder.id,
            "password": marker
        }),
    );
    assert!(tool_is_error(&result));
    assert_eq!(tool_error_code(&result).as_deref(), Some("invalid_input"));
    let serialized = serde_json::to_string(&result).unwrap();
    assert!(!serialized.contains(marker));
    assert!(!serialized.contains("password"));
    let credential_count: i64 = tc
        .core()
        .with_conn(|db| {
            let c: i64 = db.query_row("SELECT COUNT(*) FROM credentials", [], |r| r.get(0))?;
            Ok(c)
        })
        .unwrap();
    assert_eq!(credential_count, 0);
    let entries = audit_entries(&tc);
    assert!(entries.iter().any(|e| e.result_class == "invalid_input"));
    let audit_text = serde_json::to_string(&entries).unwrap();
    assert!(!audit_text.contains(marker));
    assert!(!audit_text.contains("password"));
    let hits = common::scan_dir_for_bytes(&tc.data_dir, marker.as_bytes());
    assert!(hits.is_empty(), "rejected secret input must not be persisted: {:?}", hits);
}

#[test]
fn mcp_credential_draft_requires_unlock_and_no_cache() {
    let tc = TestCore::new();
    tc.setup_vault();
    let vault_folder = tc.create_folder("保险库", FolderScope::Vault, Sensitivity::Normal);
    let conn = create_connection(
        &tc,
        "草稿 Agent",
        vec![McpScope::CredentialCreateDraft],
        vec![vault_folder.id.clone()],
        false,
    );
    vault::vault_lock(&tc.core()).unwrap();
    let args = json!({
        "requestId": "req-cred-2",
        "serviceName": "锁定草稿",
        "credentialKind": "login",
        "folderId": vault_folder.id,
        "username": "demo-user"
    });
    let locked = mcp::handle_tool_call(
        &tc.core(),
        Some(conn.token.as_str()),
        "credential_create_draft",
        args.clone(),
    );
    assert!(tool_is_error(&locked));
    assert_eq!(tool_error_code(&locked).as_deref(), Some("vault_locked"));
    let count_after_locked: i64 = tc
        .core()
        .with_conn(|db| {
            let c: i64 = db.query_row("SELECT COUNT(*) FROM items", [], |r| r.get(0))?;
            Ok(c)
        })
        .unwrap();
    assert_eq!(count_after_locked, 0);
    vault::vault_unlock(
        &tc.core(),
        VaultUnlockRequest {
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    // Same requestId was rejected before creating anything, so it is not cached as success.
    let unlocked = mcp::handle_tool_call(
        &tc.core(),
        Some(conn.token.as_str()),
        "credential_create_draft",
        args.clone(),
    );
    assert!(!tool_is_error(&unlocked), "unexpected tool error: {:?}", unlocked);
    let payload = tool_payload(&unlocked).unwrap();
    assert_eq!(payload["type"], "credential");
    assert_eq!(payload["status"], "draft_pending_completion");
    let item_id = payload["id"].as_str().unwrap().to_string();
    let inbox_unlocked = credentials::inbox_list(&tc.core()).unwrap();
    assert_eq!(inbox_unlocked.credential_drafts.len(), 1);
    vault::vault_lock(&tc.core()).unwrap();
    let inbox_locked = credentials::inbox_list(&tc.core()).unwrap();
    assert!(inbox_locked.credential_drafts_locked);
    assert!(inbox_locked.credential_drafts.is_empty());
    let detail = vault_unlock_and_get(&tc, &item_id);
    assert_eq!(detail.status, CredentialStatus::DraftPendingCompletion);
    assert!(detail.secret_fields.is_empty());
}

fn vault_unlock_and_get(tc: &TestCore, item_id: &str) -> CredentialDetailDto {
    vault::vault_unlock(
        &tc.core(),
        VaultUnlockRequest {
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    credentials::credential_get(
        &tc.core(),
        ItemIdRequest {
            item_id: item_id.to_string(),
        },
    )
    .unwrap()
}

#[test]
fn mcp_idempotent_retry_single_change_and_conflict() {
    let tc = TestCore::new();
    let folder = tc.create_folder("工作", FolderScope::Workspace, Sensitivity::Normal);
    let conn = create_connection(
        &tc,
        "幂等 Agent",
        vec![McpScope::NoteCreate],
        vec![folder.id.clone()],
        false,
    );
    let args = json!({
        "requestId": "req-idem-1",
        "title": "幂等笔记",
        "markdownBody": "幂等正文",
        "folderId": folder.id
    });
    let first = mcp::handle_tool_call(&tc.core(), Some(conn.token.as_str()), "note_create", args.clone());
    assert!(!tool_is_error(&first));
    let id_1 = tool_payload(&first).unwrap()["id"].as_str().unwrap().to_string();
    let second = mcp::handle_tool_call(&tc.core(), Some(conn.token.as_str()), "note_create", args);
    assert!(!tool_is_error(&second));
    let id_2 = tool_payload(&second).unwrap()["id"].as_str().unwrap().to_string();
    assert_eq!(id_1, id_2);
    let note_count: i64 = tc
        .core()
        .with_conn(|db| {
            let c: i64 = db.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
            Ok(c)
        })
        .unwrap();
    assert_eq!(note_count, 1);
    let conflict = mcp::handle_tool_call(
        &tc.core(),
        Some(conn.token.as_str()),
        "note_create",
        json!({
            "requestId": "req-idem-1",
            "title": "不同标题",
            "markdownBody": "幂等正文",
            "folderId": folder.id
        }),
    );
    assert!(tool_is_error(&conflict));
    assert_eq!(tool_error_code(&conflict).as_deref(), Some("idempotency_conflict"));
    let note_count_after: i64 = tc
        .core()
        .with_conn(|db| {
            let c: i64 = db.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
            Ok(c)
        })
        .unwrap();
    assert_eq!(note_count_after, 1);
    let entries = audit_entries(&tc);
    assert!(entries.iter().any(|e| e.result_class == "idempotent_replay"));
    assert!(entries.iter().any(|e| e.result_class == "idempotency_conflict"));
}

#[test]
fn mcp_append_version_conflict_no_change_and_replay() {
    let tc = TestCore::new();
    let folder = tc.create_folder("工作", FolderScope::Workspace, Sensitivity::Normal);
    let note = notes::note_create(
        &tc.core(),
        NoteCreateRequest {
            title: "追加目标".to_string(),
            markdown_body: "原始正文".to_string(),
            folder_id: Some(folder.id.clone()),
            tag_ids: Vec::new(),
            sensitivity: None,
            favorite: None,
            pinned: None,
        },
    )
    .unwrap();
    let conn = create_connection(
        &tc,
        "追加 Agent",
        vec![McpScope::NoteAppend],
        vec![folder.id.clone()],
        false,
    );
    let args = json!({
        "requestId": "req-append-1",
        "itemId": note.id,
        "appendText": "追加内容ABC",
        "expectedVersion": 1
    });
    let first = mcp::handle_tool_call(&tc.core(), Some(conn.token.as_str()), "note_append", args.clone());
    assert!(!tool_is_error(&first), "unexpected: {:?}", first);
    let payload = tool_payload(&first).unwrap();
    assert_eq!(payload["version"], 2);
    let replay = mcp::handle_tool_call(&tc.core(), Some(conn.token.as_str()), "note_append", args);
    assert!(!tool_is_error(&replay));
    assert_eq!(tool_payload(&replay).unwrap()["version"], 2);
    let after_replay = notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: note.id.clone(),
        },
    )
    .unwrap();
    assert_eq!(after_replay.markdown_body.matches("追加内容ABC").count(), 1);
    let conflict = mcp::handle_tool_call(
        &tc.core(),
        Some(conn.token.as_str()),
        "note_append",
        json!({
            "requestId": "req-append-2",
            "itemId": note.id,
            "appendText": "不应写入的内容",
            "expectedVersion": 1
        }),
    );
    assert!(tool_is_error(&conflict));
    assert_eq!(tool_error_code(&conflict).as_deref(), Some("version_conflict"));
    let after_conflict = notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: note.id.clone(),
        },
    )
    .unwrap();
    assert!(!after_conflict.markdown_body.contains("不应写入的内容"));
    assert_eq!(after_conflict.version, 2);
    assert!(audit_entries(&tc).iter().any(|e| e.result_class == "version_conflict"));
}

#[test]
fn mcp_folder_private_revoke_and_expiry_checks() {
    let tc = TestCore::new();
    let f1 = tc.create_folder("授权文件夹", FolderScope::Workspace, Sensitivity::Normal);
    let f2 = tc.create_folder("未授权文件夹", FolderScope::Workspace, Sensitivity::Normal);
    let private_folder = tc.create_folder("私人文件夹", FolderScope::Workspace, Sensitivity::Private);
    let conn = create_connection(
        &tc,
        "范围 Agent",
        vec![McpScope::NoteCreate],
        vec![f1.id.clone()],
        false,
    );
    let out_of_folder = mcp::handle_tool_call(
        &tc.core(),
        Some(conn.token.as_str()),
        "note_create",
        json!({
            "requestId": "req-folder-1",
            "title": "越界笔记",
            "markdownBody": "正文",
            "folderId": f2.id
        }),
    );
    assert_eq!(tool_error_code(&out_of_folder).as_deref(), Some("forbidden"));

    let private_conn = create_connection(
        &tc,
        "私人范围 Agent",
        vec![McpScope::NoteCreate],
        vec![private_folder.id.clone()],
        false,
    );
    let private_denied = mcp::handle_tool_call(
        &tc.core(),
        Some(private_conn.token.as_str()),
        "note_create",
        json!({
            "requestId": "req-private-1",
            "title": "私人写入",
            "markdownBody": "正文",
            "folderId": private_folder.id
        }),
    );
    assert_eq!(tool_error_code(&private_denied).as_deref(), Some("forbidden"));
    mcp::mcp_connection_update(
        &tc.core(),
        McpConnectionUpdateRequest {
            id: private_conn.connection.id.clone(),
            name: None,
            scopes: None,
            folder_ids: None,
            allow_private: Some(true),
            expires_at: None,
        },
    )
    .unwrap();
    let private_allowed = mcp::handle_tool_call(
        &tc.core(),
        Some(private_conn.token.as_str()),
        "note_create",
        json!({
            "requestId": "req-private-2",
            "title": "私人写入",
            "markdownBody": "正文",
            "folderId": private_folder.id
        }),
    );
    assert!(!tool_is_error(&private_allowed), "unexpected: {:?}", private_allowed);

    mcp::mcp_connection_revoke(
        &tc.core(),
        McpConnectionIdRequest {
            id: conn.connection.id.clone(),
        },
    )
    .unwrap();
    let after_revoke = mcp::handle_tool_call(
        &tc.core(),
        Some(conn.token.as_str()),
        "note_create",
        json!({
            "requestId": "req-revoke-1",
            "title": "撤销后",
            "markdownBody": "正文",
            "folderId": f1.id
        }),
    );
    assert_eq!(tool_error_code(&after_revoke).as_deref(), Some("forbidden"));
    let entries = audit_entries(&tc);
    assert!(entries.iter().any(|e| e.detail_code.as_deref() == Some("revoked")));

    // Expired authorization must be rejected immediately.
    let future = (chrono::Utc::now() + chrono::Duration::days(1))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let expiring = mcp::mcp_connection_create(
        &tc.core(),
        McpConnectionCreateRequest {
            name: "过期 Agent".to_string(),
            scopes: vec![McpScope::NoteCreate],
            folder_ids: vec![f1.id.clone()],
            allow_private: false,
            expires_at: Some(future),
        },
    )
    .unwrap();
    tc.core()
        .with_tx(|db| {
            db.execute(
                "UPDATE agent_connections SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?1",
                rusqlite::params![expiring.connection.id],
            )?;
            Ok(())
        })
        .unwrap();
    let expired = mcp::handle_tool_call(
        &tc.core(),
        Some(expiring.token.as_str()),
        "note_create",
        json!({
            "requestId": "req-expired-1",
            "title": "过期后",
            "markdownBody": "正文",
            "folderId": f1.id
        }),
    );
    assert_eq!(tool_error_code(&expired).as_deref(), Some("forbidden"));
    assert!(audit_entries(&tc)
        .iter()
        .any(|e| e.detail_code.as_deref() == Some("expired")));
}

#[test]
fn mcp_tools_exclude_delete_reveal_totp_and_search_minimal() {
    let tc = TestCore::new();
    let folder = tc.create_folder("工作", FolderScope::Workspace, Sensitivity::Normal);
    let note = notes::note_create(
        &tc.core(),
        NoteCreateRequest {
            title: "搜索笔记".to_string(),
            markdown_body: "可以被 Agent 搜索的正文".to_string(),
            folder_id: Some(folder.id.clone()),
            tag_ids: Vec::new(),
            sensitivity: None,
            favorite: None,
            pinned: None,
        },
    )
    .unwrap();
    let conn = create_connection(
        &tc,
        "全量 Agent",
        vec![
            McpScope::SearchItems,
            McpScope::NoteCreate,
            McpScope::NoteAppend,
            McpScope::SoftwareCreate,
            McpScope::CredentialCreateDraft,
        ],
        vec![folder.id.clone()],
        false,
    );
    let tools_resp = mcp::handle_tools_list(&tc.core(), Some(conn.token.as_str()));
    assert!(tools_resp.ok);
    let result = tools_resp.result.unwrap();
    let names: Vec<String> = result["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str().map(|s| s.to_string()))
        .collect();
    assert_eq!(names.len(), 5);
    for forbidden in [
        "delete_items",
        "credential_reveal",
        "totp",
        "batch_export",
        "export_items",
    ] {
        assert!(!names.iter().any(|n| n == forbidden));
    }
    let bad_init = mcp::handle_initialize(&tc.core(), Some("invalid-token"));
    assert!(!bad_init.ok);
    let good_init = mcp::handle_initialize(&tc.core(), Some(conn.token.as_str()));
    assert!(good_init.ok);
    assert_eq!(
        good_init.result.unwrap()["serverInfo"]["name"],
        "personal-workspace"
    );

    let search = mcp::handle_tool_call(
        &tc.core(),
        Some(conn.token.as_str()),
        "search_items",
        json!({ "query": "Agent", "types": ["note"], "folderId": folder.id, "limit": 10 }),
    );
    assert!(!tool_is_error(&search), "unexpected: {:?}", search);
    let payload = tool_payload(&search).unwrap();
    let items = payload["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["id"], note.id);
    let keys: Vec<String> = items[0]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    for key in &keys {
        assert!(
            ["id", "type", "title", "snippet", "updatedAt"].contains(&key.as_str()),
            "unexpected field in MCP search result: {}",
            key
        );
    }
    let _ = credentials::inbox_list;
}
