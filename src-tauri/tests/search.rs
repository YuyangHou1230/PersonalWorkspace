mod common;

use common::TestCore;
use personal_workspace_lib::domain::*;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::service::{credentials, notes, search, vault};

fn query(text: &str) -> SearchQueryRequest {
    SearchQueryRequest {
        query: text.to_string(),
        types: Vec::new(),
        folder_id: None,
        tag_ids: Vec::new(),
        date_from: None,
        date_to: None,
        date_field: None,
        source_kinds: Vec::new(),
        favorite: None,
        include_archived: None,
        limit: Some(50),
        offset: Some(0),
    }
}

#[test]
fn search_chinese_no_space_and_english_case_insensitive() {
    let tc = TestCore::new();
    tc.create_note(
        "会议纪要",
        "今天讨论了世界你好 和 API 接口，Hello World https://example.com/a?b=1",
    );
    let r = search::search_query(&tc.core(), query("世界你")).unwrap();
    assert_eq!(r.total, 1);
    assert!(r.hits[0].highlights.iter().any(|h| h.field == "title" || h.field == "snippet"));
    let r = search::search_query(&tc.core(), query("hello")).unwrap();
    assert_eq!(r.total, 1);
    let r = search::search_query(&tc.core(), query("HELLO")).unwrap();
    assert_eq!(r.total, 1);
    let r = search::search_query(&tc.core(), query("example.com")).unwrap();
    assert_eq!(r.total, 1);
    let r = search::search_query(&tc.core(), query("，Hello")).unwrap();
    assert_eq!(r.total, 1);
}

#[test]
fn search_two_char_fallback_and_filters() {
    let tc = TestCore::new();
    let note = tc.create_note("接口设计", "中文短词测试：你好 与 世界");
    tc.create_software("示例软件", Some("https://example.invalid/soft"));
    let r = search::search_query(&tc.core(), query("你好")).unwrap();
    assert_eq!(r.total, 1);
    assert_eq!(r.hits[0].item_id, note.id);
    let software = tc.create_software("独特软件词", None);
    let mut req = query("独特软件词");
    req.types = vec![ItemType::Note];
    assert_eq!(search::search_query(&tc.core(), req).unwrap().total, 0);
    let mut req = query("独特软件词");
    req.types = vec![ItemType::Software];
    let res = search::search_query(&tc.core(), req).unwrap();
    assert_eq!(res.total, 1);
    assert_eq!(res.hits[0].item_id, software.id);
    assert_eq!(res.hits[0].is_draft, false);
}

#[test]
fn search_excludes_locked_credentials_and_never_indexes_secrets() {
    let tc = TestCore::new();
    tc.setup_vault();
    let credential = tc.create_credential(
        "示例服务",
        "password",
        common::TEST_CREDENTIAL_SECRET,
    );
    let unlocked_hit = search::search_query(&tc.core(), query("示例服务")).unwrap();
    assert!(unlocked_hit.credentials_included);
    assert_eq!(unlocked_hit.total, 1);
    assert_eq!(unlocked_hit.hits[0].item_type, ItemType::Credential);
    assert!(!serde_json::to_string(&unlocked_hit).unwrap().contains(common::TEST_CREDENTIAL_SECRET));
    let secret_search = search::search_query(&tc.core(), query(common::TEST_CREDENTIAL_SECRET)).unwrap();
    assert_eq!(secret_search.total, 0);
    vault::vault_lock(&tc.core()).unwrap();
    let locked_hit = search::search_query(&tc.core(), query("示例服务")).unwrap();
    assert!(!locked_hit.credentials_included);
    assert_eq!(locked_hit.total, 0);
    let indexed_secret_hits: i64 = tc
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
    assert_eq!(indexed_secret_hits, 0);
    let _ = (credential.item_id, notes::note_list);
}
