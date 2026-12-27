use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::repo;
use crate::state::AppCore;
use rusqlite::params;
use std::collections::HashSet;

pub fn trash_list(core: &AppCore, req: TrashListRequest) -> ApiResult<TrashListResponse> {
    let (limit, offset) = validate_limit_offset(req.limit, req.offset)?;
    let unlocked = core.is_unlocked();
    core.with_conn(|conn| {
        let visible_where = if unlocked {
            "deleted_at IS NOT NULL"
        } else {
            "deleted_at IS NOT NULL AND item_type <> 'credential'"
        };
        let total: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM items WHERE {}", visible_where),
            [],
            |row| row.get(0),
        )?;
        let locked_credential_items_present = if unlocked {
            false
        } else {
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM items WHERE deleted_at IS NOT NULL AND item_type = 'credential'",
                [],
                |row| row.get(0),
            )?;
            count > 0
        };
        let mut stmt = conn.prepare(&format!(
            "SELECT id FROM items WHERE {} ORDER BY deleted_at DESC, id DESC LIMIT ?1 OFFSET ?2",
            visible_where
        ))?;
        let ids: Vec<String> = stmt
            .query_map(params![limit, offset], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut items = Vec::new();
        for id in ids {
            let item = repo::get_item(conn, &id)?;
            let effective = repo::effective_sensitivity(conn, &item)?;
            let trash_folder_available = match item.trash_folder_id.as_deref() {
                Some(fid) => repo::get_folder_optional(conn, fid)?.is_some(),
                None => true,
            };
            items.push(TrashItemDto {
                item_id: item.id,
                item_type: item.item_type,
                title: item.title,
                effective_sensitivity: effective,
                deleted_at: item.deleted_at.unwrap_or_default(),
                trash_folder_id: item.trash_folder_id,
                trash_folder_available,
                version: item.version,
            });
        }
        Ok(TrashListResponse {
            items,
            total,
            limit,
            offset,
            locked_credential_items_present,
        })
    })
}

pub fn trash_restore(core: &AppCore, req: TrashRestoreRequest) -> ApiResult<TrashRestoreResponse> {
    if req.item_ids.is_empty() || req.item_ids.len() > 200 {
        return Err(ApiError::validation("请选择 1 到 200 个回收站条目"));
    }
    for id in &req.item_ids {
        validate_uuid(id, "条目")?;
    }
    let choices = req.folder_choices.unwrap_or_default();
    for (key, value) in &choices {
        validate_uuid(key, "条目")?;
        validate_uuid(value, "文件夹")?;
    }
    let unlocked = core.is_unlocked();
    let (restored, restored_types) = core.with_tx(|conn| {
        let mut restored_ids = Vec::new();
        let mut pending = Vec::new();
        let mut failed = Vec::new();
        let mut restored_types: Vec<(String, ItemType)> = Vec::new();
        for item_id in &req.item_ids {
            let item = match repo::get_item_optional(conn, item_id)? {
                Some(i) => i,
                None => {
                    failed.push(TrashRestoreFailureDto {
                        item_id: item_id.clone(),
                        code: "NOT_FOUND".to_string(),
                    });
                    continue;
                }
            };
            if item.deleted_at.is_none() {
                failed.push(TrashRestoreFailureDto {
                    item_id: item_id.clone(),
                    code: "NOT_FOUND".to_string(),
                });
                continue;
            }
            if item.item_type == ItemType::Credential && !unlocked {
                failed.push(TrashRestoreFailureDto {
                    item_id: item_id.clone(),
                    code: "VAULT_LOCKED".to_string(),
                });
                continue;
            }
            let expected_scope = if item.item_type == ItemType::Credential {
                FolderScope::Vault
            } else {
                FolderScope::Workspace
            };
            let target_folder: Option<String> = if let Some(choice) = choices.get(item_id) {
                let folder = match repo::get_folder_optional(conn, choice)? {
                    Some(f) if f.scope == expected_scope => Some(choice.clone()),
                    Some(_) => {
                        failed.push(TrashRestoreFailureDto {
                            item_id: item_id.clone(),
                            code: "FOLDER_SCOPE_MISMATCH".to_string(),
                        });
                        continue;
                    }
                    None => {
                        failed.push(TrashRestoreFailureDto {
                            item_id: item_id.clone(),
                            code: "NOT_FOUND".to_string(),
                        });
                        continue;
                    }
                };
                folder
            } else if let Some(old_folder) = item.trash_folder_id.as_deref() {
                match repo::get_folder_optional(conn, old_folder)? {
                    Some(f) if f.scope == expected_scope => Some(old_folder.to_string()),
                    _ => {
                        pending.push(item_id.clone());
                        continue;
                    }
                }
            } else {
                None
            };
            let now = now_iso();
            conn.execute(
                "UPDATE items SET deleted_at = NULL, trash_folder_id = NULL, folder_id = ?1,
                 updated_at = ?2, version = version + 1 WHERE id = ?3 AND deleted_at IS NOT NULL",
                params![target_folder, now, item_id],
            )?;
            repo::refresh_search_index(conn, item_id)?;
            restored_ids.push(item_id.clone());
            restored_types.push((item_id.clone(), item.item_type));
        }
        Ok((
            TrashRestoreResponse {
                restored_ids,
                pending_folder_choice_ids: pending,
                failed,
            },
            restored_types,
        ))
    })?;
    for (id, item_type) in restored_types {
        core.emit_item_changed(&id, item_type);
    }
    Ok(restored)
}

fn cleanup_unreferenced_blobs(core: &AppCore, shas: &HashSet<String>) {
    for sha in shas {
        let remaining: i64 = core
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM attachments WHERE sha256 = ?1",
                    params![sha],
                    |row| row.get(0),
                )
                .map_err(ApiError::from)
            })
            .unwrap_or(1);
        if remaining == 0 && sha.len() >= 2 {
            let path = core
                .paths
                .attachments_dir
                .join(&sha[..2])
                .join(sha);
            let _ = std::fs::remove_file(path);
        }
    }
}

fn purge_items_internal(core: &AppCore, ids: &[String], require_unlocked_for_credentials: bool) -> ApiResult<Vec<String>> {
    let unlocked = core.is_unlocked();
    let (purged, shas) = core.with_tx(|conn| {
        let mut shas: HashSet<String> = HashSet::new();
        let mut purged = Vec::new();
        for item_id in ids {
            let item = repo::get_item_optional(conn, item_id)?;
            let Some(item) = item else { continue };
            if item.deleted_at.is_none() {
                continue;
            }
            if require_unlocked_for_credentials
                && item.item_type == ItemType::Credential
                && !unlocked
            {
                return Err(ApiError::vault_locked());
            }
            let mut stmt = conn.prepare("SELECT DISTINCT sha256 FROM attachments WHERE item_id = ?1")?;
            let rows = stmt.query_map(params![item_id], |row| row.get::<_, String>(0))?;
            for row in rows {
                shas.insert(row?);
            }
            conn.execute("DELETE FROM links WHERE from_item_id = ?1 OR to_item_id = ?1", params![item_id])?;
            conn.execute("DELETE FROM items WHERE id = ?1", params![item_id])?;
            purged.push(item_id.clone());
        }
        Ok((purged, shas))
    })?;
    cleanup_unreferenced_blobs(core, &shas);
    Ok(purged)
}

pub fn trash_purge(core: &AppCore, req: TrashPurgeRequest) -> ApiResult<TrashPurgeResponse> {
    if !req.confirm {
        return Err(ApiError::validation("永久删除需要明确确认"));
    }
    if req.item_ids.is_empty() || req.item_ids.len() > 500 {
        return Err(ApiError::validation("请选择 1 到 500 个回收站条目"));
    }
    for id in &req.item_ids {
        validate_uuid(id, "条目")?;
    }
    let purged_ids = purge_items_internal(core, &req.item_ids, true)?;
    Ok(TrashPurgeResponse { purged_ids })
}

pub fn trash_empty(core: &AppCore, req: TrashEmptyRequest) -> ApiResult<TrashEmptyResponse> {
    if !req.confirm {
        return Err(ApiError::validation("清空回收站需要明确确认"));
    }
    let ids: Vec<String> = core.with_conn(|conn| {
        let mut stmt = conn.prepare("SELECT id FROM items WHERE deleted_at IS NOT NULL")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })?;
    let purged = purge_items_internal(core, &ids, true)?;
    Ok(TrashEmptyResponse {
        purged_count: purged.len() as i64,
    })
}

pub fn cleanup_expired_trash(core: &AppCore) -> ApiResult<i64> {
    let cutoff = (chrono::Utc::now() - chrono::Duration::days(30))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let ids: Vec<String> = core.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id FROM items WHERE deleted_at IS NOT NULL AND deleted_at < ?1",
        )?;
        let rows = stmt.query_map(params![cutoff], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })?;
    if ids.is_empty() {
        return Ok(0);
    }
    let purged = purge_items_internal(core, &ids, false)?;
    Ok(purged.len() as i64)
}
