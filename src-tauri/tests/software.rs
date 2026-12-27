mod common;

use common::TestCore;
use personal_workspace_lib::domain::*;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::service::{credentials, software, vault};

#[test]
fn software_duplicate_detection_no_auto_merge() {
    let tc = TestCore::new();
    let first = tc.create_software("示例剪辑 软件", Some("https://Example.com/app/"));
    let dup = software::software_check_duplicates(
        &tc.core(),
        SoftwareCheckDuplicatesRequest {
            name: " 示例剪辑  软件 ".to_string(),
            website: Some("http://www.example.com/app".to_string()),
            exclude_item_id: None,
        },
    )
    .unwrap();
    assert_eq!(dup.candidates.len(), 1);
    assert_eq!(dup.candidates[0].item_id, first.id);
    assert_eq!(dup.candidates[0].reason, "name_and_website");
    let second = tc.create_software("示例剪辑 软件", Some("https://Example.com/app/"));
    assert_ne!(first.id, second.id);
    let list = software::software_list(
        &tc.core(),
        SoftwareListRequest {
            folder_id: None,
            tag_id: None,
            status: None,
            software_kind: None,
            favorite: None,
            archived: None,
            include_archived: None,
            include_drafts: None,
            limit: Some(50),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(list.total, 2);
}

#[test]
fn software_cancel_draft_produces_no_formal_item() {
    let tc = TestCore::new();
    let created = software::software_create(
        &tc.core(),
        SoftwareCreateRequest {
            name: "草稿软件".to_string(),
            software_kind: SoftwareKind::WebService,
            website: Some("https://example.invalid".to_string()),
            download_url: None,
            platforms: Vec::new(),
            category: None,
            status: None,
            rating: None,
            purpose: Some("由 Agent 发起".to_string()),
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
    assert!(created.item.is_draft);
    let inbox = credentials::inbox_list(&tc.core()).unwrap();
    assert_eq!(inbox.software_drafts.len(), 1);
    software::software_cancel_draft(
        &tc.core(),
        ItemIdRequest {
            item_id: created.item.id.clone(),
        },
    )
    .unwrap();
    let get_err = software::software_get(
        &tc.core(),
        ItemIdRequest {
            item_id: created.item.id,
        },
    )
    .unwrap_err();
    assert_eq!(get_err.code, "NOT_FOUND");
    let inbox_after = credentials::inbox_list(&tc.core()).unwrap();
    assert!(inbox_after.software_drafts.is_empty());
}

#[test]
fn software_locked_hides_credential_links() {
    let tc = TestCore::new();
    tc.setup_vault();
    let sw = tc.create_software("关联软件", Some("https://example.invalid/sw"));
    let note = tc.create_note("使用心得", "正文");
    software::item_link_add(
        &tc.core(),
        ItemLinkAddRequest {
            from_item_id: note.id.clone(),
            to_item_id: sw.id.clone(),
            relation: LinkRelation::RelatedSoftware,
        },
    )
    .unwrap();
    let credential = tc.create_credential("示例站点", "password", common::TEST_CREDENTIAL_SECRET);
    software::item_link_add(
        &tc.core(),
        ItemLinkAddRequest {
            from_item_id: sw.id.clone(),
            to_item_id: credential.item_id.clone(),
            relation: LinkRelation::RelatedCredential,
        },
    )
    .unwrap();
    let unlocked_detail = software::software_get(
        &tc.core(),
        ItemIdRequest {
            item_id: sw.id.clone(),
        },
    )
    .unwrap();
    assert!(!unlocked_detail.linked_credentials.locked);
    assert_eq!(unlocked_detail.linked_credentials.items.len(), 1);
    assert!(unlocked_detail
        .links
        .iter()
        .any(|l| l.relation == LinkRelation::RelatedCredential));
    vault::vault_lock(&tc.core()).unwrap();
    let locked_detail = software::software_get(
        &tc.core(),
        ItemIdRequest {
            item_id: sw.id.clone(),
        },
    )
    .unwrap();
    assert!(locked_detail.linked_credentials.locked);
    assert!(locked_detail.linked_credentials.items.is_empty());
    assert!(!locked_detail
        .links
        .iter()
        .any(|l| l.relation == LinkRelation::RelatedCredential));
    let serialized = serde_json::to_string(&locked_detail).unwrap();
    assert!(!serialized.contains("示例站点"));
    assert!(!serialized.contains("demo-user"));
    let links = software::item_link_list(
        &tc.core(),
        ItemIdRequest {
            item_id: sw.id,
        },
    )
    .unwrap();
    assert!(links.has_locked);
    assert!(links.links.is_none());
    assert!(links.credential_links_locked.is_none());
    let locked_json = serde_json::to_value(&links).unwrap();
    let locked_obj = locked_json.as_object().unwrap();
    assert_eq!(locked_obj.len(), 1);
    assert_eq!(locked_obj.get("hasLocked").and_then(|v| v.as_bool()), Some(true));
    assert!(!locked_obj.contains_key("links"));
    assert!(!locked_obj.contains_key("credentialLinksLocked"));
}

#[test]
fn software_update_validates_website_and_download_url_and_updates_fields() {
    let tc = TestCore::new();
    let sw = tc.create_software("更新测试软件", Some("https://example.invalid/old"));
    let updated = software::software_update(
        &tc.core(),
        SoftwareUpdateRequest {
            item_id: sw.id.clone(),
            expected_version: sw.version,
            name: Some("更新后的软件".to_string()),
            software_kind: None,
            website: Some(Some("https://example.invalid/new".to_string())),
            download_url: Some(Some("https://example.invalid/download".to_string())),
            platforms: None,
            category: None,
            status: None,
            rating: None,
            purpose: None,
            pros: None,
            cons: None,
            notes: None,
            folder_id: None,
            tag_ids: None,
            sensitivity: None,
            favorite: None,
            pinned: None,
            archived: None,
        },
    )
    .unwrap();
    assert_eq!(updated.name, "更新后的软件");
    assert_eq!(updated.website.as_deref(), Some("https://example.invalid/new"));
    assert_eq!(
        updated.download_url.as_deref(),
        Some("https://example.invalid/download")
    );
    assert_eq!(updated.version, sw.version + 1);

    let invalid = software::software_update(
        &tc.core(),
        SoftwareUpdateRequest {
            item_id: sw.id.clone(),
            expected_version: updated.version,
            name: None,
            software_kind: None,
            website: Some(Some("not-a-url".to_string())),
            download_url: None,
            platforms: None,
            category: None,
            status: None,
            rating: None,
            purpose: None,
            pros: None,
            cons: None,
            notes: None,
            folder_id: None,
            tag_ids: None,
            sensitivity: None,
            favorite: None,
            pinned: None,
            archived: None,
        },
    )
    .unwrap_err();
    assert_eq!(invalid.code, "VALIDATION_FAILED");
    let after_invalid = software::software_get(
        &tc.core(),
        ItemIdRequest {
            item_id: sw.id.clone(),
        },
    )
    .unwrap();
    assert_eq!(after_invalid.version, updated.version);
    assert_eq!(
        after_invalid.website.as_deref(),
        Some("https://example.invalid/new")
    );

    let cleared = software::software_update(
        &tc.core(),
        SoftwareUpdateRequest {
            item_id: sw.id.clone(),
            expected_version: updated.version,
            name: None,
            software_kind: None,
            website: Some(None),
            download_url: Some(None),
            platforms: None,
            category: None,
            status: None,
            rating: None,
            purpose: None,
            pros: None,
            cons: None,
            notes: None,
            folder_id: None,
            tag_ids: None,
            sensitivity: None,
            favorite: None,
            pinned: None,
            archived: None,
        },
    )
    .unwrap();
    assert_eq!(cleared.website, None);
    assert_eq!(cleared.download_url, None);
    assert_eq!(cleared.version, updated.version + 1);
}
