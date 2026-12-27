mod common;

use common::TestCore;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::service::{attachments, credentials};

fn write_source(tc: &TestCore, name: &str, bytes: &[u8]) -> String {
    let path = tc.data_dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    path.to_string_lossy().to_string()
}

#[test]
fn attachment_add_dedup_and_remove_keeps_shared_blob() {
    let tc = TestCore::new();
    let note_a = tc.create_note("A", "正文 A");
    let note_b = tc.create_note("B", "正文 B");
    let source = write_source(&tc, "diagram.png", b"SYNTHETIC-ATTACHMENT-CONTENT-1");
    let a1 = attachments::attachment_add(
        &tc.core(),
        AttachmentAddRequest {
            item_id: note_a.id.clone(),
            source_path: source.clone(),
            file_name: None,
        },
    )
    .unwrap();
    let b1 = attachments::attachment_add(
        &tc.core(),
        AttachmentAddRequest {
            item_id: note_b.id.clone(),
            source_path: source.clone(),
            file_name: Some("../unsafe/name.png".to_string()),
        },
    )
    .unwrap();
    assert_eq!(a1.sha256, b1.sha256);
    assert_eq!(b1.original_name, "name.png");
    let blob = tc
        .data_dir
        .join("workspace")
        .join("attachments")
        .join(&a1.sha256[..2])
        .join(&a1.sha256);
    assert!(blob.exists());
    attachments::attachment_remove(
        &tc.core(),
        AttachmentRemoveRequest {
            attachment_id: a1.id.clone(),
        },
    )
    .unwrap();
    assert!(blob.exists(), "shared blob must remain while another attachment references it");
    attachments::attachment_remove(
        &tc.core(),
        AttachmentRemoveRequest {
            attachment_id: b1.id,
        },
    )
    .unwrap();
    assert!(!blob.exists(), "unreferenced blob must be removed");
}

#[test]
fn attachment_read_and_integrity_check() {
    let tc = TestCore::new();
    let note = tc.create_note("附件读取", "正文");
    let content = b"SYNTHETIC-ATTACHMENT-READ-CONTENT";
    let source = write_source(&tc, "sample.txt", content);
    let att = attachments::attachment_add(
        &tc.core(),
        AttachmentAddRequest {
            item_id: note.id.clone(),
            source_path: source,
            file_name: None,
        },
    )
    .unwrap();
    let read = attachments::attachment_read(
        &tc.core(),
        AttachmentReadRequest {
            attachment_id: att.id.clone(),
            max_bytes: None,
        },
    )
    .unwrap();
    assert_eq!(read.content_type, "text/plain");
    use base64::Engine as _;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(read.base64_data.as_bytes())
        .unwrap();
    assert_eq!(decoded, content);
    let blob = tc
        .data_dir
        .join("workspace")
        .join("attachments")
        .join(&att.sha256[..2])
        .join(&att.sha256);
    std::fs::write(&blob, b"tampered").unwrap();
    let err = attachments::attachment_read(
        &tc.core(),
        AttachmentReadRequest {
            attachment_id: att.id,
            max_bytes: None,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "ATTACHMENT_INTEGRITY_FAILED");
}

#[test]
fn attachment_failure_leaves_no_orphan_row_and_secret_is_rejected() {
    let tc = TestCore::new();
    tc.setup_vault();
    let note = tc.create_note("附件限制", "正文");
    let source = write_source(&tc, "secret.txt", b"SYNTHETIC-ATTACHMENT-SECRET");
    let err = attachments::attachment_add(
        &tc.core(),
        AttachmentAddRequest {
            item_id: note.id.clone(),
            source_path: "relative/path.txt".to_string(),
            file_name: None,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "ATTACHMENT_SOURCE_INVALID");
    let credential = tc.create_credential("站点", "password", common::TEST_CREDENTIAL_SECRET);
    let err = attachments::attachment_add(
        &tc.core(),
        AttachmentAddRequest {
            item_id: credential.item_id.clone(),
            source_path: source.clone(),
            file_name: None,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "ATTACHMENT_NOT_ALLOWED_FOR_CREDENTIAL");
    // Force a secret-level note to verify the explicit rejection path.
    tc.core()
        .with_tx(|conn| {
            conn.execute(
                "UPDATE items SET sensitivity = 'secret' WHERE id = ?1",
                rusqlite::params![note.id],
            )?;
            Ok(())
        })
        .unwrap();
    let err = attachments::attachment_add(
        &tc.core(),
        AttachmentAddRequest {
            item_id: note.id.clone(),
            source_path: source,
            file_name: None,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "ATTACHMENT_SECRET_UNSUPPORTED");
    let count: i64 = tc
        .core()
        .with_conn(|conn| {
            let c: i64 = conn.query_row("SELECT COUNT(*) FROM attachments", [], |r| r.get(0))?;
            Ok(c)
        })
        .unwrap();
    assert_eq!(count, 0);
    let _ = credentials::inbox_list;
}
