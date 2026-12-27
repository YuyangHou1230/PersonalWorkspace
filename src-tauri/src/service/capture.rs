use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::repo;
use crate::state::AppCore;
use rusqlite::{params, OptionalExtension};

fn validate_capture_content(conn: &rusqlite::Connection, content: &CaptureDraftContent) -> ApiResult<()> {
    if content.kind != "note" && content.kind != "software" {
        return Err(ApiError::validation("捕获草稿仅支持笔记或软件"));
    }
    if char_count(&content.title) > 300 {
        return Err(ApiError::validation("标题超过长度限制"));
    }
    if let Some(body) = &content.body {
        validate_body(body, "捕获正文", 32 * 1024)?;
    }
    if let Some(website) = content.website.as_deref() {
        if !website.trim().is_empty() {
            validate_url(website.trim(), "官网")?;
        }
    }
    if let Some(folder_id) = content.folder_id.as_deref() {
        validate_uuid(folder_id, "文件夹")?;
        let folder = repo::get_folder_optional(conn, folder_id)?;
        match folder {
            Some(f) if f.scope == FolderScope::Workspace => {}
            Some(_) => return Err(ApiError::from_code("FOLDER_SCOPE_MISMATCH")),
            None => return Err(ApiError::not_found("未找到对应文件夹")),
        }
    }
    if let Some(tag_ids) = &content.tag_ids {
        repo::validate_tag_ids(conn, tag_ids, FolderScope::Workspace)?;
    }
    let serialized = serde_json::to_string(content)?;
    if serialized.len() > 64 * 1024 {
        return Err(ApiError::validation("捕获草稿超过 64 KiB 限制"));
    }
    Ok(())
}

pub fn capture_draft_save(
    core: &AppCore,
    content: CaptureDraftContent,
) -> ApiResult<CaptureDraftSaveResponse> {
    let saved_at = now_iso();
    core.with_tx(|conn| {
        validate_capture_content(conn, &content)?;
        let text = serde_json::to_string(&content)?;
        conn.execute(
            "INSERT INTO capture_drafts(id, content_json, updated_at) VALUES (1, ?1, ?2)
             ON CONFLICT(id) DO UPDATE SET content_json = excluded.content_json, updated_at = excluded.updated_at",
            params![text, saved_at],
        )?;
        Ok(())
    })?;
    Ok(CaptureDraftSaveResponse { saved_at })
}

pub fn capture_draft_get(core: &AppCore) -> ApiResult<CaptureDraftGetResponse> {
    core.with_conn(|conn| {
        let row: Option<(String, String)> = conn
            .query_row(
                "SELECT content_json, updated_at FROM capture_drafts WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let draft = match row {
            Some((json, saved_at)) => {
                let content: CaptureDraftContent = serde_json::from_str(&json)
                    .map_err(|_| ApiError::internal())?;
                Some(CaptureDraftDto { content, saved_at })
            }
            None => None,
        };
        Ok(CaptureDraftGetResponse { draft })
    })
}

pub fn capture_draft_clear(core: &AppCore) -> ApiResult<CaptureDraftClearResponse> {
    core.with_tx(|conn| {
        conn.execute("DELETE FROM capture_drafts WHERE id = 1", [])?;
        Ok(())
    })?;
    Ok(CaptureDraftClearResponse { cleared: true })
}
