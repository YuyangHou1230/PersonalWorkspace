mod common;

use common::TestCore;
use personal_workspace_lib::domain::*;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::error::ApiError;
use personal_workspace_lib::service::{notes, organize, search, trash};

#[test]
fn note_create_save_reopen_persists() {
    let tc = TestCore::new();
    let note = tc.create_note("会议纪要", "初始正文");
    assert_eq!(note.version, 1);
    let saved = notes::note_save(
        &tc.core(),
        NoteSaveRequest {
            item_id: note.id.clone(),
            title: Some("会议纪要更新".to_string()),
            markdown_body: "更新后的正文内容".to_string(),
            base_version: 1,
            cause: NoteSaveCause::Manual,
        },
    )
    .unwrap();
    assert_eq!(saved.version, 2);
    assert_eq!(saved.title, "会议纪要更新");
    assert_eq!(saved.markdown_body, "更新后的正文内容");
    tc.reopen();
    let loaded = notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: note.id.clone(),
        },
    )
    .unwrap();
    assert_eq!(loaded.markdown_body, "更新后的正文内容");
    assert_eq!(loaded.title, "会议纪要更新");
    assert_eq!(loaded.version, 2);
}

#[test]
fn optimistic_version_conflict_preserves_saved_body() {
    let tc = TestCore::new();
    let note = tc.create_note("冲突测试", "第一版");
    notes::note_save(
        &tc.core(),
        NoteSaveRequest {
            item_id: note.id.clone(),
            title: None,
            markdown_body: "第二版".to_string(),
            base_version: 1,
            cause: NoteSaveCause::Autosave,
        },
    )
    .unwrap();
    let err = notes::note_save(
        &tc.core(),
        NoteSaveRequest {
            item_id: note.id.clone(),
            title: None,
            markdown_body: "基于旧版本的输入".to_string(),
            base_version: 1,
            cause: NoteSaveCause::Autosave,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "VERSION_CONFLICT");
    let loaded = notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: note.id,
        },
    )
    .unwrap();
    assert_eq!(loaded.markdown_body, "第二版");
    assert_eq!(loaded.version, 2);
}

#[test]
fn note_version_retained_fifty_and_restore_keeps_current() {
    let tc = TestCore::new();
    let note = tc.create_note("版本测试", "v0");
    let mut version = note.version;
    for i in 1..=60 {
        let saved = notes::note_save(
            &tc.core(),
            NoteSaveRequest {
                item_id: note.id.clone(),
                title: None,
                markdown_body: format!("v{}", i),
                base_version: version,
                cause: NoteSaveCause::Autosave,
            },
        )
        .unwrap();
        version = saved.version;
    }
    let list = notes::note_version_list(
        &tc.core(),
        NoteVersionListRequest {
            item_id: note.id.clone(),
            limit: Some(200),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(list.total, 50);
    assert_eq!(list.versions.len(), 50);
    let oldest_kept = list.versions.last().unwrap().version_no;
    assert!(oldest_kept > 1);

    let target_no = list.versions[5].version_no;
    let target = notes::note_version_get(
        &tc.core(),
        NoteVersionGetRequest {
            item_id: note.id.clone(),
            version_no: target_no,
        },
    )
    .unwrap();
    let restored = notes::note_version_restore(
        &tc.core(),
        NoteVersionRestoreRequest {
            item_id: note.id.clone(),
            version_no: target_no,
            base_version: version,
        },
    )
    .unwrap();
    assert_eq!(restored.markdown_body, target.markdown_body);
    assert_eq!(restored.version, version + 1);
    let list_after = notes::note_version_list(
        &tc.core(),
        NoteVersionListRequest {
            item_id: note.id.clone(),
            limit: Some(200),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(list_after.total, 50);
    let latest = notes::note_version_get(
        &tc.core(),
        NoteVersionGetRequest {
            item_id: note.id.clone(),
            version_no: list_after.versions[0].version_no,
        },
    )
    .unwrap();
    assert_eq!(latest.markdown_body, target.markdown_body);
    let previous = notes::note_version_get(
        &tc.core(),
        NoteVersionGetRequest {
            item_id: note.id.clone(),
            version_no: list_after.versions[1].version_no,
        },
    )
    .unwrap();
    assert_eq!(previous.markdown_body, "v60");
}

#[test]
fn note_version_restore_only_changes_target_note() {
    let tc = TestCore::new();
    let note_a = tc.create_note("A", "A1");
    let saved = notes::note_save(
        &tc.core(),
        NoteSaveRequest {
            item_id: note_a.id.clone(),
            title: None,
            markdown_body: "A2".to_string(),
            base_version: 1,
            cause: NoteSaveCause::Manual,
        },
    )
    .unwrap();
    let note_b = tc.create_note("B", "B1");
    notes::note_version_restore(
        &tc.core(),
        NoteVersionRestoreRequest {
            item_id: note_a.id.clone(),
            version_no: 1,
            base_version: saved.version,
        },
    )
    .unwrap();
    let b = notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: note_b.id.clone(),
        },
    )
    .unwrap();
    assert_eq!(b.markdown_body, "B1");
    let a = notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: note_a.id,
        },
    )
    .unwrap();
    assert_eq!(a.markdown_body, "A1");
}

#[test]
fn note_meta_sensitivity_inheritance() {
    let tc = TestCore::new();
    let folder = tc.create_folder("私人文件夹", FolderScope::Workspace, Sensitivity::Private);
    let note = notes::note_create(
        &tc.core(),
        NoteCreateRequest {
            title: "继承测试".to_string(),
            markdown_body: "正文".to_string(),
            folder_id: Some(folder.id.clone()),
            tag_ids: Vec::new(),
            sensitivity: None,
            favorite: None,
            pinned: None,
        },
    )
    .unwrap();
    assert_eq!(note.explicit_sensitivity, None);
    assert_eq!(note.effective_sensitivity, Sensitivity::Private);
    let updated = notes::note_update_meta(
        &tc.core(),
        NoteUpdateMetaRequest {
            item_id: note.id.clone(),
            expected_version: note.version,
            title: None,
            folder_id: None,
            tag_ids: None,
            favorite: Some(true),
            pinned: None,
            archived: None,
            sensitivity: Some(Some(Sensitivity::Normal)),
        },
    )
    .unwrap();
    assert_eq!(updated.effective_sensitivity, Sensitivity::Normal);
    let err = notes::note_update_meta(
        &tc.core(),
        NoteUpdateMetaRequest {
            item_id: note.id,
            expected_version: updated.version,
            title: None,
            folder_id: None,
            tag_ids: None,
            favorite: None,
            pinned: None,
            archived: None,
            sensitivity: Some(Some(Sensitivity::Secret)),
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "SENSITIVITY_SECRET_USE_VAULT");
    let _ = organize::folder_list(
        &tc.core(),
        FolderListRequest {
            scope: Some(FolderScope::Workspace),
        },
    )
    .unwrap();
}

#[test]
fn note_delete_removes_search_and_trash_restore_reindexes() {
    let tc = TestCore::new();
    let note = tc.create_note("独特标记ABC", "正文含独有词汇甲乙丙");
    let found = search::search_query(
        &tc.core(),
        SearchQueryRequest {
            query: "甲乙丙".to_string(),
            types: vec![ItemType::Note],
            folder_id: None,
            tag_ids: Vec::new(),
            date_from: None,
            date_to: None,
            date_field: None,
            source_kinds: Vec::new(),
            favorite: None,
            include_archived: None,
            limit: Some(20),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(found.total, 1);
    let deleted = notes::note_delete(
        &tc.core(),
        NoteDeleteRequest {
            item_id: note.id.clone(),
            expected_version: None,
        },
    )
    .unwrap();
    assert!(!deleted.deleted_at.is_empty());
    let after_delete = search::search_query(
        &tc.core(),
        SearchQueryRequest {
            query: "甲乙丙".to_string(),
            types: vec![ItemType::Note],
            folder_id: None,
            tag_ids: Vec::new(),
            date_from: None,
            date_to: None,
            date_field: None,
            source_kinds: Vec::new(),
            favorite: None,
            include_archived: None,
            limit: Some(20),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(after_delete.total, 0);
    let trash_list = trash::trash_list(
        &tc.core(),
        TrashListRequest {
            limit: Some(20),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(trash_list.total, 1);
    let restore = trash::trash_restore(
        &tc.core(),
        TrashRestoreRequest {
            item_ids: vec![note.id.clone()],
            folder_choices: None,
        },
    )
    .unwrap();
    assert_eq!(restore.restored_ids, vec![note.id.clone()]);
    assert!(restore.pending_folder_choice_ids.is_empty());
    let after_restore = search::search_query(
        &tc.core(),
        SearchQueryRequest {
            query: "甲乙丙".to_string(),
            types: vec![ItemType::Note],
            folder_id: None,
            tag_ids: Vec::new(),
            date_from: None,
            date_to: None,
            date_field: None,
            source_kinds: Vec::new(),
            favorite: None,
            include_archived: None,
            limit: Some(20),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(after_restore.total, 1);
    let _ = ApiError::from_code("NOT_FOUND");
}
