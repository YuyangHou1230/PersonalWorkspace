pub mod ai;
pub mod attachments;
pub mod audit;
pub mod backup;
pub mod capture;
pub mod credentials;
pub mod export;
pub mod mcp;
pub mod notes;
pub mod organize;
pub mod search;
pub mod software;
pub mod system;
pub mod trash;
pub mod vault;

use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::state::AppCore;
use rusqlite::{params, Connection, OptionalExtension};

pub fn touch_and_return<T>(core: &AppCore, value: T) -> T {
    core.touch_user_activity();
    value
}

pub fn require_unlocked(core: &AppCore) -> ApiResult<()> {
    core.require_unlocked()
}

pub fn ensure_folder_usable(
    conn: &Connection,
    folder_id: Option<&str>,
    expected_scope: FolderScope,
) -> ApiResult<()> {
    crate::repo::validate_folder_for_item(conn, folder_id, expected_scope)
}

pub fn validate_folder_depth(conn: &Connection, parent_id: Option<&str>) -> ApiResult<i64> {
    let mut depth = 0i64;
    let mut current = parent_id.map(|s| s.to_string());
    while let Some(id) = current {
        depth += 1;
        if depth > 16 {
            return Err(ApiError::validation("文件夹层级过深"));
        }
        let parent: Option<Option<String>> = conn
            .query_row(
                "SELECT parent_id FROM folders WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        current = parent.flatten();
    }
    Ok(depth)
}

pub fn folder_depth(conn: &Connection, folder_id: &str) -> ApiResult<i64> {
    let folder = crate::repo::get_folder(conn, folder_id)?;
    Ok(validate_folder_depth(conn, folder.parent_id.as_deref())? + 1)
}

pub fn is_descendant_folder(conn: &Connection, ancestor_id: &str, candidate_id: &str) -> ApiResult<bool> {
    let mut current = Some(candidate_id.to_string());
    let mut steps = 0;
    while let Some(id) = current {
        steps += 1;
        if steps > 32 {
            break;
        }
        if id == ancestor_id {
            return Ok(true);
        }
        current = conn
            .query_row(
                "SELECT parent_id FROM folders WHERE id = ?1",
                params![id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
    }
    Ok(false)
}

pub fn parse_platforms_json(text: &str) -> Vec<String> {
    serde_json::from_str(text).unwrap_or_default()
}

pub fn sync_attachments_sensitivity(conn: &Connection, item_id: &str) -> ApiResult<()> {
    let item = crate::repo::get_item(conn, item_id)?;
    if item.item_type == ItemType::Credential {
        return Ok(());
    }
    let effective = crate::repo::effective_sensitivity(conn, &item)?;
    let value = if effective == Sensitivity::Secret {
        Sensitivity::Private
    } else {
        effective
    };
    conn.execute(
        "UPDATE attachments SET sensitivity = ?1 WHERE item_id = ?2",
        params![value.as_str(), item_id],
    )?;
    Ok(())
}

pub fn item_tags(conn: &Connection, item_id: &str) -> ApiResult<Vec<TagDto>> {
    crate::repo::list_tags_for_item(conn, item_id)
}

pub fn collection_item_ids_in_folder_subtree(
    conn: &Connection,
    folder_id: &str,
) -> ApiResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "WITH RECURSIVE sub(id) AS (
            SELECT id FROM folders WHERE id = ?1
            UNION ALL SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
         )
         SELECT i.id FROM items i WHERE i.folder_id IN (SELECT id FROM sub)",
    )?;
    let rows = stmt.query_map(params![folder_id], |row| row.get::<_, String>(0))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn escape_fts_terms(terms: &[String]) -> Option<String> {
    if terms.is_empty() {
        return None;
    }
    Some(
        terms
            .iter()
            .map(|t| escape_fts_phrase(t))
            .collect::<Vec<_>>()
            .join(" "),
    )
}
