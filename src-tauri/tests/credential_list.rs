mod common;

use common::TestCore;
use personal_workspace_lib::domain::*;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::service::{credentials, organize, vault};

struct Fixture {
    folder_a: String,
    tag_a: String,
    tag_b: String,
    all_ids: Vec<String>,
    login_ids: Vec<String>,
    login_confirmed_ids: Vec<String>,
    login_draft_id: String,
}

fn create_credential(
    tc: &TestCore,
    title: &str,
    kind: CredentialKind,
    favorite: bool,
    folder_id: &str,
    tag_ids: Vec<String>,
) -> CredentialDetailDto {
    credentials::credential_create(
        &tc.core(),
        CredentialCreateRequest {
            title: title.to_string(),
            credential_kind: kind,
            login_url: Some("https://example.invalid/login".to_string()),
            username: Some("demo-user".to_string()),
            email: None,
            private_notes: None,
            folder_id: Some(folder_id.to_string()),
            tag_ids,
            fields: vec![SecretFieldInputDto {
                field_key: "password".to_string(),
                label: "密码".to_string(),
                field_type: SecretFieldType::Password,
                value: common::TEST_CREDENTIAL_SECRET.to_string(),
            }],
            favorite: Some(favorite),
        },
    )
    .unwrap()
}

fn setup_fixture(tc: &TestCore) -> Fixture {
    tc.setup_vault();
    let folder_a = tc.create_folder("工作", FolderScope::Vault, Sensitivity::Normal);
    let folder_b = tc.create_folder("其他", FolderScope::Vault, Sensitivity::Normal);
    let tag_a = organize::tag_create(
        &tc.core(),
        TagCreateRequest {
            name: "常用".to_string(),
            scope: FolderScope::Vault,
        },
    )
    .unwrap()
    .id;
    let tag_b = organize::tag_create(
        &tc.core(),
        TagCreateRequest {
            name: "备用".to_string(),
            scope: FolderScope::Vault,
        },
    )
    .unwrap()
    .id;

    let mut all_ids = Vec::new();
    let mut login_ids = Vec::new();
    let mut login_confirmed_ids = Vec::new();

    let l1 = create_credential(tc, "登录一", CredentialKind::Login, true, &folder_a.id, vec![tag_a.clone()]);
    let l2 = create_credential(tc, "登录二", CredentialKind::Login, true, &folder_a.id, vec![tag_a.clone()]);
    let l3 = create_credential(tc, "登录三", CredentialKind::Login, false, &folder_a.id, vec![tag_a.clone()]);
    let l4 = create_credential(tc, "登录四", CredentialKind::Login, true, &folder_b.id, vec![tag_b.clone()]);
    let l5 = create_credential(tc, "登录草稿", CredentialKind::Login, false, &folder_a.id, vec![tag_b.clone()]);
    for l in [&l1, &l2, &l3, &l4] {
        all_ids.push(l.item_id.clone());
        login_ids.push(l.item_id.clone());
        login_confirmed_ids.push(l.item_id.clone());
    }
    all_ids.push(l5.item_id.clone());
    login_ids.push(l5.item_id.clone());
    tc.core()
        .with_tx(|conn| {
            conn.execute(
                "UPDATE credentials SET status = 'draft_pending_completion' WHERE item_id = ?1",
                rusqlite::params![l5.item_id],
            )?;
            Ok(())
        })
        .unwrap();

    let a1 = create_credential(tc, "API一", CredentialKind::ApiKey, true, &folder_a.id, vec![tag_a.clone()]);
    let a2 = create_credential(tc, "API二", CredentialKind::ApiKey, false, &folder_b.id, vec![tag_b.clone()]);
    let s1 = create_credential(tc, "服务器一", CredentialKind::Server, true, &folder_a.id, vec![tag_a.clone()]);
    let li1 = create_credential(tc, "许可证一", CredentialKind::License, false, &folder_a.id, vec![tag_a.clone()]);
    let sn1 = create_credential(tc, "安全笔记一", CredentialKind::SecureNote, true, &folder_b.id, vec![tag_a.clone()]);
    let o1 = create_credential(tc, "其他一", CredentialKind::Other, false, &folder_a.id, vec![tag_b.clone()]);
    for c in [&a1, &a2, &s1, &li1, &sn1, &o1] {
        all_ids.push(c.item_id.clone());
    }

    Fixture {
        folder_a: folder_a.id,
        tag_a,
        tag_b,
        all_ids,
        login_ids,
        login_confirmed_ids,
        login_draft_id: l5.item_id,
    }
}

fn list(
    tc: &TestCore,
    kind: Option<CredentialKind>,
    favorite: Option<bool>,
    folder_id: Option<String>,
    tag_id: Option<String>,
    status: Option<CredentialStatus>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> CredentialListResponse {
    credentials::credential_list(
        &tc.core(),
        CredentialListRequest {
            folder_id,
            tag_id,
            status,
            kind,
            favorite,
            limit,
            offset,
        },
    )
    .unwrap()
}

fn ids(res: &CredentialListResponse) -> Vec<String> {
    res.items.iter().map(|i| i.item_id.clone()).collect()
}

#[test]
fn credential_list_kind_filter_cross_page_total_empty_page_and_unset_compatibility() {
    let tc = TestCore::new();
    let f = setup_fixture(&tc);

    // Unset kind remains compatible: all credentials (mixed kinds) are returned.
    let unfiltered = list(&tc, None, None, None, None, None, Some(200), Some(0));
    assert_eq!(unfiltered.total, f.all_ids.len() as i64);
    assert_eq!(unfiltered.items.len(), f.all_ids.len());
    assert!(unfiltered
        .items
        .iter()
        .any(|i| i.credential_kind == CredentialKind::ApiKey));
    assert!(unfiltered
        .items
        .iter()
        .any(|i| i.credential_kind == CredentialKind::License));

    // Full filtered result establishes expected ordering and total.
    let full = list(
        &tc,
        Some(CredentialKind::Login),
        None,
        None,
        None,
        None,
        Some(200),
        Some(0),
    );
    assert_eq!(full.total, f.login_ids.len() as i64);
    assert_eq!(full.items.len(), f.login_ids.len());
    assert!(full
        .items
        .iter()
        .all(|i| i.credential_kind == CredentialKind::Login));
    let expected_order = ids(&full);
    assert_eq!(expected_order.len(), 5);

    // Cross-page hits: limit=2 across pages must cover every filtered item once
    // (including the draft-kind login when no status filter is supplied).
    let mut paged = Vec::new();
    for (offset, expected_len) in [(0i64, 2usize), (2, 2), (4, 1)] {
        let page = list(
            &tc,
            Some(CredentialKind::Login),
            None,
            None,
            None,
            None,
            Some(2),
            Some(offset),
        );
        assert_eq!(page.total, 5, "total must reflect the kind filter, not the page");
        assert_eq!(page.limit, 2);
        assert_eq!(page.offset, offset);
        assert_eq!(page.items.len(), expected_len);
        paged.extend(ids(&page));
    }
    assert_eq!(paged, expected_order);
    assert_eq!(paged.len(), 5);
    let mut unique = paged.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), 5);

    // Empty page beyond total keeps the filtered total and response shape.
    let empty_page = list(
        &tc,
        Some(CredentialKind::Login),
        None,
        None,
        None,
        None,
        Some(2),
        Some(6),
    );
    assert!(empty_page.items.is_empty());
    assert_eq!(empty_page.total, 5);
    assert_eq!(empty_page.limit, 2);
    assert_eq!(empty_page.offset, 6);
    let value = serde_json::to_value(&empty_page).unwrap();
    let obj = value.as_object().unwrap();
    let mut keys: Vec<&str> = obj.keys().map(|k| k.as_str()).collect();
    keys.sort();
    assert_eq!(keys, vec!["items", "limit", "offset", "total"]);

    // Response never contains secret values.
    let serialized = serde_json::to_string(&full).unwrap();
    assert!(!serialized.contains(common::TEST_CREDENTIAL_SECRET));
    assert!(full
        .items
        .iter()
        .all(|i| i.credential_kind == CredentialKind::Login));
}

#[test]
fn credential_list_kind_combines_with_existing_filters_and_preserves_lock_behavior() {
    let tc = TestCore::new();
    let f = setup_fixture(&tc);

    // kind + favorite + folder + tag + status all combine in the same predicate.
    let combined = list(
        &tc,
        Some(CredentialKind::Login),
        Some(true),
        Some(f.folder_a.clone()),
        Some(f.tag_a.clone()),
        Some(CredentialStatus::Confirmed),
        Some(1),
        Some(0),
    );
    assert_eq!(combined.total, 2);
    assert_eq!(combined.items.len(), 1);
    let second = list(
        &tc,
        Some(CredentialKind::Login),
        Some(true),
        Some(f.folder_a.clone()),
        Some(f.tag_a.clone()),
        Some(CredentialStatus::Confirmed),
        Some(1),
        Some(1),
    );
    assert_eq!(second.total, 2);
    assert_eq!(second.items.len(), 1);
    let both = [combined.items[0].item_id.clone(), second.items[0].item_id.clone()];
    assert!(both.iter().all(|id| f.login_confirmed_ids.contains(id)));

    // status filter excludes the draft; draft filter + kind finds only the draft.
    let confirmed_logins = list(
        &tc,
        Some(CredentialKind::Login),
        None,
        Some(f.folder_a.clone()),
        None,
        Some(CredentialStatus::Confirmed),
        Some(200),
        Some(0),
    );
    assert_eq!(confirmed_logins.total, 3);
    assert!(!ids(&confirmed_logins).contains(&f.login_draft_id));
    let drafts = list(
        &tc,
        Some(CredentialKind::Login),
        Some(false),
        Some(f.folder_a.clone()),
        Some(f.tag_b.clone()),
        Some(CredentialStatus::DraftPendingCompletion),
        Some(10),
        Some(0),
    );
    assert_eq!(drafts.total, 1);
    assert_eq!(drafts.items[0].item_id, f.login_draft_id);

    // Another kind combined with favorite/folder/tag resolves to only its match.
    let api = list(
        &tc,
        Some(CredentialKind::ApiKey),
        Some(true),
        Some(f.folder_a.clone()),
        Some(f.tag_a.clone()),
        Some(CredentialStatus::Confirmed),
        Some(10),
        Some(0),
    );
    assert_eq!(api.total, 1);
    assert_eq!(api.items[0].credential_kind, CredentialKind::ApiKey);

    // Empty result keeps total 0 and empty page shape.
    let none = list(
        &tc,
        Some(CredentialKind::ApiKey),
        Some(false),
        Some(f.folder_a.clone()),
        Some(f.tag_a.clone()),
        Some(CredentialStatus::Confirmed),
        Some(5),
        Some(0),
    );
    assert_eq!(none.total, 0);
    assert!(none.items.is_empty());

    // Locked vault rejects kind/favorite combined list without leaking data.
    vault::vault_lock(&tc.core()).unwrap();
    let locked = credentials::credential_list(
        &tc.core(),
        CredentialListRequest {
            folder_id: Some(f.folder_a.clone()),
            tag_id: Some(f.tag_a.clone()),
            status: Some(CredentialStatus::Confirmed),
            kind: Some(CredentialKind::Login),
            favorite: Some(true),
            limit: Some(10),
            offset: Some(0),
        },
    )
    .unwrap_err();
    assert_eq!(locked.code, "VAULT_LOCKED");
    let err_value = serde_json::to_value(&locked).unwrap();
    let err_obj = err_value.as_object().unwrap();
    assert_eq!(err_obj.len(), 3);
    assert!(err_obj.contains_key("code"));
    assert!(err_obj.contains_key("message"));
    assert!(err_obj.contains_key("retryable"));
    vault::vault_unlock(
        &tc.core(),
        VaultUnlockRequest {
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    let after_unlock = list(
        &tc,
        Some(CredentialKind::Login),
        Some(true),
        Some(f.folder_a.clone()),
        Some(f.tag_a.clone()),
        Some(CredentialStatus::Confirmed),
        Some(10),
        Some(0),
    );
    assert_eq!(after_unlock.total, 2);
}

#[test]
fn credential_list_kind_uses_existing_credential_kind_values() {
    for (raw, expected) in [
        ("login", CredentialKind::Login),
        ("api_key", CredentialKind::ApiKey),
        ("server", CredentialKind::Server),
        ("license", CredentialKind::License),
        ("secure_note", CredentialKind::SecureNote),
        ("other", CredentialKind::Other),
    ] {
        let parsed = parse_request::<CredentialListRequest>(serde_json::json!({ "kind": raw }))
            .unwrap_or_else(|e| panic!("kind {raw} rejected: {}", e.code));
        assert_eq!(parsed.kind, Some(expected));
    }
    // UI-only label values are not backend enum values; adapter must map them first.
    let err = parse_request::<CredentialListRequest>(serde_json::json!({ "kind": "website" }))
        .unwrap_err();
    assert_eq!(err.code, "INVALID_REQUEST");
    let omitted = parse_request::<CredentialListRequest>(serde_json::json!({ "limit": 10 }))
        .unwrap();
    assert_eq!(omitted.kind, None);
}
