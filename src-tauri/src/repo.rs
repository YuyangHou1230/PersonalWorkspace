use crate::db::count_table;
use crate::domain::*;
use crate::dto::{AttachmentDto, BackupRecordDto, CredentialChangeEntryDto, TagDto, VaultStatusResponse};
use crate::error::{ApiError, ApiResult};
use crate::security::{sha256_hex, VaultEnvelopeRow};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::Value;

fn sql_enum<T>(value: String, parse: fn(&str) -> Option<T>) -> rusqlite::Result<T> {
    parse(&value).ok_or_else(|| {
        rusqlite::Error::InvalidColumnType(0, "enum".to_string(), rusqlite::types::Type::Text)
    })
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

pub fn get_setting_raw(conn: &Connection, key: &str) -> ApiResult<Option<Value>> {
    let text: Option<String> = conn
        .query_row(
            "SELECT value_json FROM settings WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()?;
    Ok(text.and_then(|t| serde_json::from_str(&t).ok()))
}

pub fn set_setting_raw(conn: &Connection, key: &str, value: &Value) -> ApiResult<()> {
    let text = serde_json::to_string(value)?;
    conn.execute(
        "INSERT INTO settings(key, value_json, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
        params![key, text, now_iso()],
    )?;
    Ok(())
}

pub fn get_setting_i64(conn: &Connection, key: &str, default: i64) -> i64 {
    get_setting_raw(conn, key)
        .ok()
        .flatten()
        .and_then(|v| v.as_i64())
        .unwrap_or(default)
}

pub fn get_setting_bool(conn: &Connection, key: &str, default: bool) -> bool {
    get_setting_raw(conn, key)
        .ok()
        .flatten()
        .and_then(|v| v.as_bool())
        .unwrap_or(default)
}

pub fn get_setting_string(conn: &Connection, key: &str, default: &str) -> String {
    get_setting_raw(conn, key)
        .ok()
        .flatten()
        .and_then(|v| v.as_str().map(|s| s.to_string()))
        .unwrap_or_else(|| default.to_string())
}

pub fn get_setting_opt_string(conn: &Connection, key: &str) -> Option<String> {
    get_setting_raw(conn, key)
        .ok()
        .flatten()
        .and_then(|v| v.as_str().map(|s| s.to_string()))
}

// ---------------------------------------------------------------------------
// Folders / tags
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct FolderRow {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub scope: FolderScope,
    pub sensitivity: Sensitivity,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

fn folder_from_row(row: &Row<'_>) -> rusqlite::Result<FolderRow> {
    let scope: String = row.get(3)?;
    let sensitivity: String = row.get(4)?;
    Ok(FolderRow {
        id: row.get(0)?,
        name: row.get(1)?,
        parent_id: row.get(2)?,
        scope: sql_enum(scope, FolderScope::parse)?,
        sensitivity: sql_enum(sensitivity, Sensitivity::parse)?,
        sort_order: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

pub fn get_folder(conn: &Connection, id: &str) -> ApiResult<FolderRow> {
    conn.query_row(
        "SELECT id, name, parent_id, scope, sensitivity, sort_order, created_at, updated_at
         FROM folders WHERE id = ?1",
        params![id],
        folder_from_row,
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("未找到对应文件夹"))
}

pub fn get_folder_optional(conn: &Connection, id: &str) -> ApiResult<Option<FolderRow>> {
    Ok(conn
        .query_row(
            "SELECT id, name, parent_id, scope, sensitivity, sort_order, created_at, updated_at
             FROM folders WHERE id = ?1",
            params![id],
            folder_from_row,
        )
        .optional()?)
}

pub fn folder_path(conn: &Connection, folder_id: Option<&str>) -> ApiResult<String> {
    let mut names: Vec<String> = Vec::new();
    let mut current: Option<String> = folder_id.map(|s| s.to_string());
    let mut depth = 0;
    while let Some(id) = current {
        if depth > 32 {
            break;
        }
        let row: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT name, parent_id FROM folders WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((name, parent)) = row else {
            break;
        };
        names.push(name);
        current = parent;
        depth += 1;
    }
    names.reverse();
    Ok(names.join(" / "))
}

pub fn folder_effective_sensitivity(conn: &Connection, folder_id: &str) -> ApiResult<Sensitivity> {
    let folder = get_folder(conn, folder_id)?;
    Ok(folder.sensitivity)
}

pub fn tag_names_joined(conn: &Connection, item_id: &str) -> ApiResult<String> {
    let mut stmt = conn.prepare(
        "SELECT t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id
         WHERE it.item_id = ?1 ORDER BY t.name COLLATE NOCASE",
    )?;
    let rows = stmt.query_map(params![item_id], |row| row.get::<_, String>(0))?;
    let mut names = Vec::new();
    for row in rows {
        names.push(row?);
    }
    Ok(names.join(", "))
}

pub fn list_tags_for_item(conn: &Connection, item_id: &str) -> ApiResult<Vec<TagDto>> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.name, t.scope, t.created_at,
                (SELECT COUNT(*) FROM item_tags it2 JOIN items i2 ON i2.id = it2.item_id
                 WHERE it2.tag_id = t.id AND i2.deleted_at IS NULL)
         FROM item_tags it JOIN tags t ON t.id = it.tag_id
         WHERE it.item_id = ?1 ORDER BY t.name COLLATE NOCASE",
    )?;
    let rows = stmt.query_map(params![item_id], |row| {
        let scope: String = row.get(2)?;
        Ok(TagDto {
            id: row.get(0)?,
            name: row.get(1)?,
            scope: sql_enum(scope, FolderScope::parse)?,
            created_at: row.get(3)?,
            item_count: row.get(4)?,
        })
    })?;
    let mut tags = Vec::new();
    for row in rows {
        tags.push(row?);
    }
    Ok(tags)
}

pub fn validate_tag_ids(
    conn: &Connection,
    tag_ids: &[String],
    required_scope: FolderScope,
) -> ApiResult<Vec<String>> {
    let mut out = Vec::new();
    for id in tag_ids {
        validate_uuid(id, "标签")?;
        let scope: Option<String> = conn
            .query_row(
                "SELECT scope FROM tags WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(scope) = scope else {
            return Err(ApiError::not_found("未找到对应标签"));
        };
        if scope.as_str() != required_scope.as_str() {
            return Err(ApiError::validation("标签类型与条目类型不匹配"));
        }
        if !out.contains(id) {
            out.push(id.clone());
        }
    }
    if out.len() > 50 {
        return Err(ApiError::validation("标签数量超过限制"));
    }
    Ok(out)
}

pub fn set_item_tags(
    conn: &Connection,
    item_id: &str,
    tag_ids: &[String],
    required_scope: FolderScope,
) -> ApiResult<()> {
    let tags = validate_tag_ids(conn, tag_ids, required_scope)?;
    conn.execute("DELETE FROM item_tags WHERE item_id = ?1", params![item_id])?;
    for tag_id in tags {
        conn.execute(
            "INSERT OR IGNORE INTO item_tags(item_id, tag_id) VALUES (?1, ?2)",
            params![item_id, tag_id],
        )?;
    }
    Ok(())
}

pub fn ensure_tag_by_name(conn: &Connection, name: &str, scope: FolderScope) -> ApiResult<String> {
    let trimmed = name.trim();
    validate_required_text(trimmed, "标签", 50)?;
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM tags WHERE scope = ?1 AND name = ?2 COLLATE NOCASE",
            params![scope.as_str(), trimmed],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(id) = existing {
        return Ok(id);
    }
    let id = new_id();
    conn.execute(
        "INSERT INTO tags(id, name, scope, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![id, trimmed, scope.as_str(), now_iso()],
    )?;
    Ok(id)
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct ItemRow {
    pub id: String,
    pub item_type: ItemType,
    pub title: String,
    pub folder_id: Option<String>,
    pub sensitivity: Option<Sensitivity>,
    pub source_kind: SourceKind,
    pub source_connection_id: Option<String>,
    pub ai_modified: bool,
    pub favorite: bool,
    pub pinned: bool,
    pub archived_at: Option<String>,
    pub deleted_at: Option<String>,
    pub trash_folder_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub version: i64,
    pub schema_version: i64,
}

const ITEM_COLUMNS: &str = "id, item_type, title, folder_id, sensitivity, source_kind, \
source_connection_id, ai_modified, favorite, pinned, archived_at, deleted_at, trash_folder_id, \
created_at, updated_at, version, schema_version";

fn item_from_row(row: &Row<'_>) -> rusqlite::Result<ItemRow> {
    let item_type: String = row.get(1)?;
    let sensitivity: Option<String> = row.get(4)?;
    let source_kind: String = row.get(5)?;
    Ok(ItemRow {
        id: row.get(0)?,
        item_type: sql_enum(item_type, ItemType::parse)?,
        title: row.get(2)?,
        folder_id: row.get(3)?,
        sensitivity: match sensitivity {
            Some(s) => Some(sql_enum(s, Sensitivity::parse)?),
            None => None,
        },
        source_kind: sql_enum(source_kind, SourceKind::parse)?,
        source_connection_id: row.get(6)?,
        ai_modified: row.get::<_, i64>(7)? != 0,
        favorite: row.get::<_, i64>(8)? != 0,
        pinned: row.get::<_, i64>(9)? != 0,
        archived_at: row.get(10)?,
        deleted_at: row.get(11)?,
        trash_folder_id: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
        version: row.get(15)?,
        schema_version: row.get(16)?,
    })
}

pub fn get_item_optional(conn: &Connection, id: &str) -> ApiResult<Option<ItemRow>> {
    let sql = format!("SELECT {} FROM items WHERE id = ?1", ITEM_COLUMNS);
    Ok(conn
        .query_row(&sql, params![id], item_from_row)
        .optional()?)
}

pub fn get_item(conn: &Connection, id: &str) -> ApiResult<ItemRow> {
    get_item_optional(conn, id)?.ok_or_else(|| ApiError::not_found("未找到对应内容"))
}

pub fn get_active_item(conn: &Connection, id: &str) -> ApiResult<ItemRow> {
    let item = get_item(conn, id)?;
    if item.deleted_at.is_some() {
        return Err(ApiError::not_found("未找到对应内容"));
    }
    Ok(item)
}

pub struct NewItem<'a> {
    pub id: &'a str,
    pub item_type: ItemType,
    pub title: &'a str,
    pub folder_id: Option<&'a str>,
    pub sensitivity: Option<Sensitivity>,
    pub source_kind: SourceKind,
    pub source_connection_id: Option<&'a str>,
    pub favorite: bool,
    pub pinned: bool,
}

pub fn insert_item(conn: &Connection, item: &NewItem<'_>) -> ApiResult<()> {
    let now = now_iso();
    conn.execute(
        "INSERT INTO items(id, item_type, title, folder_id, sensitivity, source_kind,
         source_connection_id, ai_modified, favorite, pinned, archived_at, deleted_at,
         trash_folder_id, created_at, updated_at, version, schema_version)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9, NULL, NULL, NULL, ?10, ?10, 1, 1)",
        params![
            item.id,
            item.item_type.as_str(),
            item.title,
            item.folder_id,
            item.sensitivity.map(|s| s.as_str()),
            item.source_kind.as_str(),
            item.source_connection_id,
            if item.favorite { 1 } else { 0 },
            if item.pinned { 1 } else { 0 },
            now
        ],
    )?;
    Ok(())
}

pub fn effective_sensitivity(conn: &Connection, item: &ItemRow) -> ApiResult<Sensitivity> {
    if item.item_type == ItemType::Credential {
        return Ok(Sensitivity::Secret);
    }
    if let Some(s) = item.sensitivity {
        return Ok(s);
    }
    if let Some(folder_id) = item.folder_id.as_deref() {
        if let Some(folder) = get_folder_optional(conn, folder_id)? {
            return Ok(folder.sensitivity);
        }
    }
    Ok(Sensitivity::Normal)
}

pub fn effective_sensitivity_by_id(conn: &Connection, item_id: &str) -> ApiResult<Sensitivity> {
    let item = get_item(conn, item_id)?;
    effective_sensitivity(conn, &item)
}

pub fn validate_folder_for_item(
    conn: &Connection,
    folder_id: Option<&str>,
    expected_scope: FolderScope,
) -> ApiResult<()> {
    if let Some(id) = folder_id {
        validate_uuid(id, "文件夹")?;
        let folder = get_folder(conn, id)?;
        if folder.scope != expected_scope {
            return Err(ApiError::from_code("FOLDER_SCOPE_MISMATCH"));
        }
    }
    Ok(())
}

pub fn bump_item_version(conn: &Connection, item_id: &str, expected_version: i64, title: Option<&str>) -> ApiResult<i64> {
    let now = now_iso();
    let updated = if let Some(title) = title {
        conn.execute(
            "UPDATE items SET title = ?1, updated_at = ?2, version = version + 1
             WHERE id = ?3 AND version = ?4 AND deleted_at IS NULL",
            params![title, now, item_id, expected_version],
        )?
    } else {
        conn.execute(
            "UPDATE items SET updated_at = ?1, version = version + 1
             WHERE id = ?2 AND version = ?3 AND deleted_at IS NULL",
            params![now, item_id, expected_version],
        )?
    };
    if updated == 0 {
        return Err(ApiError::version_conflict());
    }
    Ok(expected_version + 1)
}

pub fn soft_delete_item(
    conn: &Connection,
    item_id: &str,
    expected_version: Option<i64>,
) -> ApiResult<String> {
    let item = get_active_item(conn, item_id)?;
    if let Some(v) = expected_version {
        if v != item.version {
            return Err(ApiError::version_conflict());
        }
    }
    let now = now_iso();
    conn.execute(
        "UPDATE items SET deleted_at = ?1, trash_folder_id = folder_id, updated_at = ?1, version = version + 1
         WHERE id = ?2",
        params![now, item_id],
    )?;
    conn.execute(
        "DELETE FROM links WHERE from_item_id = ?1 OR to_item_id = ?1",
        params![item_id],
    )?;
    conn.execute(
        "DELETE FROM search_index_documents WHERE item_id = ?1",
        params![item_id],
    )?;
    Ok(now)
}

pub fn delete_links_for_item(conn: &Connection, item_id: &str) -> ApiResult<()> {
    conn.execute(
        "DELETE FROM links WHERE from_item_id = ?1 OR to_item_id = ?1",
        params![item_id],
    )?;
    Ok(())
}

pub fn list_links(conn: &Connection, item_id: &str) -> ApiResult<Vec<crate::dto::LinkDto>> {
    let mut stmt = conn.prepare(
        "SELECT id, from_item_id, to_item_id, relation, created_at FROM links
         WHERE from_item_id = ?1 OR to_item_id = ?1 ORDER BY created_at DESC",
    )?;
    let rows = stmt.query_map(params![item_id], |row| {
        let relation: String = row.get(3)?;
        Ok(crate::dto::LinkDto {
            id: row.get(0)?,
            from_item_id: row.get(1)?,
            to_item_id: row.get(2)?,
            relation: sql_enum(relation, LinkRelation::parse)?,
            created_at: row.get(4)?,
        })
    })?;
    let mut links = Vec::new();
    for row in rows {
        links.push(row?);
    }
    Ok(links)
}

// ---------------------------------------------------------------------------
// Search index
// ---------------------------------------------------------------------------

pub fn refresh_search_index(conn: &Connection, item_id: &str) -> ApiResult<()> {
    conn.execute(
        "DELETE FROM search_index_documents WHERE item_id = ?1",
        params![item_id],
    )?;
    let Some(item) = get_item_optional(conn, item_id)? else {
        return Ok(());
    };
    if item.deleted_at.is_some() {
        return Ok(());
    }
    let folder = folder_path(conn, item.folder_id.as_deref())?;
    let tags = tag_names_joined(conn, item_id)?;
    let mut title = String::new();
    let mut body = String::new();
    let mut extra = String::new();
    match item.item_type {
        ItemType::Note => {
            let row: Option<(String, String)> = conn
                .query_row(
                    "SELECT i.title, COALESCE(n.markdown_body, '')
                     FROM items i LEFT JOIN notes n ON n.item_id = i.id WHERE i.id = ?1",
                    params![item_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((t, b)) = row {
                title = t;
                body = b;
            } else {
                return Ok(());
            }
        }
        ItemType::Software => {
            let row: Option<(String, String, String, String, String, String, String, String, String, String)> = conn
                .query_row(
                    "SELECT software_kind, COALESCE(website, ''), COALESCE(download_url, ''),
                            platforms_json, COALESCE(category, ''), status, purpose, pros, cons, notes
                     FROM software WHERE item_id = ?1",
                    params![item_id],
                    |r| {
                        Ok((
                            r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?,
                            r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?,
                        ))
                    },
                )
                .optional()?;
            if let Some((kind, website, download, platforms, category, status, purpose, pros, cons, notes)) = row {
                title = item.title.clone();
                body = format!("{}\n{}\n{}\n{}", purpose, pros, cons, notes);
                extra = format!("{} {} {} {} {} {}", kind, website, download, platforms, category, status);
            } else {
                return Ok(());
            }
        }
        ItemType::Credential => {
            let row: Option<(String, String, String, String)> = conn
                .query_row(
                    "SELECT status, COALESCE(login_url, ''), COALESCE(username, ''), COALESCE(email, '')
                     FROM credentials WHERE item_id = ?1",
                    params![item_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()?;
            let Some((status, login, username, email)) = row else {
                return Ok(());
            };
            if status == CredentialStatus::DraftPendingCompletion.as_str() {
                return Ok(());
            }
            title = item.title.clone();
            body = String::new();
            extra = format!("{} {} {}", login, username, email);
        }
    }
    conn.execute(
        "INSERT INTO search_index_documents(item_id, title, body, extra, tags, folder, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![item_id, title, body, extra, tags, folder, item.updated_at],
    )?;
    Ok(())
}

pub fn refresh_search_index_for_folder_subtree(conn: &Connection, root_folder_id: Option<&str>) -> ApiResult<()> {
    if let Some(root_id) = root_folder_id {
        let mut stmt = conn.prepare(
            "WITH RECURSIVE sub(id) AS (
                SELECT id FROM folders WHERE id = ?1
                UNION ALL SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
             )
             SELECT i.id FROM items i WHERE i.folder_id IN (SELECT id FROM sub) AND i.deleted_at IS NULL",
        )?;
        let ids: Vec<String> = stmt
            .query_map(params![root_id], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for id in ids {
            refresh_search_index(conn, &id)?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

pub fn attachment_from_row(row: &Row<'_>) -> rusqlite::Result<AttachmentDto> {
    let sensitivity: String = row.get(6)?;
    Ok(AttachmentDto {
        id: row.get(0)?,
        item_id: row.get(1)?,
        original_name: row.get(2)?,
        sha256: row.get(3)?,
        size_bytes: row.get(4)?,
        content_type: row.get(5)?,
        sensitivity: sql_enum(sensitivity, Sensitivity::parse)?,
        created_at: row.get(7)?,
    })
}

pub fn list_attachments(conn: &Connection, item_id: &str) -> ApiResult<Vec<AttachmentDto>> {
    let mut stmt = conn.prepare(
        "SELECT id, item_id, original_name, sha256, size_bytes, content_type, sensitivity, created_at
         FROM attachments WHERE item_id = ?1 ORDER BY created_at ASC",
    )?;
    let rows = stmt.query_map(params![item_id], attachment_from_row)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn get_attachment(conn: &Connection, attachment_id: &str) -> ApiResult<AttachmentDto> {
    conn.query_row(
        "SELECT id, item_id, original_name, sha256, size_bytes, content_type, sensitivity, created_at
         FROM attachments WHERE id = ?1",
        params![attachment_id],
        attachment_from_row,
    )
    .optional()?
    .ok_or_else(|| ApiError::from_code("ATTACHMENT_NOT_FOUND"))
}

// ---------------------------------------------------------------------------
// Vault envelope
// ---------------------------------------------------------------------------

fn envelope_from_row(row: &Row<'_>) -> rusqlite::Result<VaultEnvelopeRow> {
    Ok(VaultEnvelopeRow {
        vault_id: row.get(0)?,
        envelope_version: row.get(1)?,
        kdf_salt: row.get(2)?,
        kdf: crate::security::KdfParams {
            memory_kib: row.get(3)?,
            iterations: row.get(4)?,
            parallelism: row.get(5)?,
            output_len: row.get(6)?,
        },
        wrapped_dek: row.get(7)?,
        wrap_nonce: row.get(8)?,
        backup_kdf_salt: row.get(9)?,
        backup_kdf: crate::security::KdfParams {
            memory_kib: row.get(10)?,
            iterations: row.get(11)?,
            parallelism: row.get(12)?,
            output_len: row.get(13)?,
        },
        created_at: row.get(14)?,
        updated_at: row.get(15)?,
        rotated_at: row.get(16)?,
    })
}

const ENVELOPE_COLUMNS: &str = "vault_id, envelope_version, kdf_salt, kdf_memory_kib, \
kdf_iterations, kdf_parallelism, kdf_output_len, wrapped_dek, wrap_nonce, backup_kdf_salt, \
backup_kdf_memory_kib, backup_kdf_iterations, backup_kdf_parallelism, backup_kdf_output_len, \
created_at, updated_at, rotated_at";

pub fn get_vault_envelope_optional(conn: &Connection) -> ApiResult<Option<VaultEnvelopeRow>> {
    let sql = format!(
        "SELECT {} FROM vault_key_envelopes ORDER BY created_at ASC LIMIT 1",
        ENVELOPE_COLUMNS
    );
    Ok(conn
        .query_row(&sql, [], envelope_from_row)
        .optional()?)
}

pub fn insert_vault_envelope(conn: &Connection, row: &VaultEnvelopeRow) -> ApiResult<()> {
    conn.execute(
        "INSERT INTO vault_key_envelopes(vault_id, envelope_version, kdf_algorithm, kdf_salt,
         kdf_memory_kib, kdf_iterations, kdf_parallelism, kdf_output_len, wrap_algorithm,
         wrapped_dek, wrap_nonce, backup_kdf_salt, backup_kdf_memory_kib, backup_kdf_iterations,
         backup_kdf_parallelism, backup_kdf_output_len, created_at, updated_at, rotated_at)
         VALUES (?1, ?2, 'argon2id', ?3, ?4, ?5, ?6, ?7, 'xchacha20poly1305', ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        params![
            row.vault_id,
            row.envelope_version,
            row.kdf_salt,
            row.kdf.memory_kib,
            row.kdf.iterations,
            row.kdf.parallelism,
            row.kdf.output_len,
            row.wrapped_dek,
            row.wrap_nonce,
            row.backup_kdf_salt,
            row.backup_kdf.memory_kib,
            row.backup_kdf.iterations,
            row.backup_kdf.parallelism,
            row.backup_kdf.output_len,
            row.created_at,
            row.updated_at,
            row.rotated_at
        ],
    )?;
    Ok(())
}

pub fn update_vault_envelope(conn: &Connection, row: &VaultEnvelopeRow) -> ApiResult<()> {
    conn.execute(
        "UPDATE vault_key_envelopes SET envelope_version = ?2, kdf_salt = ?3, kdf_memory_kib = ?4,
         kdf_iterations = ?5, kdf_parallelism = ?6, kdf_output_len = ?7, wrapped_dek = ?8,
         wrap_nonce = ?9, backup_kdf_salt = ?10, backup_kdf_memory_kib = ?11,
         backup_kdf_iterations = ?12, backup_kdf_parallelism = ?13, backup_kdf_output_len = ?14,
         updated_at = ?15, rotated_at = ?16 WHERE vault_id = ?1",
        params![
            row.vault_id,
            row.envelope_version,
            row.kdf_salt,
            row.kdf.memory_kib,
            row.kdf.iterations,
            row.kdf.parallelism,
            row.kdf.output_len,
            row.wrapped_dek,
            row.wrap_nonce,
            row.backup_kdf_salt,
            row.backup_kdf.memory_kib,
            row.backup_kdf.iterations,
            row.backup_kdf.parallelism,
            row.backup_kdf.output_len,
            row.updated_at,
            row.rotated_at
        ],
    )?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Audit / AI log / backups / credentials helpers
// ---------------------------------------------------------------------------

pub fn insert_audit(
    conn: &Connection,
    actor_kind: &str,
    connection_id: Option<&str>,
    tool: &str,
    item_id: Option<&str>,
    result_class: &str,
    permission_result: &str,
    detail_code: Option<&str>,
) -> ApiResult<()> {
    conn.execute(
        "INSERT INTO audit_log(at, actor_kind, connection_id, tool, item_id, result_class, permission_result, detail_code)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            now_iso(),
            actor_kind,
            connection_id,
            tool,
            item_id,
            result_class,
            permission_result,
            detail_code
        ],
    )?;
    Ok(())
}

pub fn insert_ai_log(
    conn: &Connection,
    provider: &str,
    model: &str,
    purpose: &str,
    field_names: &[String],
    result_class: &str,
    item_id: Option<&str>,
) -> ApiResult<()> {
    let names_json = serde_json::to_string(field_names)?;
    conn.execute(
        "INSERT INTO ai_request_log(at, provider, model, purpose, field_names_json, result_class, item_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            now_iso(),
            provider,
            model,
            purpose,
            names_json,
            result_class,
            item_id
        ],
    )?;
    Ok(())
}

pub fn insert_backup_record(
    conn: &Connection,
    id: &str,
    created_at: &str,
    kind: BackupKind,
    status: BackupRecordStatus,
    schema_version: i64,
    file_name: &str,
    file_path: &str,
    size_bytes: i64,
    sha256: &str,
    verification_result: Option<&str>,
    error_code: Option<&str>,
) -> ApiResult<()> {
    conn.execute(
        "INSERT INTO backups(id, created_at, kind, status, schema_version, file_name, file_path,
         size_bytes, sha256, verification_result, error_code)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            id,
            created_at,
            kind.as_str(),
            status.as_str(),
            schema_version,
            file_name,
            file_path,
            size_bytes,
            sha256,
            verification_result,
            error_code
        ],
    )?;
    Ok(())
}

pub fn list_backup_records(
    conn: &Connection,
    limit: i64,
    offset: i64,
) -> ApiResult<(Vec<BackupRecordDto>, i64)> {
    let total: i64 = conn.query_row("SELECT COUNT(*) FROM backups", [], |row| row.get(0))?;
    let mut stmt = conn.prepare(
        "SELECT id, created_at, kind, status, schema_version, file_name, size_bytes, sha256,
                verification_result, error_code
         FROM backups ORDER BY created_at DESC, id DESC LIMIT ?1 OFFSET ?2",
    )?;
    let rows = stmt.query_map(params![limit, offset], |row| {
        let kind: String = row.get(2)?;
        let status: String = row.get(3)?;
        Ok(BackupRecordDto {
            id: row.get(0)?,
            created_at: row.get(1)?,
            kind: sql_enum(kind, BackupKind::parse)?,
            status: sql_enum(status, BackupRecordStatus::parse)?,
            schema_version: row.get(4)?,
            file_name: row.get(5)?,
            size_bytes: row.get(6)?,
            sha256: row.get(7)?,
            verification_result: row.get(8)?,
            error_code: row.get(9)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok((out, total))
}

pub fn latest_backup_row(conn: &Connection, status: &str) -> ApiResult<Option<(String, String, i64, Option<String>)>> {
    Ok(conn
        .query_row(
            "SELECT created_at, file_name, size_bytes, error_code FROM backups
             WHERE status = ?1 ORDER BY created_at DESC, id DESC LIMIT 1",
            params![status],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?)
}

pub fn list_credential_change_log(
    conn: &Connection,
    item_id: &str,
) -> ApiResult<Vec<CredentialChangeEntryDto>> {
    let mut stmt = conn.prepare(
        "SELECT id, at, action, field_keys_json FROM credential_change_log
         WHERE item_id = ?1 ORDER BY at DESC, id DESC",
    )?;
    let rows = stmt.query_map(params![item_id], |row| {
        let action: String = row.get(2)?;
        let keys_json: String = row.get(3)?;
        let field_keys: Vec<String> = serde_json::from_str(&keys_json).unwrap_or_default();
        Ok(CredentialChangeEntryDto {
            id: row.get(0)?,
            at: row.get(1)?,
            action: sql_enum(action, CredentialChangeAction::parse)?,
            field_keys,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn insert_credential_change_log(
    conn: &Connection,
    item_id: &str,
    action: CredentialChangeAction,
    field_keys: &[String],
) -> ApiResult<()> {
    let keys_json = serde_json::to_string(field_keys)?;
    conn.execute(
        "INSERT INTO credential_change_log(item_id, at, action, field_keys_json)
         VALUES (?1, ?2, ?3, ?4)",
        params![item_id, now_iso(), action.as_str(), keys_json],
    )?;
    Ok(())
}

pub fn count_items_by_type(conn: &Connection, item_type: ItemType, include_deleted: bool) -> i64 {
    let sql = if include_deleted {
        "SELECT COUNT(*) FROM items WHERE item_type = ?1"
    } else {
        "SELECT COUNT(*) FROM items WHERE item_type = ?1 AND deleted_at IS NULL"
    };
    conn.query_row(sql, params![item_type.as_str()], |row| row.get(0))
        .unwrap_or(0)
}

pub fn count_credentials_present(conn: &Connection) -> i64 {
    count_items_by_type(conn, ItemType::Credential, false)
}

pub fn count_trash_items(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM items WHERE deleted_at IS NOT NULL",
        [],
        |row| row.get(0),
    )
    .unwrap_or(0)
}

pub fn workspace_item_count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM items", [], |row| row.get(0))
        .unwrap_or(0)
}

pub fn vault_status_placeholder() -> VaultStatusResponse {
    VaultStatusResponse {
        vault_state: VaultState::Uninitialized,
        auto_lock_minutes: 5,
        unlocked_at: None,
        auto_lock_at: None,
        retry_after_ms: None,
        envelope_version: None,
        rotated_at: None,
    }
}

pub fn timing_safe_hex_hash(input: &str) -> String {
    sha256_hex(input.as_bytes())
}

pub fn count_table_rows(conn: &Connection, table: &str) -> i64 {
    count_table(conn, table)
}

pub fn folder_exists(conn: &Connection, id: &str) -> bool {
    conn.query_row("SELECT 1 FROM folders WHERE id = ?1", params![id], |_| Ok(()))
        .optional()
        .ok()
        .flatten()
        .is_some()
}

pub fn table_has_rows(conn: &Connection, table: &str) -> bool {
    count_table(conn, table) > 0
}

pub fn item_is_credential_draft(conn: &Connection, item_id: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM credentials WHERE item_id = ?1 AND status = 'draft_pending_completion'",
        params![item_id],
        |_| Ok(()),
    )
    .optional()
    .ok()
    .flatten()
    .is_some()
}
