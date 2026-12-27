use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::platform;
use crate::repo;
use crate::security::sha256_hex;
use crate::state::AppCore;
use base64::Engine as _;
use rusqlite::params;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::Path;

const MAX_ATTACHMENT_BYTES: u64 = 25 * 1024 * 1024;

fn blob_path(core: &AppCore, sha256: &str) -> std::path::PathBuf {
    let prefix = &sha256[..2.min(sha256.len())];
    core.paths.attachments_dir.join(prefix).join(sha256)
}

fn ensure_attachable_item(conn: &rusqlite::Connection, item_id: &str) -> ApiResult<(repo::ItemRow, Sensitivity)> {
    let item = repo::get_active_item(conn, item_id)?;
    if item.item_type == ItemType::Credential {
        return Err(ApiError::from_code("ATTACHMENT_NOT_ALLOWED_FOR_CREDENTIAL"));
    }
    let effective = repo::effective_sensitivity(conn, &item)?;
    if effective == Sensitivity::Secret {
        return Err(ApiError::from_code("ATTACHMENT_SECRET_UNSUPPORTED"));
    }
    Ok((item, effective))
}

pub fn attachment_list(core: &AppCore, req: ItemIdRequest) -> ApiResult<AttachmentListResponse> {
    validate_uuid(&req.item_id, "条目")?;
    core.with_conn(|conn| {
        let item = repo::get_item(conn, &req.item_id)?;
        if item.item_type == ItemType::Credential {
            return Err(ApiError::from_code("ATTACHMENT_NOT_ALLOWED_FOR_CREDENTIAL"));
        }
        let attachments = repo::list_attachments(conn, &req.item_id)?;
        Ok(AttachmentListResponse { attachments })
    })
}

pub fn attachment_add(core: &AppCore, req: AttachmentAddRequest) -> ApiResult<AttachmentDto> {
    validate_uuid(&req.item_id, "条目")?;
    let source_path = Path::new(&req.source_path);
    if !source_path.is_absolute() || path_is_forbidden_for_write(source_path) {
        return Err(ApiError::from_code("ATTACHMENT_SOURCE_INVALID"));
    }
    let metadata = std::fs::metadata(source_path)
        .map_err(|_| ApiError::from_code("ATTACHMENT_SOURCE_INVALID"))?;
    if !metadata.is_file() {
        return Err(ApiError::from_code("ATTACHMENT_SOURCE_INVALID"));
    }
    let size = metadata.len();
    if size > MAX_ATTACHMENT_BYTES {
        return Err(ApiError::from_code("ATTACHMENT_TOO_LARGE"));
    }
    let (item, effective) = core.with_conn(|conn| ensure_attachable_item(conn, &req.item_id))?;
    let _ = item;
    let sensitivity = if effective == Sensitivity::Private {
        Sensitivity::Private
    } else {
        Sensitivity::Normal
    };

    let original_name = sanitize_file_name(
        req.file_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                source_path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("attachment")
            }),
    );
    let content_type = mime_guess::from_path(&original_name)
        .first_or_octet_stream()
        .essence_str()
        .to_string();

    std::fs::create_dir_all(&core.paths.attachments_tmp_dir)?;
    let tmp_path = core.paths.attachments_tmp_dir.join(new_id());
    let mut source = std::fs::File::open(source_path)
        .map_err(|_| ApiError::from_code("ATTACHMENT_SOURCE_INVALID"))?;
    let mut tmp = std::fs::File::create(&tmp_path)?;
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = source
            .read(&mut buffer)
            .map_err(|_| ApiError::from_code("ATTACHMENT_SOURCE_INVALID"))?;
        if read == 0 {
            break;
        }
        total += read as u64;
        if total > MAX_ATTACHMENT_BYTES {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(ApiError::from_code("ATTACHMENT_TOO_LARGE"));
        }
        hasher.update(&buffer[..read]);
        tmp.write_all(&buffer[..read])?;
    }
    tmp.sync_all()?;
    drop(tmp);
    let sha256 = sha256_hex_from_hasher(hasher);
    let target = blob_path(core, &sha256);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if target.exists() {
        let existing_size = std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
        if existing_size == total {
            let _ = std::fs::remove_file(&tmp_path);
        } else {
            let _ = std::fs::remove_file(&target);
            std::fs::rename(&tmp_path, &target)?;
        }
    } else {
        std::fs::rename(&tmp_path, &target)?;
    }

    let attachment_id = new_id();
    let created_at = now_iso();
    let insert_result = core.with_tx(|conn| {
        ensure_attachable_item(conn, &req.item_id)?;
        conn.execute(
            "INSERT INTO attachments(id, item_id, original_name, sha256, size_bytes, content_type, sensitivity, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                attachment_id,
                req.item_id,
                original_name,
                sha256,
                total as i64,
                content_type,
                sensitivity.as_str(),
                created_at
            ],
        )?;
        Ok(())
    });
    if let Err(err) = insert_result {
        let references: i64 = core
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM attachments WHERE sha256 = ?1",
                    params![sha256],
                    |row| row.get(0),
                )
                .map_err(ApiError::from)
            })
            .unwrap_or(0);
        if references == 0 {
            let _ = std::fs::remove_file(&target);
        }
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }
    let item_type = core.with_conn(|conn| Ok(repo::get_item(conn, &req.item_id)?.item_type))?;
    core.emit_item_changed(&req.item_id, item_type);
    Ok(AttachmentDto {
        id: attachment_id,
        item_id: req.item_id,
        original_name,
        sha256,
        size_bytes: total as i64,
        content_type,
        sensitivity,
        created_at,
    })
}

fn sha256_hex_from_hasher(hasher: Sha256) -> String {
    hex::encode(hasher.finalize())
}

pub fn attachment_remove(
    core: &AppCore,
    req: AttachmentRemoveRequest,
) -> ApiResult<AttachmentRemoveResponse> {
    validate_uuid(&req.attachment_id, "附件")?;
    let (sha256, item_id) = core.with_tx(|conn| {
        let attachment = repo::get_attachment(conn, &req.attachment_id)?;
        let item = repo::get_item(conn, &attachment.item_id)?;
        if item.item_type == ItemType::Credential {
            return Err(ApiError::from_code("ATTACHMENT_NOT_ALLOWED_FOR_CREDENTIAL"));
        }
        conn.execute(
            "DELETE FROM attachments WHERE id = ?1",
            params![req.attachment_id],
        )?;
        let remaining: i64 = conn.query_row(
            "SELECT COUNT(*) FROM attachments WHERE sha256 = ?1",
            params![attachment.sha256],
            |row| row.get(0),
        )?;
        Ok((attachment.sha256, (attachment.item_id, remaining)))
    })?;
    let (item_id, remaining) = item_id;
    if remaining == 0 {
        let path = blob_path(core, &sha256);
        let _ = std::fs::remove_file(path);
    }
    let item_type = core.with_conn(|conn| Ok(repo::get_item(conn, &item_id)?.item_type))?;
    core.emit_item_changed(&item_id, item_type);
    Ok(AttachmentRemoveResponse {
        attachment_id: req.attachment_id,
        removed: true,
    })
}

pub fn attachment_read(core: &AppCore, req: AttachmentReadRequest) -> ApiResult<AttachmentReadResponse> {
    validate_uuid(&req.attachment_id, "附件")?;
    let max_bytes = req.max_bytes.unwrap_or(5 * 1024 * 1024);
    if max_bytes == 0 || max_bytes > 10 * 1024 * 1024 {
        return Err(ApiError::validation("预览大小上限必须在 1 B 到 10 MiB 之间"));
    }
    let attachment = core.with_conn(|conn| {
        let attachment = repo::get_attachment(conn, &req.attachment_id)?;
        let item = repo::get_item(conn, &attachment.item_id)?;
        if item.item_type == ItemType::Credential {
            return Err(ApiError::from_code("ATTACHMENT_NOT_ALLOWED_FOR_CREDENTIAL"));
        }
        Ok(attachment)
    })?;
    if (attachment.size_bytes as u64) > max_bytes {
        return Err(ApiError::from_code("ATTACHMENT_PREVIEW_TOO_LARGE"));
    }
    let path = blob_path(core, &attachment.sha256);
    let bytes = std::fs::read(&path).map_err(|_| ApiError::from_code("ATTACHMENT_NOT_FOUND"))?;
    if sha256_hex(&bytes) != attachment.sha256 {
        return Err(ApiError::from_code("ATTACHMENT_INTEGRITY_FAILED"));
    }
    let base64_data = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(AttachmentReadResponse {
        attachment_id: attachment.id,
        content_type: attachment.content_type,
        size_bytes: attachment.size_bytes,
        base64_data,
    })
}

pub fn attachment_open(core: &AppCore, req: AttachmentOpenRequest) -> ApiResult<AttachmentOpenResponse> {
    validate_uuid(&req.attachment_id, "附件")?;
    let attachment = core.with_conn(|conn| {
        let attachment = repo::get_attachment(conn, &req.attachment_id)?;
        let item = repo::get_item(conn, &attachment.item_id)?;
        if item.item_type == ItemType::Credential {
            return Err(ApiError::from_code("ATTACHMENT_NOT_ALLOWED_FOR_CREDENTIAL"));
        }
        Ok(attachment)
    })?;
    let source = blob_path(core, &attachment.sha256);
    if !source.exists() {
        return Err(ApiError::from_code("ATTACHMENT_NOT_FOUND"));
    }
    let open_dir = core.paths.attachments_dir.join(".open");
    std::fs::create_dir_all(&open_dir)?;
    let file_name = format!("{}-{}", new_id(), attachment.original_name);
    let target = open_dir.join(file_name);
    std::fs::copy(&source, &target)?;
    platform::shell_open(&target).map_err(|_| ApiError::from_code("ATTACHMENT_OPEN_FAILED"))?;
    Ok(AttachmentOpenResponse {
        attachment_id: attachment.id,
        opened: true,
    })
}

pub fn cleanup_orphan_attachments(core: &AppCore) {
    let referenced: std::collections::HashSet<String> = match core.with_conn(|conn| {
        let mut stmt = conn.prepare("SELECT DISTINCT sha256 FROM attachments")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut set = std::collections::HashSet::new();
        for row in rows {
            set.insert(row?);
        }
        Ok(set)
    }) {
        Ok(set) => set,
        Err(_) => return,
    };
    let _ = std::fs::create_dir_all(&core.paths.attachments_tmp_dir);
    if let Ok(entries) = std::fs::read_dir(&core.paths.attachments_tmp_dir) {
        for entry in entries.flatten() {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    if let Ok(prefixes) = std::fs::read_dir(&core.paths.attachments_dir) {
        for prefix in prefixes.flatten() {
            let path = prefix.path();
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if name.starts_with('.') || !path.is_dir() {
                continue;
            }
            if let Ok(files) = std::fs::read_dir(&path) {
                for file in files.flatten() {
                    let fname = file.file_name();
                    let fname = fname.to_string_lossy();
                    if !referenced.contains(fname.as_ref()) {
                        let _ = std::fs::remove_file(file.path());
                    }
                }
            }
        }
    }
}
