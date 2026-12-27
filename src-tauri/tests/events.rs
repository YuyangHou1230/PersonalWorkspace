mod common;

use common::{TestCore, TEST_CREDENTIAL_SECRET};
use personal_workspace_lib::domain::*;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::events::ShortcutPayload;
use personal_workspace_lib::service::{backup, credentials, mcp, notes, vault};

fn event_payloads(tc: &TestCore, name: &str) -> Vec<serde_json::Value> {
    tc.sink
        .snapshot()
        .into_iter()
        .filter(|(n, _)| n == name)
        .map(|(_, v)| v)
        .collect()
}

#[test]
fn six_events_have_redacted_aligned_payloads() {
    let tc = TestCore::new();
    let initial = tc.sink.snapshot();
    let app_status: Vec<_> = initial
        .iter()
        .filter(|(n, _)| n == "app_status")
        .map(|(_, v)| v.clone())
        .collect();
    assert_eq!(app_status.len(), 1);
    let app_obj = app_status[0].as_object().unwrap();
    assert_eq!(app_obj.len(), 1);
    assert!(app_obj.get("online").unwrap().is_boolean());

    tc.sink.clear();
    let folder = tc.create_folder("工作", FolderScope::Workspace, Sensitivity::Normal);
    let note = tc.create_note("事件笔记", "事件正文不应出现在事件里");
    let item_events = event_payloads(&tc, "item_changed");
    assert!(item_events.iter().any(|p| p["id"].as_str() == Some(note.id.as_str())
        && p["type"].as_str() == Some("note")));
    for p in &item_events {
        let obj = p.as_object().unwrap();
        assert_eq!(obj.len(), 2);
        assert!(!p.to_string().contains("事件正文"));
    }

    tc.sink.clear();
    tc.setup_vault();
    let vstatus = event_payloads(&tc, "vault_status");
    assert!(!vstatus.is_empty());
    let last = vstatus.last().unwrap();
    let obj = last.as_object().unwrap();
    assert_eq!(obj.len(), 2);
    assert_eq!(obj.get("locked").and_then(|v| v.as_bool()), Some(false));
    assert!(obj.get("autoLockAt").map(|v| v.is_string()).unwrap_or(false));

    tc.sink.clear();
    let credential = tc.create_credential("事件站点", "password", TEST_CREDENTIAL_SECRET);
    let item_events = event_payloads(&tc, "item_changed");
    assert!(item_events
        .iter()
        .any(|p| p["id"].as_str() == Some(credential.item_id.as_str())
            && p["type"].as_str() == Some("credential")));
    assert!(!serde_json::to_string(&item_events)
        .unwrap()
        .contains(TEST_CREDENTIAL_SECRET));

    tc.sink.clear();
    vault::vault_lock(&tc.core()).unwrap();
    let vstatus = event_payloads(&tc, "vault_status");
    let last = vstatus.last().unwrap();
    assert_eq!(last.get("locked").and_then(|v| v.as_bool()), Some(true));
    assert!(last.get("autoLockAt").map(|v| v.is_null()).unwrap_or(false));
    let locked_events = event_payloads(&tc, "vault_locked");
    assert!(!locked_events.is_empty());
    assert!(locked_events[0].get("reason").is_some());
    assert!(locked_events[0].get("lockedAt").is_some());
    assert!(!serde_json::to_string(&locked_events)
        .unwrap()
        .contains(TEST_CREDENTIAL_SECRET));

    vault::vault_unlock(
        &tc.core(),
        VaultUnlockRequest {
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    tc.sink.clear();
    let conn = mcp::mcp_connection_create(
        &tc.core(),
        McpConnectionCreateRequest {
            name: "事件 Agent".to_string(),
            scopes: vec![McpScope::NoteCreate],
            folder_ids: vec![folder.id.clone()],
            allow_private: false,
            expires_at: None,
        },
    )
    .unwrap();
    let result = mcp::handle_tool_call(
        &tc.core(),
        Some(conn.token.as_str()),
        "note_create",
        serde_json::json!({
            "requestId": "req-event-1",
            "title": "Agent 新建",
            "markdownBody": "正文",
            "folderId": folder.id
        }),
    );
    assert!(!common::tool_is_error(&result));
    let activity = event_payloads(&tc, "agent_activity");
    let last = activity.last().unwrap();
    let obj = last.as_object().unwrap();
    assert_eq!(obj.len(), 4);
    assert_eq!(obj.get("agentName").and_then(|v| v.as_str()), Some("事件 Agent"));
    assert_eq!(obj.get("tool").and_then(|v| v.as_str()), Some("note_create"));
    assert!(obj.get("itemId").map(|v| v.is_string()).unwrap_or(false));
    assert_eq!(obj.get("resultClass").and_then(|v| v.as_str()), Some("success"));
    assert!(!last.to_string().contains("正文"));

    tc.sink.clear();
    let created = backup::create_backup(&tc.core(), BackupKind::Manual).unwrap();
    assert!(created.verified);
    let backup_events = event_payloads(&tc, "backup_status");
    assert!(!backup_events.is_empty());
    let last = backup_events.last().unwrap();
    let obj = last.as_object().unwrap();
    assert_eq!(obj.len(), 3);
    assert_eq!(obj.get("state").and_then(|v| v.as_str()), Some("success"));
    assert!(obj.get("lastSuccessAt").map(|v| v.is_string()).unwrap_or(false));
    assert!(obj.get("error").map(|v| v.is_null()).unwrap_or(false));

    let conflict = serde_json::to_value(ShortcutPayload {
        accelerator: "Ctrl+Alt+Space".to_string(),
    })
    .unwrap();
    let obj = conflict.as_object().unwrap();
    assert_eq!(obj.len(), 1);
    assert_eq!(obj.get("accelerator").and_then(|v| v.as_str()), Some("Ctrl+Alt+Space"));

    // No event ever carries the synthetic secret value.
    let all_events = serde_json::to_string(&tc.sink.snapshot()).unwrap();
    assert!(!all_events.contains(TEST_CREDENTIAL_SECRET));
    let _ = (credentials::inbox_list, notes::note_list);
}
