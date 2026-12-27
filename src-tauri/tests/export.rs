mod common;

use common::TestCore;
use personal_workspace_lib::domain::*;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::error::ApiResult;
use personal_workspace_lib::service::{attachments, credentials, export, notes, software, vault};
use personal_workspace_lib::state::AppCore;
use std::collections::HashSet;
use std::path::Path;
use std::sync::mpsc;
use std::sync::Arc;
use std::time::{Duration, Instant};

fn all_scope() -> ExportScopeInput {
    ExportScopeInput {
        kind: "allOrdinary".to_string(),
        folder_id: None,
        item_ids: None,
    }
}

fn folder_scope(folder_id: &str) -> ExportScopeInput {
    ExportScopeInput {
        kind: "folder".to_string(),
        folder_id: Some(folder_id.to_string()),
        item_ids: None,
    }
}

fn items_scope(ids: &[&str]) -> ExportScopeInput {
    ExportScopeInput {
        kind: "items".to_string(),
        folder_id: None,
        item_ids: Some(ids.iter().map(|s| s.to_string()).collect()),
    }
}

fn create_note(tc: &TestCore, folder_id: Option<&str>, title: &str, body: &str) -> NoteDetailDto {
    notes::note_create(
        &tc.core(),
        NoteCreateRequest {
            title: title.to_string(),
            markdown_body: body.to_string(),
            folder_id: folder_id.map(|s| s.to_string()),
            tag_ids: Vec::new(),
            sensitivity: None,
            favorite: None,
            pinned: None,
        },
    )
    .unwrap()
}

fn create_software(tc: &TestCore, folder_id: Option<&str>, name: &str) -> SoftwareDetailDto {
    software::software_create(
        &tc.core(),
        SoftwareCreateRequest {
            name: name.to_string(),
            software_kind: SoftwareKind::Desktop,
            website: Some("https://example.invalid/sw".to_string()),
            download_url: None,
            platforms: Vec::new(),
            category: None,
            status: None,
            rating: None,
            purpose: None,
            pros: None,
            cons: None,
            notes: None,
            folder_id: folder_id.map(|s| s.to_string()),
            tag_ids: Vec::new(),
            sensitivity: None,
            favorite: None,
            save_as_draft: Some(false),
        },
    )
    .unwrap()
    .item
}

fn attach(tc: &TestCore, item_id: &str, bytes: &[u8]) -> AttachmentDto {
    let source = tc
        .data_dir
        .join(format!("export-attachment-{}.bin", uuid::Uuid::new_v4()));
    std::fs::write(&source, bytes).unwrap();
    attachments::attachment_add(
        &tc.core(),
        AttachmentAddRequest {
            item_id: item_id.to_string(),
            source_path: source.to_string_lossy().to_string(),
            file_name: None,
        },
    )
    .unwrap()
}

fn assert_no_export_temp_dirs(dir: &std::path::Path) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            assert!(
                !name.contains(".export-tmp-"),
                "leftover export temp dir: {}",
                name
            );
        }
    }
}

#[test]
fn export_all_ordinary_excludes_private_draft_and_vault() {
    let tc = TestCore::new();
    tc.setup_vault();
    let normal_note = create_note(&tc, None, "普通笔记导出", "普通正文");
    let private_folder = tc.create_folder("私人", FolderScope::Workspace, Sensitivity::Private);
    let private_note = create_note(
        &tc,
        Some(&private_folder.id),
        "私人笔记导出",
        "私人正文",
    );
    let credential = tc.create_credential("保险库站点", "password", common::TEST_CREDENTIAL_SECRET);
    let draft = software::software_create(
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
    .unwrap()
    .item;
    let preview = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    assert_eq!(preview.excluded_private_count, 1);
    assert_eq!(preview.excluded_draft_count, 1);
    assert_eq!(preview.excluded_credential_count, 1);
    assert!(preview.items.iter().any(|i| i.item_id == normal_note.id));
    assert!(!preview.items.iter().any(|i| i.item_id == private_note.id));
    assert!(!preview.items.iter().any(|i| i.item_id == credential.item_id));
    assert!(!preview.items.iter().any(|i| i.item_id == draft.id));
    let target = tc.data_dir.join("export-default");
    let run = export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: preview.plan_id.clone(),
            target_dir: target.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    assert!(run.written_files >= 3);
    let manifest = std::fs::read_to_string(&run.manifest_path).unwrap();
    assert!(manifest.contains("普通笔记导出"));
    assert!(manifest.contains("\"planId\""));
    assert!(!manifest.contains("私人笔记导出"));
    assert!(!manifest.contains("保险库站点"));
    assert!(!manifest.contains("草稿软件"));
    let note_file =
        std::fs::read_to_string(target.join(format!("notes/{}.md", normal_note.id))).unwrap();
    assert!(note_file.contains("普通正文"));
    assert!(!target.join("notes").join(format!("{}.md", private_note.id)).exists());
}

#[test]
fn export_run_roundtrip_markdown_json_attachments_with_explicit_private() {
    let tc = TestCore::new();
    tc.setup_vault();
    let folder = tc.create_folder("项目", FolderScope::Workspace, Sensitivity::Private);
    let private_note = create_note(
        &tc,
        Some(&folder.id),
        "私人笔记已勾选",
        "# 标题\n正文内容",
    );
    let att = attach(&tc, &private_note.id, b"SYNTHETIC-EXPORT-ATTACHMENT");
    let sw = create_software(&tc, None, "导出软件");
    let preview = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: vec![private_note.id.clone()],
        },
    )
    .unwrap();
    assert!(preview.items.iter().any(|i| i.item_id == private_note.id
        && i.included_reason == "privateSelected"));
    assert_eq!(preview.total_attachments, 1);
    let target = tc.data_dir.join("export-private");
    let run = export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: preview.plan_id.clone(),
            target_dir: target.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    assert_eq!(run.written_attachments, 1);
    let note_file =
        std::fs::read_to_string(target.join(format!("notes/{}.md", private_note.id))).unwrap();
    assert!(note_file.contains("私人笔记已勾选"));
    assert!(note_file.contains("正文内容"));
    let software_json: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(target.join("software/software.json")).unwrap(),
    )
    .unwrap();
    let arr = software_json.as_array().unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["name"], sw.name);
    assert!(arr[0].get("relatedNoteIds").is_some());
    let copied = std::fs::read_dir(target.join(format!("notes/{}-attachments", private_note.id)))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(
        std::fs::read(&copied).unwrap(),
        b"SYNTHETIC-EXPORT-ATTACHMENT"
    );
    let manifest = std::fs::read_to_string(&run.manifest_path).unwrap();
    assert!(manifest.contains(&att.sha256));
    assert!(manifest.contains(&preview.plan_id));
    // Exporting is a transfer/save-as: source data must remain untouched.
    assert_eq!(
        notes::note_get(
            &tc.core(),
            ItemIdRequest {
                item_id: private_note.id.clone(),
            },
        )
        .unwrap()
        .markdown_body,
        "# 标题\n正文内容"
    );
    assert_eq!(
        attachments::attachment_list(
            &tc.core(),
            ItemIdRequest {
                item_id: private_note.id.clone(),
            },
        )
        .unwrap()
        .attachments
        .len(),
        1
    );
}

#[test]
fn export_folder_scope_is_exact_and_never_expands_to_siblings_or_children() {
    let tc = TestCore::new();
    let folder_a = tc.create_folder("文件夹A", FolderScope::Workspace, Sensitivity::Normal);
    let folder_a_child = tc.create_folder("A子文件夹", FolderScope::Workspace, Sensitivity::Normal);
    let folder_b = tc.create_folder("文件夹B", FolderScope::Workspace, Sensitivity::Normal);
    tc.core()
        .with_conn(|conn| {
            conn.execute(
                "UPDATE folders SET parent_id = ?1 WHERE id = ?2",
                rusqlite::params![folder_a.id, folder_a_child.id],
            )?;
            Ok(())
        })
        .unwrap();
    let note_a = create_note(&tc, Some(&folder_a.id), "A内笔记", "A正文");
    let note_a_child = create_note(&tc, Some(&folder_a_child.id), "A子笔记", "子正文");
    let note_b = create_note(&tc, Some(&folder_b.id), "B内笔记", "B正文");
    let sw_a = create_software(&tc, Some(&folder_a.id), "A内软件");
    let sw_b = create_software(&tc, Some(&folder_b.id), "B内软件");
    let private_folder = tc.create_folder("私人", FolderScope::Workspace, Sensitivity::Private);
    let private_a = create_note(&tc, Some(&private_folder.id), "私人笔记", "私人正文");
    let preview = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: folder_scope(&folder_a.id),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    assert!(preview.items.iter().any(|i| i.item_id == note_a.id));
    assert!(preview.items.iter().any(|i| i.item_id == sw_a.id));
    assert!(!preview.items.iter().any(|i| i.item_id == note_a_child.id));
    assert!(!preview.items.iter().any(|i| i.item_id == note_b.id));
    assert!(!preview.items.iter().any(|i| i.item_id == sw_b.id));
    assert!(!preview.items.iter().any(|i| i.item_id == private_a.id));
    assert_eq!(preview.excluded_private_count, 0);
    let target = tc.data_dir.join("export-folder-a");
    let run = export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: preview.plan_id,
            target_dir: target.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    assert!(target.join(format!("notes/{}.md", note_a.id)).exists());
    assert!(!target.join(format!("notes/{}.md", note_a_child.id)).exists());
    assert!(!target.join(format!("notes/{}.md", note_b.id)).exists());
    assert!(!target.join(format!("notes/{}.md", private_a.id)).exists());
    let sw_json: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(target.join("software/software.json")).unwrap(),
    )
    .unwrap();
    let arr = sw_json.as_array().unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["name"], sw_a.name);
    assert!(arr[0]["name"] != sw_b.name);
    let manifest = std::fs::read_to_string(&run.manifest_path).unwrap();
    assert!(manifest.contains("A内笔记"));
    assert!(!manifest.contains("A子笔记"));
    assert!(!manifest.contains("B内笔记"));
    assert!(!manifest.contains("B内软件"));
}

#[test]
fn export_items_scope_single_note_markdown_with_attachments_and_single_software_json() {
    let tc = TestCore::new();
    let note_a = create_note(&tc, None, "单篇导出", "单篇正文");
    let note_b = create_note(&tc, None, "未选笔记", "不应出现");
    let sw_a = create_software(&tc, None, "未选软件A");
    let att = attach(&tc, &note_a.id, b"SINGLE-NOTE-ATTACHMENT");
    let preview = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: items_scope(&[&note_a.id]),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    assert_eq!(preview.items.len(), 1);
    assert_eq!(preview.items[0].item_id, note_a.id);
    assert_eq!(preview.total_attachments, 1);
    let target = tc.data_dir.join("export-single-note");
    let run = export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: preview.plan_id.clone(),
            target_dir: target.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    assert_eq!(run.written_attachments, 1);
    let md = std::fs::read_to_string(target.join(format!("notes/{}.md", note_a.id))).unwrap();
    assert!(md.contains("单篇导出"));
    assert!(md.contains("单篇正文"));
    assert!(!target.join(format!("notes/{}.md", note_b.id)).exists());
    let sw_json: Vec<serde_json::Value> = serde_json::from_str(
        &std::fs::read_to_string(target.join("software/software.json")).unwrap(),
    )
    .unwrap();
    assert!(sw_json.is_empty());
    let copied = std::fs::read_dir(target.join(format!("notes/{}-attachments", note_a.id)))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(
        std::fs::read(&copied).unwrap(),
        b"SINGLE-NOTE-ATTACHMENT"
    );
    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&run.manifest_path).unwrap()).unwrap();
    assert_eq!(manifest["planId"].as_str(), Some(preview.plan_id.as_str()));
    assert_eq!(manifest["counts"]["notes"].as_i64(), Some(1));
    assert_eq!(manifest["counts"]["software"].as_i64(), Some(0));
    assert_eq!(
        manifest["notes"][0]["itemId"].as_str(),
        Some(note_a.id.as_str())
    );
    assert!(manifest.to_string().contains(&att.sha256));
    assert!(!manifest.to_string().contains("未选笔记"));
    assert!(!manifest.to_string().contains("未选软件A"));
    // Plan is single-use.
    let err = export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: preview.plan_id,
            target_dir: tc.data_dir.join("export-single-note-2").to_string_lossy().to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "EXPORT_PLAN_NOT_FOUND");

    // Single software selection writes only that software object.
    let preview_sw = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: items_scope(&[&sw_a.id]),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    let target_sw = tc.data_dir.join("export-single-software");
    export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: preview_sw.plan_id,
            target_dir: target_sw.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    let sw_json: Vec<serde_json::Value> = serde_json::from_str(
        &std::fs::read_to_string(target_sw.join("software/software.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(sw_json.len(), 1);
    assert_eq!(sw_json[0]["name"], sw_a.name);
    assert!(!target_sw.join(format!("notes/{}.md", note_a.id)).exists());
}

#[test]
fn export_scope_errors_missing_expired_and_stale_plans_cannot_expand_or_leak() {
    let tc = TestCore::new();
    tc.setup_vault();
    let folder_a = tc.create_folder("范围A", FolderScope::Workspace, Sensitivity::Normal);
    let folder_b = tc.create_folder("范围B", FolderScope::Workspace, Sensitivity::Normal);
    let note_a = create_note(&tc, Some(&folder_a.id), "范围A笔记", "A");
    let note_b = create_note(&tc, Some(&folder_b.id), "范围B笔记", "B");
    let private_b = tc.create_folder("范围B私人", FolderScope::Workspace, Sensitivity::Private);
    let private_note_b = create_note(&tc, Some(&private_b.id), "B私人", "B私人正文");
    let credential = tc.create_credential("范围凭据", "password", common::TEST_CREDENTIAL_SECRET);

    // Out-of-scope private opt-in is rejected, never silently included.
    let err = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: folder_scope(&folder_a.id),
            include_private_item_ids: vec![note_b.id.clone(), private_note_b.id.clone()],
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "EXPORT_SCOPE_INVALID");
    let err = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: vec![credential.item_id.clone()],
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "EXPORT_SCOPE_INVALID");

    // Invalid scopes / missing items / vault or draft selection are rejected.
    for scope in [
        ExportScopeInput {
            kind: "unknown".to_string(),
            folder_id: None,
            item_ids: None,
        },
        ExportScopeInput {
            kind: "folder".to_string(),
            folder_id: None,
            item_ids: None,
        },
        ExportScopeInput {
            kind: "items".to_string(),
            folder_id: None,
            item_ids: Some(Vec::new()),
        },
        ExportScopeInput {
            kind: "items".to_string(),
            folder_id: None,
            item_ids: Some(vec![credential.item_id.clone()]),
        },
        ExportScopeInput {
            kind: "items".to_string(),
            folder_id: None,
            item_ids: Some(vec!["00000000-0000-4000-8000-000000000000".to_string()]),
        },
        ExportScopeInput {
            kind: "allOrdinary".to_string(),
            folder_id: Some(folder_a.id.clone()),
            item_ids: None,
        },
    ] {
        let err = export::export_preview(
            &tc.core(),
            ExportPreviewRequest {
                scope,
                include_private_item_ids: Vec::new(),
            },
        )
        .unwrap_err();
        assert_eq!(err.code, "EXPORT_SCOPE_INVALID");
    }

    // Private item inside an items scope is excluded unless explicitly opted in.
    let private_preview = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: items_scope(&[&private_note_b.id, &note_a.id]),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    assert_eq!(private_preview.excluded_private_count, 1);
    assert!(private_preview.items.iter().all(|i| i.item_id != private_note_b.id));
    assert!(private_preview.items.iter().any(|i| i.item_id == note_a.id));

    // Missing / expired plans are rejected.
    let missing = export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: "00000000-0000-4000-8000-000000000000".to_string(),
            target_dir: tc.data_dir.join("exp-missing").to_string_lossy().to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(missing.code, "EXPORT_PLAN_NOT_FOUND");
    let preview_exp = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    {
        let core = tc.core();
        let mut plans = core.export_plans.lock().unwrap();
        plans.get_mut(&preview_exp.plan_id).unwrap().expires_at =
            Instant::now() - Duration::from_secs(1);
    }
    let expired = export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: preview_exp.plan_id,
            target_dir: tc.data_dir.join("exp-expired").to_string_lossy().to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(expired.code, "EXPORT_PLAN_NOT_FOUND");

    // Plan is bound to the previewed item versions; changing content forces a new preview.
    let preview_stale = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: items_scope(&[&note_a.id]),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    notes::note_save(
        &tc.core(),
        NoteSaveRequest {
            item_id: note_a.id.clone(),
            title: Some("范围A笔记已改".to_string()),
            markdown_body: "A 更新".to_string(),
            base_version: note_a.version,
            cause: NoteSaveCause::Manual,
        },
    )
    .unwrap();
    let stale_target = tc.data_dir.join("exp-stale");
    let stale = export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: preview_stale.plan_id,
            target_dir: stale_target.to_string_lossy().to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(stale.code, "EXPORT_PLAN_STALE");
    assert!(!stale_target.exists());
    assert_no_export_temp_dirs(&tc.data_dir);

    // Target conflict leaves the existing directory untouched; plan can be retried to a fresh dir.
    let preview_conflict = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    let conflict_dir = tc.data_dir.join("exp-conflict");
    std::fs::create_dir_all(&conflict_dir).unwrap();
    std::fs::write(conflict_dir.join("keep.txt"), b"keep").unwrap();
    let conflict = export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: preview_conflict.plan_id.clone(),
            target_dir: conflict_dir.to_string_lossy().to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(conflict.code, "EXPORT_TARGET_NOT_EMPTY");
    assert_eq!(std::fs::read(conflict_dir.join("keep.txt")).unwrap(), b"keep");
    assert_eq!(std::fs::read_dir(&conflict_dir).unwrap().count(), 1);
    let retry_target = tc.data_dir.join("exp-conflict-retry");
    let retry = export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: preview_conflict.plan_id,
            target_dir: retry_target.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    assert!(std::path::Path::new(&retry.manifest_path).exists());
    assert_no_export_temp_dirs(&tc.data_dir);
    // Transfer must not delete source items.
    assert!(notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: note_b.id.clone(),
        },
    )
    .is_ok());
    let _ = credentials::inbox_list;
}

#[test]
fn export_request_rejects_unknown_fields_and_scope_requires_kind() {
    let extra = serde_json::json!({
        "scope": { "kind": "allOrdinary" },
        "includePrivateItemIds": [],
        "unexpected": true
    });
    assert!(serde_json::from_value::<ExportPreviewRequest>(extra).is_err());
    let missing_kind = serde_json::json!({
        "scope": { "folderId": "00000000-0000-4000-8000-000000000000" },
        "includePrivateItemIds": []
    });
    assert!(serde_json::from_value::<ExportPreviewRequest>(missing_kind).is_err());
}

fn wait_until_plan_running(
    core: &Arc<AppCore>,
    plan_id: &str,
    rx: &mpsc::Receiver<ApiResult<ExportRunResponse>>,
) {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Ok(early) = rx.try_recv() {
            match early {
                Ok(result) => panic!(
                    "first export finished before concurrency sync (written_files={})",
                    result.written_files
                ),
                Err(err) => panic!(
                    "first export failed before concurrency sync: {}",
                    err.code
                ),
            }
        }
        let running = core
            .export_plans
            .lock()
            .unwrap()
            .get(plan_id)
            .map(|plan| plan.running)
            .unwrap_or(false);
        if running {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for export plan to enter running state"
        );
        std::thread::yield_now();
    }
}

fn spawn_export_request(
    core: Arc<AppCore>,
    plan_id: String,
    target_dir: String,
) -> mpsc::Receiver<ApiResult<ExportRunResponse>> {
    let (tx, rx) = mpsc::channel();
    let handle = std::thread::spawn(move || {
        let result = export::export_run(
            &core,
            ExportRunRequest {
                plan_id,
                target_dir,
            },
        );
        let _ = tx.send(result);
    });
    // Results are delivered through the bounded channel; never block the test
    // on an unbounded JoinHandle for a slow or stuck request.
    drop(handle);
    rx
}

fn run_competing_export_with_timeout(
    core: &Arc<AppCore>,
    plan_id: &str,
    target_dir: &Path,
    timeout: Duration,
) -> Result<ApiResult<ExportRunResponse>, mpsc::RecvTimeoutError> {
    let rx = spawn_export_request(
        core.clone(),
        plan_id.to_string(),
        target_dir.to_string_lossy().to_string(),
    );
    rx.recv_timeout(timeout)
}

fn receive_export_result(
    rx: &mpsc::Receiver<ApiResult<ExportRunResponse>>,
    timeout: Duration,
    label: &str,
) -> ApiResult<ExportRunResponse> {
    rx.recv_timeout(timeout)
        .unwrap_or_else(|err| panic!("{label} did not deliver a result within {timeout:?}: {err:?}"))
}

fn collect_dir_text(dir: &Path) -> String {
    let mut out = String::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(path) = stack.pop() {
        for entry in std::fs::read_dir(&path).unwrap() {
            let entry = entry.unwrap();
            let entry_path = entry.path();
            if entry_path.is_dir() {
                stack.push(entry_path);
            } else {
                let bytes = std::fs::read(&entry_path).unwrap();
                out.push_str(&String::from_utf8_lossy(&bytes));
                out.push('\n');
            }
        }
    }
    out
}

fn assert_dir_has_no_markers(dir: &Path, markers: &[&str]) {
    let text = collect_dir_text(dir);
    for marker in markers {
        assert!(
            !text.contains(marker),
            "unexpected marker {marker:?} leaked into export directory {}",
            dir.display()
        );
    }
}

fn verify_export_bundle(
    target: &Path,
    plan_id: &str,
    expected_note_ids: &[&str],
    expected_software_names: &[&str],
    expected_attachments: usize,
) -> serde_json::Value {
    let manifest_bytes = std::fs::read(target.join("manifest.json")).unwrap();
    let manifest: serde_json::Value = serde_json::from_slice(&manifest_bytes).unwrap();
    assert_eq!(manifest["planId"].as_str(), Some(plan_id));
    assert_eq!(
        manifest["counts"]["items"].as_i64(),
        Some((expected_note_ids.len() + expected_software_names.len()) as i64)
    );
    assert_eq!(
        manifest["counts"]["notes"].as_i64(),
        Some(expected_note_ids.len() as i64)
    );
    assert_eq!(
        manifest["counts"]["software"].as_i64(),
        Some(expected_software_names.len() as i64)
    );
    assert_eq!(
        manifest["counts"]["attachments"].as_i64(),
        Some(expected_attachments as i64)
    );

    let files = manifest["files"].as_array().expect("manifest.files");
    assert!(!files.is_empty(), "manifest files list must not be empty");
    let mut seen_files = HashSet::new();
    for file in files {
        let rel = file["path"].as_str().expect("manifest file path");
        assert!(
            !rel.is_empty()
                && !rel.contains("..")
                && !rel.starts_with('/')
                && !rel.contains('\\'),
            "unsafe manifest path: {rel}"
        );
        assert!(
            seen_files.insert(rel.to_string()),
            "duplicate manifest path: {rel}"
        );
        let path = target.join(rel);
        let bytes =
            std::fs::read(&path).unwrap_or_else(|_| panic!("manifest file missing: {rel}"));
        assert_eq!(
            bytes.len() as i64,
            file["sizeBytes"].as_i64().unwrap(),
            "size mismatch for {rel}"
        );
        assert_eq!(
            personal_workspace_lib::security::sha256_hex(&bytes),
            file["sha256"].as_str().unwrap(),
            "sha256 mismatch for {rel}"
        );
    }

    let notes = manifest["notes"].as_array().expect("manifest.notes");
    assert_eq!(notes.len(), expected_note_ids.len());
    let mut expected_note_ids_sorted = expected_note_ids.to_vec();
    expected_note_ids_sorted.sort_unstable();
    let mut manifest_note_ids: Vec<&str> = notes
        .iter()
        .filter_map(|note| note["itemId"].as_str())
        .collect();
    manifest_note_ids.sort_unstable();
    assert_eq!(manifest_note_ids, expected_note_ids_sorted);

    let mut actual_attachments = 0usize;
    for note in notes {
        let id = note["itemId"].as_str().unwrap();
        assert!(
            target.join(format!("notes/{id}.md")).is_file(),
            "missing markdown for {id}"
        );
        for attachment in note["attachments"].as_array().unwrap() {
            actual_attachments += 1;
            let rel = attachment["path"].as_str().unwrap();
            assert!(
                target.join(rel).is_file(),
                "missing attachment output {rel}"
            );
            assert!(
                seen_files.contains(rel),
                "attachment {rel} missing from manifest files"
            );
        }
    }
    assert_eq!(actual_attachments, expected_attachments);

    let software_values: Vec<serde_json::Value> =
        serde_json::from_slice(&std::fs::read(target.join("software/software.json")).unwrap())
            .unwrap();
    let mut actual_software: Vec<String> = software_values
        .iter()
        .map(|value| value["name"].as_str().unwrap().to_string())
        .collect();
    actual_software.sort();
    let mut expected_software: Vec<String> = expected_software_names
        .iter()
        .map(|name| name.to_string())
        .collect();
    expected_software.sort();
    assert_eq!(actual_software, expected_software);
    assert_eq!(
        manifest["software"].as_array().unwrap().len(),
        expected_software_names.len()
    );

    let mut note_files = HashSet::new();
    for entry in std::fs::read_dir(target.join("notes")).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        if path.is_file() && path.extension().and_then(|ext| ext.to_str()) == Some("md") {
            note_files.insert(path.file_stem().unwrap().to_string_lossy().to_string());
        }
    }
    let expected_note_files: HashSet<String> =
        expected_note_ids.iter().map(|id| id.to_string()).collect();
    assert_eq!(note_files, expected_note_files);

    if let Some(parent) = target.parent() {
        assert_no_export_temp_dirs(parent);
    }
    assert_no_export_temp_dirs(target);
    manifest
}

#[test]
fn export_same_plan_concurrent_run_is_single_flight_and_output_complete() {
    let tc = TestCore::new();
    tc.setup_vault();
    let note = create_note(&tc, None, "并发导出笔记", "并发导出正文");
    let _attachment = attach(&tc, &note.id, b"SYNCHRONIZED-EXPORT-ATTACHMENT");
    let sw = create_software(&tc, None, "并发导出软件");
    let preview = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    assert_eq!(preview.items.len(), 2);
    assert_eq!(preview.total_attachments, 1);

    let target_first = tc.data_dir.join("export-concurrent-success");
    let target_second = tc.data_dir.join("export-concurrent-stale-target");
    let core = tc.core();

    // Hold the DB mutex so the first run reaches `running=true` and then blocks
    // inside run_plan_impl before any file output; no sleep is used.
    let mut db_guard = Some(core.db.lock().unwrap());
    let rx = spawn_export_request(
        core.clone(),
        preview.plan_id.clone(),
        target_first.to_string_lossy().to_string(),
    );
    wait_until_plan_running(&core, &preview.plan_id, &rx);

    // While the first run is in flight, the same planId must be rejected and
    // must not create a second target or any temp directory. The second
    // request runs in its own thread with an independent 2s timeout; on
    // timeout we release the DB lock before failing and never join it.
    let second_result = match run_competing_export_with_timeout(
        &core,
        &preview.plan_id,
        &target_second,
        Duration::from_secs(2),
    ) {
        Ok(result) => result,
        Err(err) => {
            drop(db_guard.take());
            panic!("second competing export_run did not complete within 2s: {err:?}");
        }
    };
    let concurrent = match second_result {
        Ok(response) => panic!(
            "same planId concurrently succeeded with written_files={}",
            response.written_files
        ),
        Err(err) => err,
    };
    assert_eq!(concurrent.code, "EXPORT_PLAN_STALE");
    assert!(!target_second.exists());
    assert_no_export_temp_dirs(&tc.data_dir);

    drop(db_guard.take());
    let first_result = receive_export_result(&rx, Duration::from_secs(10), "first export");
    let response = first_result.expect("first export should succeed after lock release");
    assert_eq!(response.written_attachments, 1);
    verify_export_bundle(
        &target_first,
        &preview.plan_id,
        &[&note.id],
        &[&sw.name],
        1,
    );

    // A consumed successful plan cannot be executed again.
    let after_success = export::export_run(
        &core,
        ExportRunRequest {
            plan_id: preview.plan_id.clone(),
            target_dir: target_second.to_string_lossy().to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(after_success.code, "EXPORT_PLAN_NOT_FOUND");
    assert!(!target_second.exists());
    assert_no_export_temp_dirs(&tc.data_dir);
}

#[test]
fn export_same_plan_concurrent_failure_cleans_temp_and_keeps_plan_retryable() {
    let tc = TestCore::new();
    tc.setup_vault();
    let note = create_note(&tc, None, "并发失败清理笔记", "并发失败清理正文");
    let _attachment = attach(&tc, &note.id, b"FAILURE-CLEANUP-ATTACHMENT");
    let sw = create_software(&tc, None, "并发失败清理软件");
    let preview = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();

    let conflict_dir = tc.data_dir.join("export-concurrent-conflict");
    std::fs::create_dir_all(&conflict_dir).unwrap();
    std::fs::write(conflict_dir.join("keep.txt"), b"keep-me").unwrap();
    let stale_target = tc.data_dir.join("export-concurrent-stale-target");
    let retry_target = tc.data_dir.join("export-concurrent-retry");
    let core = tc.core();
    let mut db_guard = Some(core.db.lock().unwrap());
    let rx = spawn_export_request(
        core.clone(),
        preview.plan_id.clone(),
        conflict_dir.to_string_lossy().to_string(),
    );
    wait_until_plan_running(&core, &preview.plan_id, &rx);

    let second_result = match run_competing_export_with_timeout(
        &core,
        &preview.plan_id,
        &stale_target,
        Duration::from_secs(2),
    ) {
        Ok(result) => result,
        Err(err) => {
            drop(db_guard.take());
            panic!("second competing export_run did not complete within 2s: {err:?}");
        }
    };
    let concurrent = match second_result {
        Ok(response) => panic!(
            "same planId concurrently succeeded with written_files={}",
            response.written_files
        ),
        Err(err) => err,
    };
    assert_eq!(concurrent.code, "EXPORT_PLAN_STALE");
    assert!(!stale_target.exists());

    drop(db_guard.take());
    let first_result = receive_export_result(&rx, Duration::from_secs(10), "failed first export");
    let failure = match first_result {
        Ok(response) => panic!(
            "conflicting target must fail, got written_files={}",
            response.written_files
        ),
        Err(err) => err,
    };
    assert_eq!(failure.code, "EXPORT_TARGET_NOT_EMPTY");

    // Failure must leave the conflicting target unchanged and no temp artifacts.
    assert_eq!(
        std::fs::read(conflict_dir.join("keep.txt")).unwrap(),
        b"keep-me"
    );
    assert_eq!(std::fs::read_dir(&conflict_dir).unwrap().count(), 1);
    assert_no_export_temp_dirs(&tc.data_dir);
    let running_after_failure = core
        .export_plans
        .lock()
        .unwrap()
        .get(&preview.plan_id)
        .map(|plan| plan.running);
    assert_eq!(running_after_failure, Some(false));

    // The failed plan remains retryable within its lifetime.
    let retry = export::export_run(
        &core,
        ExportRunRequest {
            plan_id: preview.plan_id.clone(),
            target_dir: retry_target.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    assert_eq!(retry.written_attachments, 1);
    verify_export_bundle(
        &retry_target,
        &preview.plan_id,
        &[&note.id],
        &[&sw.name],
        1,
    );
    assert!(!stale_target.exists());
    assert_no_export_temp_dirs(&tc.data_dir);
}

#[cfg(windows)]
#[test]
fn export_staging_write_failure_cleans_temp_preserves_target_and_allows_retry() {
    use std::os::windows::fs::OpenOptionsExt;

    let tc = TestCore::new();
    tc.setup_vault();
    let note = create_note(&tc, None, "staging写入失败笔记", "staging写入失败正文");
    let att = attach(&tc, &note.id, b"STAGING-WRITE-FAILURE-ATTACHMENT");
    let sw = create_software(&tc, None, "staging写入失败软件");
    let preview = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    assert_eq!(preview.items.len(), 2);
    assert_eq!(preview.total_attachments, 1);

    let blob = tc
        .core()
        .paths
        .attachments_dir
        .join(&att.sha256[..2])
        .join(&att.sha256);
    assert!(blob.is_file(), "attachment blob must exist before export");
    let target_dir = tc.data_dir.join("export-staging-write-failure-target");
    std::fs::create_dir_all(&target_dir).unwrap();
    assert_eq!(std::fs::read_dir(&target_dir).unwrap().count(), 0);

    // Hold the synthetic attachment blob with an exclusive Windows handle.
    // Preview and plan-live verification use DB metadata only; export_run
    // creates the staging temp dir, writes the note markdown, then attempts
    // std::fs::copy(blob -> staging attachment). That copy must fail with a
    // real I/O error after staging has been entered (not a pre-validation
    // EXPORT_TARGET_NOT_EMPTY / EXPORT_PLAN_STALE / ATTACHMENT_INTEGRITY_FAILED).
    let exclusive_blob = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&blob)
        .expect("exclusive lock on synthetic attachment blob");
    let core = tc.core();
    let failure = export::export_run(
        &core,
        ExportRunRequest {
            plan_id: preview.plan_id.clone(),
            target_dir: target_dir.to_string_lossy().to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(
        failure.code, "IO_ERROR",
        "expected staging write I/O error, got {}",
        failure.code
    );
    assert!(
        target_dir.is_dir(),
        "pre-existing empty target directory must remain after staging failure"
    );
    assert_eq!(
        std::fs::read_dir(&target_dir).unwrap().count(),
        0,
        "staging failure must not leave partial files in the target"
    );
    assert_no_export_temp_dirs(&tc.data_dir);
    let running_after_failure = core
        .export_plans
        .lock()
        .unwrap()
        .get(&preview.plan_id)
        .map(|plan| plan.running);
    assert_eq!(running_after_failure, Some(false));

    // Remove the intentional failure condition; the same plan must be
    // retryable and produce a complete bundle.
    drop(exclusive_blob);
    let retry = export::export_run(
        &core,
        ExportRunRequest {
            plan_id: preview.plan_id.clone(),
            target_dir: target_dir.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    assert_eq!(retry.written_attachments, 1);
    verify_export_bundle(
        &target_dir,
        &preview.plan_id,
        &[&note.id],
        &[&sw.name],
        1,
    );
    assert_no_export_temp_dirs(&tc.data_dir);

    // Successful retry consumes the plan.
    let fresh_target = tc.data_dir.join("export-staging-write-failure-consumed");
    let after_retry = export::export_run(
        &core,
        ExportRunRequest {
            plan_id: preview.plan_id.clone(),
            target_dir: fresh_target.to_string_lossy().to_string(),
        },
    )
    .unwrap_err();
    assert_eq!(after_retry.code, "EXPORT_PLAN_NOT_FOUND");
    assert!(!fresh_target.exists());
}

#[test]
fn export_authorization_boundary_across_vault_lock_and_private_opt_in() {
    let tc = TestCore::new();
    tc.setup_vault();
    let vault_folder = tc.create_folder("保险库隔离目录", FolderScope::Vault, Sensitivity::Normal);
    let normal_note = create_note(&tc, None, "锁库边界普通笔记", "普通正文标记A");
    let private_folder = tc.create_folder(
        "锁库边界私人文件夹",
        FolderScope::Workspace,
        Sensitivity::Private,
    );
    let private_note = create_note(
        &tc,
        Some(&private_folder.id),
        "锁库边界私人笔记",
        "私人正文标记B",
    );
    let sw = create_software(&tc, None, "锁库边界软件");
    let credential = credentials::credential_create(
        &tc.core(),
        CredentialCreateRequest {
            title: "保险库边界站点".to_string(),
            credential_kind: CredentialKind::Login,
            login_url: Some("https://example.invalid/vault-export".to_string()),
            username: Some("vault-user-marker".to_string()),
            email: None,
            private_notes: None,
            folder_id: Some(vault_folder.id.clone()),
            tag_ids: Vec::new(),
            fields: vec![SecretFieldInputDto {
                field_key: "password".to_string(),
                label: "密码".to_string(),
                field_type: SecretFieldType::Password,
                value: common::TEST_CREDENTIAL_SECRET.to_string(),
            }],
            favorite: None,
        },
    )
    .unwrap();
    software::item_link_add(
        &tc.core(),
        ItemLinkAddRequest {
            from_item_id: sw.id.clone(),
            to_item_id: credential.item_id.clone(),
            relation: LinkRelation::RelatedCredential,
        },
    )
    .unwrap();
    let vault_markers = [
        credential.item_id.as_str(),
        "保险库边界站点",
        "vault-user-marker",
        common::TEST_CREDENTIAL_SECRET,
        vault_folder.id.as_str(),
        "保险库隔离目录",
    ];

    // Unlocked, default export: ordinary note/software only; private and vault
    // data are excluded until explicitly selected.
    let unlocked_default = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    assert_eq!(unlocked_default.items.len(), 2);
    assert!(unlocked_default
        .items
        .iter()
        .any(|item| item.item_id == normal_note.id));
    assert!(unlocked_default.items.iter().any(|item| item.item_id == sw.id));
    assert!(unlocked_default
        .items
        .iter()
        .all(|item| item.item_id != private_note.id
            && item.item_id != credential.item_id));
    assert_eq!(unlocked_default.excluded_private_count, 1);
    let unlocked_default_json = serde_json::to_string(&unlocked_default).unwrap();
    for marker in &vault_markers {
        assert!(
            !unlocked_default_json.contains(marker),
            "vault marker leaked into unlocked preview: {marker:?}"
        );
    }

    // Private note is included only by explicit per-item opt-in while unlocked.
    let unlocked_private = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: vec![private_note.id.clone()],
        },
    )
    .unwrap();
    assert_eq!(unlocked_private.items.len(), 3);
    assert!(unlocked_private
        .items
        .iter()
        .any(|item| item.item_id == private_note.id
            && item.included_reason == "privateSelected"));
    assert_eq!(unlocked_private.excluded_private_count, 0);

    // Credentials/vault folders are never valid export scopes, unlocked or locked.
    for (label, request) in [
        (
            "credential item",
            ExportPreviewRequest {
                scope: items_scope(&[&credential.item_id]),
                include_private_item_ids: Vec::new(),
            },
        ),
        (
            "vault folder",
            ExportPreviewRequest {
                scope: folder_scope(&vault_folder.id),
                include_private_item_ids: Vec::new(),
            },
        ),
    ] {
        let err = export::export_preview(&tc.core(), request).unwrap_err();
        assert_eq!(err.code, "EXPORT_SCOPE_INVALID", "scope {label}");
    }

    // Lock the vault. Ordinary/private note export authority is not gated by
    // vault unlock state; plans created before the lock remain valid.
    vault::vault_lock(&tc.core()).unwrap();

    let target_before_lock_default = tc.data_dir.join("export-before-lock-default");
    export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: unlocked_default.plan_id.clone(),
            target_dir: target_before_lock_default.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    verify_export_bundle(
        &target_before_lock_default,
        &unlocked_default.plan_id,
        &[&normal_note.id],
        &[&sw.name],
        0,
    );
    assert_dir_has_no_markers(&target_before_lock_default, &vault_markers);

    let target_before_lock_private = tc.data_dir.join("export-before-lock-private");
    export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: unlocked_private.plan_id.clone(),
            target_dir: target_before_lock_private.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    verify_export_bundle(
        &target_before_lock_private,
        &unlocked_private.plan_id,
        &[&normal_note.id, &private_note.id],
        &[&sw.name],
        0,
    );
    assert_dir_has_no_markers(&target_before_lock_private, &vault_markers);

    // Locked preview: default still excludes private and credential items.
    let locked_default = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    assert_eq!(locked_default.items.len(), 2);
    assert!(locked_default
        .items
        .iter()
        .all(|item| item.item_id != private_note.id
            && item.item_id != credential.item_id));
    assert_eq!(locked_default.excluded_private_count, 1);
    let locked_default_json = serde_json::to_string(&locked_default).unwrap();
    for marker in &vault_markers {
        assert!(
            !locked_default_json.contains(marker),
            "vault marker leaked into locked preview: {marker:?}"
        );
    }

    // Locked preview + explicit private opt-in: private inclusion is still
    // decided solely by includePrivateItemIds, not by vault unlock state.
    let locked_private = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: vec![private_note.id.clone()],
        },
    )
    .unwrap();
    assert_eq!(locked_private.items.len(), 3);
    assert!(locked_private
        .items
        .iter()
        .any(|item| item.item_id == private_note.id
            && item.included_reason == "privateSelected"));
    assert_eq!(locked_private.excluded_private_count, 0);

    for (label, request) in [
        (
            "locked credential item",
            ExportPreviewRequest {
                scope: items_scope(&[&credential.item_id]),
                include_private_item_ids: Vec::new(),
            },
        ),
        (
            "locked vault folder",
            ExportPreviewRequest {
                scope: folder_scope(&vault_folder.id),
                include_private_item_ids: Vec::new(),
            },
        ),
    ] {
        let err = export::export_preview(&tc.core(), request).unwrap_err();
        assert_eq!(err.code, "EXPORT_SCOPE_INVALID", "scope {label}");
    }

    let target_locked_default = tc.data_dir.join("export-locked-default");
    export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: locked_default.plan_id.clone(),
            target_dir: target_locked_default.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    verify_export_bundle(
        &target_locked_default,
        &locked_default.plan_id,
        &[&normal_note.id],
        &[&sw.name],
        0,
    );
    assert_dir_has_no_markers(&target_locked_default, &vault_markers);

    let target_locked_private = tc.data_dir.join("export-locked-private");
    export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: locked_private.plan_id.clone(),
            target_dir: target_locked_private.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    verify_export_bundle(
        &target_locked_private,
        &locked_private.plan_id,
        &[&normal_note.id, &private_note.id],
        &[&sw.name],
        0,
    );
    assert_dir_has_no_markers(&target_locked_private, &vault_markers);

    // A plan created while locked remains valid after unlock; unlock does not
    // by itself authorize private notes in default export.
    let locked_then_unlock_preview = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    vault::vault_unlock(
        &tc.core(),
        VaultUnlockRequest {
            master_password: common::TEST_MASTER_PASSWORD.to_string(),
        },
    )
    .unwrap();
    let target_locked_then_unlock = tc.data_dir.join("export-locked-then-unlocked");
    export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: locked_then_unlock_preview.plan_id.clone(),
            target_dir: target_locked_then_unlock.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    verify_export_bundle(
        &target_locked_then_unlock,
        &locked_then_unlock_preview.plan_id,
        &[&normal_note.id],
        &[&sw.name],
        0,
    );
    assert_dir_has_no_markers(&target_locked_then_unlock, &vault_markers);

    let after_unlock_default = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: all_scope(),
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    assert!(after_unlock_default
        .items
        .iter()
        .all(|item| item.item_id != private_note.id
            && item.item_id != credential.item_id));
    assert_eq!(after_unlock_default.excluded_private_count, 1);
}
