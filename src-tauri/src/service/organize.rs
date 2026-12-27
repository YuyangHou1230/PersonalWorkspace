use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::repo;
use crate::service::{ensure_folder_usable, folder_depth, is_descendant_folder, sync_attachments_sensitivity, validate_folder_depth};
use crate::state::AppCore;
use rusqlite::{params, OptionalExtension};

fn folder_dto(folder: &repo::FolderRow) -> FolderDto {
    FolderDto {
        id: folder.id.clone(),
        name: folder.name.clone(),
        parent_id: folder.parent_id.clone(),
        scope: folder.scope,
        sensitivity: folder.sensitivity,
        sort_order: folder.sort_order,
        created_at: folder.created_at.clone(),
        updated_at: folder.updated_at.clone(),
    }
}

pub fn folder_list(core: &AppCore, req: FolderListRequest) -> ApiResult<FolderListResponse> {
    let unlocked = core.is_unlocked();
    if req.scope == Some(FolderScope::Vault) && !unlocked {
        return Err(ApiError::vault_locked());
    }
    let folders = core.with_conn(|conn| {
        let mut out = Vec::new();
        match req.scope {
            Some(scope) => {
                if scope == FolderScope::Vault && !unlocked {
                    return Err(ApiError::vault_locked());
                }
                let mut stmt = conn.prepare(
                    "SELECT id, name, parent_id, scope, sensitivity, sort_order, created_at, updated_at
                     FROM folders WHERE scope = ?1 ORDER BY sort_order ASC, name COLLATE NOCASE",
                )?;
                let rows = stmt.query_map(params![scope.as_str()], |row| {
                    let scope_s: String = row.get(3)?;
                    let sens_s: String = row.get(4)?;
                    Ok(repo::FolderRow {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        parent_id: row.get(2)?,
                        scope: FolderScope::parse(&scope_s).unwrap_or(FolderScope::Workspace),
                        sensitivity: Sensitivity::parse(&sens_s).unwrap_or(Sensitivity::Normal),
                        sort_order: row.get(5)?,
                        created_at: row.get(6)?,
                        updated_at: row.get(7)?,
                    })
                })?;
                for row in rows {
                    out.push(folder_dto(&row?));
                }
            }
            None => {
                let sql = if unlocked {
                    "SELECT id, name, parent_id, scope, sensitivity, sort_order, created_at, updated_at
                     FROM folders ORDER BY scope ASC, sort_order ASC, name COLLATE NOCASE"
                } else {
                    "SELECT id, name, parent_id, scope, sensitivity, sort_order, created_at, updated_at
                     FROM folders WHERE scope = 'workspace' ORDER BY sort_order ASC, name COLLATE NOCASE"
                };
                let mut stmt = conn.prepare(sql)?;
                let rows = stmt.query_map([], |row| {
                    let scope_s: String = row.get(3)?;
                    let sens_s: String = row.get(4)?;
                    Ok(repo::FolderRow {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        parent_id: row.get(2)?,
                        scope: FolderScope::parse(&scope_s).unwrap_or(FolderScope::Workspace),
                        sensitivity: Sensitivity::parse(&sens_s).unwrap_or(Sensitivity::Normal),
                        sort_order: row.get(5)?,
                        created_at: row.get(6)?,
                        updated_at: row.get(7)?,
                    })
                })?;
                for row in rows {
                    out.push(folder_dto(&row?));
                }
            }
        }
        Ok(out)
    })?;
    Ok(FolderListResponse { folders })
}

pub fn folder_create(core: &AppCore, req: FolderCreateRequest) -> ApiResult<FolderDto> {
    validate_required_text(&req.name, "文件夹名称", 100)?;
    let name = req.name.trim().to_string();
    if req.scope == FolderScope::Vault {
        if !core.is_unlocked() {
            return Err(ApiError::vault_locked());
        }
        if req.sensitivity != Sensitivity::Normal {
            return Err(ApiError::validation("保险库文件夹只能为普通等级"));
        }
    } else if req.sensitivity == Sensitivity::Secret {
        return Err(ApiError::validation("文件夹只能为普通或私人等级"));
    }
    if req.sensitivity == Sensitivity::Secret {
        return Err(ApiError::validation("文件夹只能为普通或私人等级"));
    }
    if let Some(parent_id) = req.parent_id.as_deref() {
        validate_uuid(parent_id, "父文件夹")?;
    }
    let folder = core.with_tx(|conn| {
        if let Some(parent_id) = req.parent_id.as_deref() {
            let parent = repo::get_folder(conn, parent_id)?;
            if parent.scope != req.scope {
                return Err(ApiError::from_code("FOLDER_SCOPE_MISMATCH"));
            }
        }
        let depth = validate_folder_depth(conn, req.parent_id.as_deref())?;
        if depth + 1 > 16 {
            return Err(ApiError::validation("文件夹层级过深"));
        }
        let duplicate: Option<String> = conn
            .query_row(
                "SELECT id FROM folders WHERE scope = ?1 AND IFNULL(parent_id, '') = ?2
                 AND name = ?3 COLLATE NOCASE",
                params![
                    req.scope.as_str(),
                    req.parent_id.clone().unwrap_or_default(),
                    name
                ],
                |row| row.get(0),
            )
            .optional()?;
        if duplicate.is_some() {
            return Err(ApiError::conflict("同一位置已存在同名文件夹"));
        }
        let id = new_id();
        let now = now_iso();
        let sort_order = conn.query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM folders
             WHERE scope = ?1 AND IFNULL(parent_id, '') = ?2",
            params![req.scope.as_str(), req.parent_id.clone().unwrap_or_default()],
            |row| row.get::<_, i64>(0),
        )?;
        conn.execute(
            "INSERT INTO folders(id, name, parent_id, scope, sensitivity, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![
                id,
                name,
                req.parent_id,
                req.scope.as_str(),
                req.sensitivity.as_str(),
                sort_order,
                now
            ],
        )?;
        repo::get_folder(conn, &id)
    })?;
    Ok(folder_dto(&folder))
}

pub fn folder_update(core: &AppCore, req: FolderUpdateRequest) -> ApiResult<FolderDto> {
    let folder = core.with_tx(|conn| {
        let current = repo::get_folder(conn, &req.id)?;
        if current.scope == FolderScope::Vault && !core.is_unlocked() {
            return Err(ApiError::vault_locked());
        }
        let new_name = match req.name {
            Some(name) => {
                validate_required_text(&name, "文件夹名称", 100)?;
                name.trim().to_string()
            }
            None => current.name.clone(),
        };
        let new_parent: Option<String> = match req.parent_id {
            Some(inner) => inner,
            None => current.parent_id.clone(),
        };
        if let Some(parent_id) = new_parent.as_deref() {
            if parent_id == current.id {
                return Err(ApiError::from_code("FOLDER_CYCLE"));
            }
            let parent = repo::get_folder(conn, parent_id)?;
            if parent.scope != current.scope {
                return Err(ApiError::from_code("FOLDER_SCOPE_MISMATCH"));
            }
            if is_descendant_folder(conn, &current.id, parent_id)? {
                return Err(ApiError::from_code("FOLDER_CYCLE"));
            }
        }
        let depth = validate_folder_depth(conn, new_parent.as_deref())?;
        if depth + 1 > 16 {
            return Err(ApiError::validation("文件夹层级过深"));
        }
        let duplicate: Option<String> = conn
            .query_row(
                "SELECT id FROM folders WHERE scope = ?1 AND IFNULL(parent_id, '') = ?2
                 AND name = ?3 COLLATE NOCASE AND id <> ?4",
                params![
                    current.scope.as_str(),
                    new_parent.clone().unwrap_or_default(),
                    new_name,
                    current.id
                ],
                |row| row.get(0),
            )
            .optional()?;
        if duplicate.is_some() {
            return Err(ApiError::conflict("同一位置已存在同名文件夹"));
        }
        let new_sensitivity = match req.sensitivity {
            Some(s) => {
                if s == Sensitivity::Secret {
                    return Err(ApiError::validation("文件夹只能为普通或私人等级"));
                }
                if current.scope == FolderScope::Vault && s != Sensitivity::Normal {
                    return Err(ApiError::validation("保险库文件夹只能为普通等级"));
                }
                s
            }
            None => current.sensitivity,
        };
        let sort_order = req.sort_order.unwrap_or(current.sort_order);
        conn.execute(
            "UPDATE folders SET name = ?1, parent_id = ?2, sensitivity = ?3, sort_order = ?4,
             updated_at = ?5 WHERE id = ?6",
            params![
                new_name,
                new_parent,
                new_sensitivity.as_str(),
                sort_order,
                now_iso(),
                current.id
            ],
        )?;
        let affected = crate::service::collection_item_ids_in_folder_subtree(conn, &current.id)?;
        for item_id in &affected {
            repo::refresh_search_index(conn, item_id)?;
            if new_sensitivity != current.sensitivity {
                sync_attachments_sensitivity(conn, item_id)?;
            }
        }
        repo::get_folder(conn, &req.id)
    })?;
    Ok(folder_dto(&folder))
}

pub fn folder_delete(core: &AppCore, req: FolderDeleteRequest) -> ApiResult<FolderDeleteResponse> {
    let response = core.with_tx(|conn| {
        let folder = repo::get_folder(conn, &req.id)?;
        if folder.scope == FolderScope::Vault && !core.is_unlocked() {
            return Err(ApiError::vault_locked());
        }
        let affected_items = crate::service::collection_item_ids_in_folder_subtree(conn, &folder.id)?;
        let moved_folders: i64 = conn.query_row(
            "SELECT COUNT(*) FROM folders WHERE parent_id = ?1",
            params![folder.id],
            |row| row.get(0),
        )?;
        let moved_items = affected_items.len() as i64;
        conn.execute(
            "UPDATE folders SET parent_id = ?1, updated_at = ?2 WHERE parent_id = ?3",
            params![folder.parent_id, now_iso(), folder.id],
        )?;
        conn.execute(
            "UPDATE items SET folder_id = NULL WHERE folder_id = ?1",
            params![folder.id],
        )?;
        conn.execute("DELETE FROM folders WHERE id = ?1", params![folder.id])?;
        for item_id in &affected_items {
            repo::refresh_search_index(conn, item_id)?;
            sync_attachments_sensitivity(conn, item_id)?;
        }
        Ok(FolderDeleteResponse {
            deleted_id: folder.id,
            moved_folders,
            moved_items,
        })
    })?;
    Ok(response)
}

pub fn tag_list(core: &AppCore, req: TagListRequest) -> ApiResult<TagListResponse> {
    let unlocked = core.is_unlocked();
    if req.scope == Some(FolderScope::Vault) && !unlocked {
        return Err(ApiError::vault_locked());
    }
    let tags = core.with_conn(|conn| {
        let mut sql = String::from(
            "SELECT t.id, t.name, t.scope, t.created_at,
                    (SELECT COUNT(*) FROM item_tags it JOIN items i ON i.id = it.item_id
                     WHERE it.tag_id = t.id AND i.deleted_at IS NULL) AS item_count
             FROM tags t WHERE 1 = 1",
        );
        let mut params_vec: Vec<rusqlite::types::Value> = Vec::new();
        match req.scope {
            Some(scope) => {
                if scope == FolderScope::Vault && !unlocked {
                    return Err(ApiError::vault_locked());
                }
                sql.push_str(" AND t.scope = ?");
                params_vec.push(rusqlite::types::Value::Text(scope.as_str().to_string()));
            }
            None => {
                if !unlocked {
                    sql.push_str(" AND t.scope = 'workspace'");
                }
            }
        }
        if let Some(prefix) = req.prefix.as_deref() {
            let trimmed = prefix.trim();
            if !trimmed.is_empty() {
                sql.push_str(" AND t.name LIKE ? ESCAPE '\\'");
                params_vec.push(rusqlite::types::Value::Text(format!(
                    "{}%",
                    escape_like(trimmed)
                )));
            }
        }
        sql.push_str(" ORDER BY t.name COLLATE NOCASE");
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(params_vec), |row| {
            let scope_s: String = row.get(2)?;
            Ok(TagDto {
                id: row.get(0)?,
                name: row.get(1)?,
                scope: FolderScope::parse(&scope_s).unwrap_or(FolderScope::Workspace),
                created_at: row.get(3)?,
                item_count: row.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })?;
    Ok(TagListResponse { tags })
}

pub fn tag_create(core: &AppCore, req: TagCreateRequest) -> ApiResult<TagDto> {
    validate_required_text(&req.name, "标签", 50)?;
    if req.scope == FolderScope::Vault && !core.is_unlocked() {
        return Err(ApiError::vault_locked());
    }
    let name = req.name.trim().to_string();
    let tag = core.with_tx(|conn| {
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM tags WHERE scope = ?1 AND name = ?2 COLLATE NOCASE",
                params![req.scope.as_str(), name],
                |row| row.get(0),
            )
            .optional()?;
        if existing.is_some() {
            return Err(ApiError::conflict("已存在同名标签"));
        }
        let id = new_id();
        let now = now_iso();
        conn.execute(
            "INSERT INTO tags(id, name, scope, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![id, name, req.scope.as_str(), now],
        )?;
        Ok(TagDto {
            id,
            name,
            scope: req.scope,
            created_at: now,
            item_count: 0,
        })
    })?;
    Ok(tag)
}

pub fn tag_delete(core: &AppCore, req: TagDeleteRequest) -> ApiResult<TagDeleteResponse> {
    core.with_tx(|conn| {
        let scope: Option<String> = conn
            .query_row(
                "SELECT scope FROM tags WHERE id = ?1",
                params![req.id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(scope) = scope else {
            return Err(ApiError::not_found("未找到对应标签"));
        };
        if scope == FolderScope::Vault.as_str() && !core.is_unlocked() {
            return Err(ApiError::vault_locked());
        }
        let affected: Vec<String> = {
            let mut stmt = conn.prepare("SELECT item_id FROM item_tags WHERE tag_id = ?1")?;
            let rows = stmt.query_map(params![req.id], |row| row.get::<_, String>(0))?;
            let mut v = Vec::new();
            for r in rows {
                v.push(r?);
            }
            v
        };
        conn.execute("DELETE FROM tags WHERE id = ?1", params![req.id])?;
        for item_id in affected {
            repo::refresh_search_index(conn, &item_id)?;
        }
        Ok(TagDeleteResponse {
            deleted_id: req.id,
        })
    })
}
