use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::repo;
use crate::service::{escape_fts_terms, sync_attachments_sensitivity};
use crate::state::AppCore;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};

pub struct NoteCreateInput {
    pub title: String,
    pub markdown_body: String,
    pub folder_id: Option<String>,
    pub tag_ids: Vec<String>,
    pub sensitivity: Option<Sensitivity>,
    pub favorite: bool,
    pub pinned: bool,
}

pub fn validate_note_title(title: &str) -> ApiResult<()> {
    validate_required_text(title, "笔记标题", 300)
}

pub fn validate_note_body(body: &str) -> ApiResult<()> {
    validate_body(body, "笔记正文", 2 * 1024 * 1024)
}

pub fn append_note_version(
    conn: &Connection,
    item_id: &str,
    title: &str,
    markdown_body: &str,
    cause: NoteVersionCause,
    source_connection_id: Option<&str>,
) -> ApiResult<i64> {
    let next: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version_no), 0) + 1 FROM note_versions WHERE item_id = ?1",
        params![item_id],
        |row| row.get(0),
    )?;
    conn.execute(
        "INSERT INTO note_versions(id, item_id, version_no, title, markdown_body, cause, source_connection_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            new_id(),
            item_id,
            next,
            title,
            markdown_body,
            cause.as_str(),
            source_connection_id,
            now_iso()
        ],
    )?;
    prune_note_versions(conn, item_id)?;
    Ok(next)
}

fn prune_note_versions(conn: &Connection, item_id: &str) -> ApiResult<()> {
    conn.execute(
        "DELETE FROM note_versions WHERE item_id = ?1 AND id NOT IN (
            SELECT id FROM note_versions WHERE item_id = ?1 ORDER BY version_no DESC LIMIT 50
         )",
        params![item_id],
    )?;
    Ok(())
}

pub fn create_note_tx(
    conn: &Connection,
    input: &NoteCreateInput,
    source: SourceKind,
    source_connection_id: Option<&str>,
) -> ApiResult<String> {
    validate_note_title(&input.title)?;
    validate_note_body(&input.markdown_body)?;
    validate_sensitivity_for_note_or_software(input.sensitivity)?;
    repo::validate_folder_for_item(conn, input.folder_id.as_deref(), FolderScope::Workspace)?;
    let title = input.title.trim().to_string();
    let item_id = new_id();
    repo::insert_item(
        conn,
        &repo::NewItem {
            id: &item_id,
            item_type: ItemType::Note,
            title: &title,
            folder_id: input.folder_id.as_deref(),
            sensitivity: input.sensitivity,
            source_kind: source,
            source_connection_id,
            favorite: input.favorite,
            pinned: input.pinned,
        },
    )?;
    conn.execute(
        "INSERT INTO notes(item_id, markdown_body) VALUES (?1, ?2)",
        params![item_id, input.markdown_body],
    )?;
    repo::set_item_tags(conn, &item_id, &input.tag_ids, FolderScope::Workspace)?;
    append_note_version(
        conn,
        &item_id,
        &title,
        &input.markdown_body,
        NoteVersionCause::Create,
        source_connection_id,
    )?;
    repo::refresh_search_index(conn, &item_id)?;
    Ok(item_id)
}

pub fn note_detail_by_conn(conn: &Connection, item_id: &str) -> ApiResult<NoteDetailDto> {
    let item = repo::get_item(conn, item_id)?;
    if item.item_type != ItemType::Note {
        return Err(ApiError::not_found("未找到对应笔记"));
    }
    let markdown_body: String = conn
        .query_row(
            "SELECT markdown_body FROM notes WHERE item_id = ?1",
            params![item_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| ApiError::not_found("未找到对应笔记"))?;
    let latest_version_no: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version_no), 0) FROM note_versions WHERE item_id = ?1",
        params![item_id],
        |row| row.get(0),
    )?;
    let effective = repo::effective_sensitivity(conn, &item)?;
    let tags = repo::list_tags_for_item(conn, item_id)?;
    let attachments = repo::list_attachments(conn, item_id)?;
    Ok(NoteDetailDto {
        id: item.id,
        title: item.title,
        markdown_body,
        folder_id: item.folder_id,
        explicit_sensitivity: item.sensitivity,
        effective_sensitivity: effective,
        favorite: item.favorite,
        pinned: item.pinned,
        archived: item.archived_at.is_some(),
        source_kind: item.source_kind,
        source_connection_id: item.source_connection_id,
        ai_modified: item.ai_modified,
        created_at: item.created_at,
        updated_at: item.updated_at,
        version: item.version,
        schema_version: item.schema_version,
        latest_version_no,
        tags,
        attachments,
        deleted_at: item.deleted_at,
    })
}

pub fn note_create(core: &AppCore, req: NoteCreateRequest) -> ApiResult<NoteDetailDto> {
    let input = NoteCreateInput {
        title: req.title,
        markdown_body: req.markdown_body,
        folder_id: req.folder_id,
        tag_ids: req.tag_ids,
        sensitivity: req.sensitivity,
        favorite: req.favorite.unwrap_or(false),
        pinned: req.pinned.unwrap_or(false),
    };
    let item_id = core.with_tx(|conn| {
        create_note_tx(conn, &input, SourceKind::User, None)
    })?;
    core.emit_item_changed(&item_id, ItemType::Note);
    core.with_conn(|conn| note_detail_by_conn(conn, &item_id))
}

pub fn note_get(core: &AppCore, req: ItemIdRequest) -> ApiResult<NoteDetailDto> {
    validate_uuid(&req.item_id, "笔记")?;
    core.with_conn(|conn| note_detail_by_conn(conn, &req.item_id))
}

pub fn note_save(core: &AppCore, req: NoteSaveRequest) -> ApiResult<NoteDetailDto> {
    validate_uuid(&req.item_id, "笔记")?;
    if let Some(title) = &req.title {
        validate_note_title(title)?;
    }
    validate_note_body(&req.markdown_body)?;
    let item_id = core.with_tx(|conn| {
        let item = repo::get_active_item(conn, &req.item_id)?;
        if item.item_type != ItemType::Note {
            return Err(ApiError::not_found("未找到对应笔记"));
        }
        if item.version != req.base_version {
            return Err(ApiError::version_conflict());
        }
        let current_body: String = conn.query_row(
            "SELECT markdown_body FROM notes WHERE item_id = ?1",
            params![req.item_id],
            |row| row.get(0),
        )?;
        let new_title = req
            .title
            .as_deref()
            .map(|t| t.trim().to_string())
            .unwrap_or_else(|| item.title.clone());
        if current_body == req.markdown_body && new_title == item.title {
            return Ok(item.id);
        }
        let now = now_iso();
        let updated = conn.execute(
            "UPDATE items SET title = ?1, updated_at = ?2, version = version + 1
             WHERE id = ?3 AND version = ?4 AND deleted_at IS NULL",
            params![new_title, now, req.item_id, req.base_version],
        )?;
        if updated == 0 {
            return Err(ApiError::version_conflict());
        }
        conn.execute(
            "UPDATE notes SET markdown_body = ?1 WHERE item_id = ?2",
            params![req.markdown_body, req.item_id],
        )?;
        append_note_version(
            conn,
            &req.item_id,
            &new_title,
            &req.markdown_body,
            match req.cause {
                NoteSaveCause::Autosave => NoteVersionCause::Autosave,
                NoteSaveCause::Manual => NoteVersionCause::Manual,
            },
            None,
        )?;
        repo::refresh_search_index(conn, &req.item_id)?;
        Ok(item.id)
    })?;
    core.emit_item_changed(&item_id, ItemType::Note);
    core.with_conn(|conn| note_detail_by_conn(conn, &item_id))
}

pub fn note_update_meta(core: &AppCore, req: NoteUpdateMetaRequest) -> ApiResult<NoteDetailDto> {
    validate_uuid(&req.item_id, "笔记")?;
    if let Some(title) = &req.title {
        validate_note_title(title)?;
    }
    if let Some(Some(s)) = req.sensitivity {
        validate_sensitivity_for_note_or_software(Some(s))?;
    }
    let item_id = core.with_tx(|conn| {
        let item = repo::get_active_item(conn, &req.item_id)?;
        if item.item_type != ItemType::Note {
            return Err(ApiError::not_found("未找到对应笔记"));
        }
        if item.version != req.expected_version {
            return Err(ApiError::version_conflict());
        }
        let mut changed = false;
        let now = now_iso();
        if let Some(title) = &req.title {
            let trimmed = title.trim().to_string();
            if trimmed != item.title {
                conn.execute(
                    "UPDATE items SET title = ?1 WHERE id = ?2",
                    params![trimmed, req.item_id],
                )?;
                let body: String = conn.query_row(
                    "SELECT markdown_body FROM notes WHERE item_id = ?1",
                    params![req.item_id],
                    |row| row.get(0),
                )?;
                append_note_version(
                    conn,
                    &req.item_id,
                    &trimmed,
                    &body,
                    NoteVersionCause::Manual,
                    None,
                )?;
                changed = true;
            }
        }
        if let Some(folder) = &req.folder_id {
            match folder {
                Some(id) => repo::validate_folder_for_item(conn, Some(id.as_str()), FolderScope::Workspace)?,
                None => {}
            }
            conn.execute(
                "UPDATE items SET folder_id = ?1 WHERE id = ?2",
                params![folder, req.item_id],
            )?;
            changed = true;
        }
        if let Some(sensitivity) = req.sensitivity {
            conn.execute(
                "UPDATE items SET sensitivity = ?1 WHERE id = ?2",
                params![sensitivity.map(|s| s.as_str()), req.item_id],
            )?;
            changed = true;
        }
        if let Some(tag_ids) = &req.tag_ids {
            repo::set_item_tags(conn, &req.item_id, tag_ids, FolderScope::Workspace)?;
            changed = true;
        }
        if let Some(fav) = req.favorite {
            conn.execute(
                "UPDATE items SET favorite = ?1 WHERE id = ?2",
                params![if fav { 1 } else { 0 }, req.item_id],
            )?;
            changed = true;
        }
        if let Some(pin) = req.pinned {
            conn.execute(
                "UPDATE items SET pinned = ?1 WHERE id = ?2",
                params![if pin { 1 } else { 0 }, req.item_id],
            )?;
            changed = true;
        }
        if let Some(archived) = req.archived {
            conn.execute(
                "UPDATE items SET archived_at = ?1 WHERE id = ?2",
                params![if archived { Some(now.clone()) } else { None }, req.item_id],
            )?;
            changed = true;
        }
        if changed {
            let updated = conn.execute(
                "UPDATE items SET updated_at = ?1, version = version + 1
                 WHERE id = ?2 AND version = ?3 AND deleted_at IS NULL",
                params![now_iso(), req.item_id, req.expected_version],
            )?;
            if updated == 0 {
                return Err(ApiError::version_conflict());
            }
            repo::refresh_search_index(conn, &req.item_id)?;
            sync_attachments_sensitivity(conn, &req.item_id)?;
        }
        Ok(item.id)
    })?;
    core.emit_item_changed(&item_id, ItemType::Note);
    core.with_conn(|conn| note_detail_by_conn(conn, &item_id))
}

pub fn note_delete(core: &AppCore, req: NoteDeleteRequest) -> ApiResult<DeleteItemResponse> {
    validate_uuid(&req.item_id, "笔记")?;
    let deleted_at = core.with_tx(|conn| {
        let item = repo::get_active_item(conn, &req.item_id)?;
        if item.item_type != ItemType::Note {
            return Err(ApiError::not_found("未找到对应笔记"));
        }
        repo::soft_delete_item(conn, &req.item_id, req.expected_version)
    })?;
    core.emit_item_changed(&req.item_id, ItemType::Note);
    Ok(DeleteItemResponse {
        item_id: req.item_id,
        deleted_at,
    })
}

fn note_summary_by_conn(conn: &Connection, item_id: &str) -> ApiResult<NoteSummaryDto> {
    let item = repo::get_item(conn, item_id)?;
    let body: String = conn
        .query_row(
            "SELECT COALESCE(markdown_body, '') FROM notes WHERE item_id = ?1",
            params![item_id],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or_default();
    let excerpt: String = body
        .replace(['\n', '\r'], " ")
        .chars()
        .take(160)
        .collect();
    let effective = repo::effective_sensitivity(conn, &item)?;
    let tags = repo::list_tags_for_item(conn, item_id)?;
    Ok(NoteSummaryDto {
        id: item.id,
        title: item.title,
        excerpt,
        folder_id: item.folder_id,
        explicit_sensitivity: item.sensitivity,
        effective_sensitivity: effective,
        favorite: item.favorite,
        pinned: item.pinned,
        archived: item.archived_at.is_some(),
        source_kind: item.source_kind,
        ai_modified: item.ai_modified,
        created_at: item.created_at,
        updated_at: item.updated_at,
        version: item.version,
        tags,
    })
}

pub fn note_list(core: &AppCore, req: NoteListRequest) -> ApiResult<NoteListResponse> {
    let (limit, offset) = validate_limit_offset(req.limit, req.offset)?;
    if let Some(folder_id) = req.folder_id.as_deref() {
        validate_uuid(folder_id, "文件夹")?;
    }
    if let Some(tag_id) = req.tag_id.as_deref() {
        validate_uuid(tag_id, "标签")?;
    }
    core.with_conn(|conn| {
        let mut where_sql = String::from("i.item_type = 'note' AND i.deleted_at IS NULL");
        let mut values: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(folder_id) = req.folder_id.as_deref() {
            where_sql.push_str(" AND i.folder_id = ?");
            values.push(rusqlite::types::Value::Text(folder_id.to_string()));
        }
        if let Some(tag_id) = req.tag_id.as_deref() {
            where_sql.push_str(
                " AND EXISTS (SELECT 1 FROM item_tags it WHERE it.item_id = i.id AND it.tag_id = ?)",
            );
            values.push(rusqlite::types::Value::Text(tag_id.to_string()));
        }
        if let Some(fav) = req.favorite {
            where_sql.push_str(" AND i.favorite = ?");
            values.push(rusqlite::types::Value::Integer(if fav { 1 } else { 0 }));
        }
        match req.archived {
            Some(true) => where_sql.push_str(" AND i.archived_at IS NOT NULL"),
            Some(false) => where_sql.push_str(" AND i.archived_at IS NULL"),
            None => {
                if req.include_archived != Some(true) {
                    where_sql.push_str(" AND i.archived_at IS NULL");
                }
            }
        }
        if let Some(sens) = req.sensitivity {
            where_sql.push_str(
                " AND COALESCE(i.sensitivity, (SELECT f.sensitivity FROM folders f WHERE f.id = i.folder_id), 'normal') = ?",
            );
            values.push(rusqlite::types::Value::Text(sens.as_str().to_string()));
        }
        let total: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM items i WHERE {}", where_sql),
            params_from_iter(values.clone()),
            |row| row.get(0),
        )?;
        let sql = format!(
            "SELECT i.id FROM items i WHERE {} ORDER BY i.pinned DESC, i.updated_at DESC, i.id DESC LIMIT ? OFFSET ?",
            where_sql
        );
        let mut paged = values;
        paged.push(rusqlite::types::Value::Integer(limit));
        paged.push(rusqlite::types::Value::Integer(offset));
        let mut stmt = conn.prepare(&sql)?;
        let ids: Vec<String> = stmt
            .query_map(params_from_iter(paged), |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut items = Vec::new();
        for id in ids {
            items.push(note_summary_by_conn(conn, &id)?);
        }
        Ok(NoteListResponse {
            items,
            total,
            limit,
            offset,
        })
    })
}

pub fn note_version_list(
    core: &AppCore,
    req: NoteVersionListRequest,
) -> ApiResult<NoteVersionListResponse> {
    validate_uuid(&req.item_id, "笔记")?;
    let (limit, offset) = validate_limit_offset(req.limit, req.offset)?;
    core.with_conn(|conn| {
        let item = repo::get_item(conn, &req.item_id)?;
        if item.item_type != ItemType::Note {
            return Err(ApiError::not_found("未找到对应笔记"));
        }
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM note_versions WHERE item_id = ?1",
            params![req.item_id],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(
            "SELECT id, version_no, title, cause, created_at, markdown_body
             FROM note_versions WHERE item_id = ?1 ORDER BY version_no DESC LIMIT ?2 OFFSET ?3",
        )?;
        let rows = stmt.query_map(params![req.item_id, limit, offset], |row| {
            let cause: String = row.get(3)?;
            let body: String = row.get(5)?;
            Ok(NoteVersionSummaryDto {
                id: row.get(0)?,
                version_no: row.get(1)?,
                title: row.get(2)?,
                cause: NoteVersionCause::parse(&cause).unwrap_or(NoteVersionCause::Manual),
                created_at: row.get(4)?,
                char_count: char_count(&body) as i64,
            })
        })?;
        let mut versions = Vec::new();
        for row in rows {
            versions.push(row?);
        }
        Ok(NoteVersionListResponse {
            versions,
            total,
            limit,
            offset,
        })
    })
}

pub fn note_version_get(core: &AppCore, req: NoteVersionGetRequest) -> ApiResult<NoteVersionDetailDto> {
    validate_uuid(&req.item_id, "笔记")?;
    core.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT id, item_id, version_no, title, markdown_body, cause, created_at
                 FROM note_versions WHERE item_id = ?1 AND version_no = ?2",
                params![req.item_id, req.version_no],
                |row| {
                    let cause: String = row.get(5)?;
                    Ok(NoteVersionDetailDto {
                        id: row.get(0)?,
                        item_id: row.get(1)?,
                        version_no: row.get(2)?,
                        title: row.get(3)?,
                        markdown_body: row.get(4)?,
                        cause: NoteVersionCause::parse(&cause).unwrap_or(NoteVersionCause::Manual),
                        created_at: row.get(6)?,
                    })
                },
            )
            .optional()?;
        row.ok_or_else(|| ApiError::not_found("未找到对应版本"))
    })
}

pub fn note_version_restore(
    core: &AppCore,
    req: NoteVersionRestoreRequest,
) -> ApiResult<NoteDetailDto> {
    validate_uuid(&req.item_id, "笔记")?;
    let item_id = core.with_tx(|conn| {
        let item = repo::get_active_item(conn, &req.item_id)?;
        if item.item_type != ItemType::Note {
            return Err(ApiError::not_found("未找到对应笔记"));
        }
        if item.version != req.base_version {
            return Err(ApiError::version_conflict());
        }
        let target: Option<(String, String)> = conn
            .query_row(
                "SELECT title, markdown_body FROM note_versions WHERE item_id = ?1 AND version_no = ?2",
                params![req.item_id, req.version_no],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((target_title, target_body)) = target else {
            return Err(ApiError::not_found("未找到对应版本"));
        };
        let current_body: String = conn.query_row(
            "SELECT markdown_body FROM notes WHERE item_id = ?1",
            params![req.item_id],
            |row| row.get(0),
        )?;
        let current_title = item.title.clone();
        // Save the current content first.
        append_note_version(
            conn,
            &req.item_id,
            &current_title,
            &current_body,
            NoteVersionCause::Restore,
            None,
        )?;
        let updated = conn.execute(
            "UPDATE items SET title = ?1, updated_at = ?2, version = version + 1
             WHERE id = ?3 AND version = ?4 AND deleted_at IS NULL",
            params![target_title, now_iso(), req.item_id, req.base_version],
        )?;
        if updated == 0 {
            return Err(ApiError::version_conflict());
        }
        conn.execute(
            "UPDATE notes SET markdown_body = ?1 WHERE item_id = ?2",
            params![target_body, req.item_id],
        )?;
        append_note_version(
            conn,
            &req.item_id,
            &target_title,
            &target_body,
            NoteVersionCause::Restore,
            None,
        )?;
        repo::refresh_search_index(conn, &req.item_id)?;
        Ok(item.id)
    })?;
    core.emit_item_changed(&item_id, ItemType::Note);
    core.with_conn(|conn| note_detail_by_conn(conn, &item_id))
}

pub fn append_note_tx(
    conn: &Connection,
    item_id: &str,
    append_text: &str,
    expected_version: i64,
    source_connection_id: &str,
) -> ApiResult<i64> {
    validate_body(append_text, "追加内容", 1024 * 1024)?;
    if append_text.trim().is_empty() {
        return Err(ApiError::validation("追加内容不能为空"));
    }
    let item = repo::get_active_item(conn, item_id)?;
    if item.item_type != ItemType::Note {
        return Err(ApiError::not_found("未找到对应笔记"));
    }
    if item.version != expected_version {
        return Err(ApiError::version_conflict());
    }
    let body: String = conn.query_row(
        "SELECT markdown_body FROM notes WHERE item_id = ?1",
        params![item_id],
        |row| row.get(0),
    )?;
    let new_body = if body.trim().is_empty() {
        append_text.to_string()
    } else {
        format!("{}\n\n{}", body, append_text)
    };
    let now = now_iso();
    let updated = conn.execute(
        "UPDATE items SET updated_at = ?1, version = version + 1
         WHERE id = ?2 AND version = ?3 AND deleted_at IS NULL",
        params![now, item_id, expected_version],
    )?;
    if updated == 0 {
        return Err(ApiError::version_conflict());
    }
    conn.execute(
        "UPDATE notes SET markdown_body = ?1 WHERE item_id = ?2",
        params![new_body, item_id],
    )?;
    append_note_version(
        conn,
        item_id,
        &item.title,
        &new_body,
        NoteVersionCause::McpAppend,
        Some(source_connection_id),
    )?;
    repo::refresh_search_index(conn, item_id)?;
    Ok(expected_version + 1)
}

pub fn get_note_body(conn: &Connection, item_id: &str) -> ApiResult<String> {
    conn.query_row(
        "SELECT markdown_body FROM notes WHERE item_id = ?1",
        params![item_id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("未找到对应笔记"))
}

pub fn _unused_fts_hint(terms: &[String]) -> Option<String> {
    escape_fts_terms(terms)
}
