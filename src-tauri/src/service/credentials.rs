use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::repo;
use crate::security::{self, aead_decrypt, aead_encrypt, field_aad, random_bytes, NONCE_LEN};
use crate::state::{AppCore, ClipboardEntry};
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use zeroize::Zeroizing;

#[derive(Debug, Clone)]
struct CredentialRow {
    status: CredentialStatus,
    credential_kind: CredentialKind,
    login_url: Option<String>,
    username: Option<String>,
    email: Option<String>,
    private_notes: String,
}

fn get_credential_row(conn: &Connection, item_id: &str) -> ApiResult<Option<CredentialRow>> {
    Ok(conn
        .query_row(
            "SELECT status, credential_kind, login_url, username, email, private_notes
             FROM credentials WHERE item_id = ?1",
            params![item_id],
            |row| {
                let status: String = row.get(0)?;
                let kind: String = row.get(1)?;
                Ok(CredentialRow {
                    status: CredentialStatus::parse(&status)
                        .unwrap_or(CredentialStatus::DraftPendingCompletion),
                    credential_kind: CredentialKind::parse(&kind).unwrap_or(CredentialKind::Other),
                    login_url: row.get(2)?,
                    username: row.get(3)?,
                    email: row.get(4)?,
                    private_notes: row.get(5)?,
                })
            },
        )
        .optional()?)
}

fn active_vault_key(core: &AppCore) -> ApiResult<(String, Zeroizing<[u8; 32]>)> {
    let session = core.vault.lock().map_err(|_| ApiError::internal())?;
    let vault_id = session
        .vault_id
        .clone()
        .ok_or_else(ApiError::vault_not_initialized)?;
    let dek = session.dek_ref()?;
    Ok((vault_id, Zeroizing::new(*dek)))
}

fn validate_secret_fields(fields: &[SecretFieldInputDto]) -> ApiResult<()> {
    if fields.len() > 32 {
        return Err(ApiError::validation("秘密字段数量超过限制"));
    }
    let mut seen: Vec<&str> = Vec::new();
    for field in fields {
        validate_secret_field_key(&field.field_key)?;
        validate_required_text(&field.label, "字段标签", 100)?;
        if field.value.len() > 64 * 1024 {
            return Err(ApiError::validation("秘密字段值超过大小限制"));
        }
        if seen.contains(&field.field_key.as_str()) {
            return Err(ApiError::validation("秘密字段标识重复"));
        }
        seen.push(&field.field_key);
    }
    Ok(())
}

fn validate_optional_url_field(value: Option<&str>, label: &str) -> ApiResult<Option<String>> {
    match value {
        Some(v) if !v.trim().is_empty() => {
            validate_url(v.trim(), label)?;
            Ok(Some(v.trim().to_string()))
        }
        _ => Ok(None),
    }
}

fn validate_metadata(
    title: &str,
    login_url: Option<&str>,
    username: Option<&str>,
    email: Option<&str>,
    private_notes: &str,
) -> ApiResult<()> {
    validate_required_text(title, "服务名称", 300)?;
    if let Some(_) = validate_optional_url_field(login_url, "登录网址")? {
        // validated
    }
    if let Some(u) = username {
        validate_optional_text(u, "用户名", 200)?;
    }
    if let Some(e) = email {
        validate_optional_text(e, "邮箱", 254)?;
    }
    validate_body(private_notes, "私人备注", 32 * 1024)
}

fn encrypt_field_value(
    dek: &[u8; 32],
    vault_id: &str,
    item_id: &str,
    field_key: &str,
    key_version: i64,
    value: &str,
) -> ApiResult<(Vec<u8>, Vec<u8>)> {
    let nonce = random_bytes(NONCE_LEN);
    let aad = field_aad(vault_id, item_id, field_key, key_version);
    let ciphertext = aead_encrypt(dek, &nonce, value.as_bytes(), &aad)
        .map_err(|_| ApiError::internal())?;
    Ok((ciphertext, nonce))
}

fn insert_secret_field(
    conn: &Connection,
    id: &str,
    item_id: &str,
    field: &SecretFieldInputDto,
    sort_order: i64,
    vault_id: &str,
    dek: &[u8; 32],
) -> ApiResult<()> {
    let key_version = 1i64;
    let (ciphertext, nonce) = encrypt_field_value(
        dek,
        vault_id,
        item_id,
        &field.field_key,
        key_version,
        &field.value,
    )?;
    let now = now_iso();
    conn.execute(
        "INSERT INTO credential_secret_fields(id, item_id, field_key, label, field_type,
         sort_order, ciphertext, nonce, key_version, object_version, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1, ?10, ?10)",
        params![
            id,
            item_id,
            field.field_key,
            field.label.trim(),
            field.field_type.as_str(),
            sort_order,
            ciphertext,
            nonce,
            key_version,
            now
        ],
    )?;
    Ok(())
}

fn upsert_secret_field(
    conn: &Connection,
    item_id: &str,
    field: &SecretFieldInputDto,
    vault_id: &str,
    dek: &[u8; 32],
) -> ApiResult<()> {
    let existing: Option<(String, i64, i64)> = conn
        .query_row(
            "SELECT id, key_version, object_version FROM credential_secret_fields
             WHERE item_id = ?1 AND field_key = ?2",
            params![item_id, field.field_key],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let now = now_iso();
    if let Some((id, key_version, object_version)) = existing {
        let (ciphertext, nonce) = encrypt_field_value(
            dek,
            vault_id,
            item_id,
            &field.field_key,
            key_version,
            &field.value,
        )?;
        conn.execute(
            "UPDATE credential_secret_fields SET label = ?1, field_type = ?2, ciphertext = ?3,
             nonce = ?4, object_version = ?5, updated_at = ?6 WHERE id = ?7",
            params![
                field.label.trim(),
                field.field_type.as_str(),
                ciphertext,
                nonce,
                object_version + 1,
                now,
                id
            ],
        )?;
    } else {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM credential_secret_fields WHERE item_id = ?1",
            params![item_id],
            |row| row.get(0),
        )?;
        if count >= 32 {
            return Err(ApiError::validation("秘密字段数量超过限制"));
        }
        let next_order: i64 = conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM credential_secret_fields WHERE item_id = ?1",
            params![item_id],
            |row| row.get(0),
        )?;
        insert_secret_field(
            conn,
            &new_id(),
            item_id,
            field,
            next_order,
            vault_id,
            dek,
        )?;
    }
    Ok(())
}

pub struct NewCredentialInput<'a> {
    pub title: &'a str,
    pub credential_kind: CredentialKind,
    pub login_url: Option<&'a str>,
    pub username: Option<&'a str>,
    pub email: Option<&'a str>,
    pub private_notes: &'a str,
    pub folder_id: Option<&'a str>,
    pub tag_ids: &'a [String],
    pub fields: &'a [SecretFieldInputDto],
    pub favorite: bool,
    pub source: SourceKind,
    pub source_connection_id: Option<&'a str>,
    pub status: CredentialStatus,
    pub vault_id: &'a str,
    pub dek: &'a [u8; 32],
}

pub fn create_credential_tx(conn: &Connection, input: &NewCredentialInput<'_>) -> ApiResult<String> {
    validate_metadata(
        input.title,
        input.login_url,
        input.username,
        input.email,
        input.private_notes,
    )?;
    validate_secret_fields(input.fields)?;
    repo::validate_folder_for_item(conn, input.folder_id, FolderScope::Vault)?;
    validate_tag_ids_for_vault(conn, input.tag_ids)?;
    let title = input.title.trim().to_string();
    let login_url = validate_optional_url_field(input.login_url, "登录网址")?;
    let username = input.username.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let email = input.email.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let item_id = new_id();
    repo::insert_item(
        conn,
        &repo::NewItem {
            id: &item_id,
            item_type: ItemType::Credential,
            title: &title,
            folder_id: input.folder_id,
            sensitivity: Some(Sensitivity::Secret),
            source_kind: input.source,
            source_connection_id: input.source_connection_id,
            favorite: input.favorite,
            pinned: false,
        },
    )?;
    let now = now_iso();
    let confirmed_at = if input.status == CredentialStatus::Confirmed {
        Some(now.clone())
    } else {
        None
    };
    let created_via = if input.source == SourceKind::Mcp {
        "mcp"
    } else {
        "user"
    };
    conn.execute(
        "INSERT INTO credentials(item_id, status, credential_kind, login_url, username, email,
         private_notes, created_via, created_connection_id, confirmed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            item_id,
            input.status.as_str(),
            input.credential_kind.as_str(),
            login_url,
            username,
            email,
            input.private_notes,
            created_via,
            input.source_connection_id,
            confirmed_at
        ],
    )?;
    for (idx, field) in input.fields.iter().enumerate() {
        insert_secret_field(
            conn,
            &new_id(),
            &item_id,
            field,
            idx as i64,
            input.vault_id,
            input.dek,
        )?;
    }
    repo::set_item_tags(conn, &item_id, input.tag_ids, FolderScope::Vault)?;
    let mut keys: Vec<String> = Vec::new();
    if login_url.is_some() {
        keys.push("login_url".to_string());
    }
    if username.is_some() {
        keys.push("username".to_string());
    }
    if email.is_some() {
        keys.push("email".to_string());
    }
    for field in input.fields {
        keys.push(field.field_key.clone());
    }
    repo::insert_credential_change_log(conn, &item_id, CredentialChangeAction::Created, &keys)?;
    repo::refresh_search_index(conn, &item_id)?;
    Ok(item_id)
}

fn validate_tag_ids_for_vault(conn: &Connection, tag_ids: &[String]) -> ApiResult<()> {
    repo::validate_tag_ids(conn, tag_ids, FolderScope::Vault)?;
    Ok(())
}

pub fn credential_detail_by_conn(conn: &Connection, item_id: &str) -> ApiResult<CredentialDetailDto> {
    let item = repo::get_item(conn, item_id)?;
    if item.item_type != ItemType::Credential {
        return Err(ApiError::not_found("未找到对应凭据"));
    }
    let row = get_credential_row(conn, item_id)?
        .ok_or_else(|| ApiError::not_found("未找到对应凭据"))?;
    let tags = repo::list_tags_for_item(conn, item_id)?;
    let mut stmt = conn.prepare(
        "SELECT field_key FROM credential_secret_fields
         WHERE item_id = ?1 ORDER BY sort_order ASC, field_key ASC",
    )?;
    let rows = stmt.query_map(params![item_id], |row| {
        Ok(SecretFieldStatusDto {
            field: row.get(0)?,
            is_set: true,
        })
    })?;
    let mut secret_fields = Vec::new();
    for row in rows {
        secret_fields.push(row?);
    }
    Ok(CredentialDetailDto {
        item_id: item.id,
        title: item.title,
        credential_kind: row.credential_kind,
        login_url: row.login_url,
        username: row.username,
        email: row.email,
        private_notes: row.private_notes,
        status: row.status,
        folder_id: item.folder_id,
        explicit_sensitivity: Sensitivity::Secret,
        effective_sensitivity: Sensitivity::Secret,
        favorite: item.favorite,
        pinned: item.pinned,
        archived: item.archived_at.is_some(),
        source_kind: item.source_kind,
        source_connection_id: item.source_connection_id,
        created_at: item.created_at,
        updated_at: item.updated_at,
        version: item.version,
        tags,
        secret_fields,
    })
}

pub fn credential_list(core: &AppCore, req: CredentialListRequest) -> ApiResult<CredentialListResponse> {
    core.require_unlocked()?;
    let (limit, offset) = validate_limit_offset(req.limit, req.offset)?;
    if let Some(id) = req.folder_id.as_deref() {
        validate_uuid(id, "文件夹")?;
    }
    if let Some(id) = req.tag_id.as_deref() {
        validate_uuid(id, "标签")?;
    }
    core.with_conn(|conn| {
        let mut where_sql = String::from("i.item_type = 'credential' AND i.deleted_at IS NULL");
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
        if let Some(status) = req.status {
            where_sql.push_str(" AND c.status = ?");
            values.push(rusqlite::types::Value::Text(status.as_str().to_string()));
        }
        if let Some(kind) = req.kind {
            // Backend CredentialKind values (login/api_key/server/license/secure_note/other).
            // Filter before total/paging; both COUNT and page SELECT share `where_sql`.
            where_sql.push_str(" AND c.credential_kind = ?");
            values.push(rusqlite::types::Value::Text(kind.as_str().to_string()));
        }
        if let Some(favorite) = req.favorite {
            where_sql.push_str(" AND i.favorite = ?");
            values.push(rusqlite::types::Value::Integer(if favorite { 1 } else { 0 }));
        }
        let total: i64 = conn.query_row(
            &format!(
                "SELECT COUNT(*) FROM items i JOIN credentials c ON c.item_id = i.id WHERE {}",
                where_sql
            ),
            params_from_iter(values.clone()),
            |row| row.get(0),
        )?;
        let sql = format!(
            "SELECT i.id FROM items i JOIN credentials c ON c.item_id = i.id WHERE {}
             ORDER BY i.updated_at DESC, i.id DESC LIMIT ? OFFSET ?",
            where_sql
        );
        let mut paged = values;
        paged.push(rusqlite::types::Value::Integer(limit));
        paged.push(rusqlite::types::Value::Integer(offset));
        let ids: Vec<String> = {
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(params_from_iter(paged), |row| row.get(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        let mut items = Vec::new();
        for id in ids {
            let item = repo::get_item(conn, &id)?;
            let row = get_credential_row(conn, &id)?
                .ok_or_else(|| ApiError::not_found("未找到对应凭据"))?;
            let tags = repo::list_tags_for_item(conn, &id)?;
            let field_count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM credential_secret_fields WHERE item_id = ?1",
                params![id],
                |row| row.get(0),
            )?;
            items.push(CredentialSummaryDto {
                item_id: item.id,
                title: item.title,
                credential_kind: row.credential_kind,
                login_url: row.login_url,
                username: row.username,
                email: row.email,
                status: row.status,
                folder_id: item.folder_id,
                favorite: item.favorite,
                created_at: item.created_at,
                updated_at: item.updated_at,
                version: item.version,
                tags,
                field_count,
            });
        }
        Ok(CredentialListResponse {
            items,
            total,
            limit,
            offset,
        })
    })
}

pub fn credential_get(core: &AppCore, req: ItemIdRequest) -> ApiResult<CredentialDetailDto> {
    core.require_unlocked()?;
    validate_uuid(&req.item_id, "凭据")?;
    core.with_conn(|conn| credential_detail_by_conn(conn, &req.item_id))
}

pub fn credential_create(core: &AppCore, req: CredentialCreateRequest) -> ApiResult<CredentialDetailDto> {
    core.require_unlocked()?;
    let (vault_id, dek) = active_vault_key(core)?;
    let tag_ids = req.tag_ids.clone();
    let title = req.title.clone();
    let item_id = core.with_tx(|conn| {
        create_credential_tx(
            conn,
            &NewCredentialInput {
                title: &title,
                credential_kind: req.credential_kind,
                login_url: req.login_url.as_deref(),
                username: req.username.as_deref(),
                email: req.email.as_deref(),
                private_notes: req.private_notes.as_deref().unwrap_or(""),
                folder_id: req.folder_id.as_deref(),
                tag_ids: &tag_ids,
                fields: &req.fields,
                favorite: req.favorite.unwrap_or(false),
                source: SourceKind::User,
                source_connection_id: None,
                status: CredentialStatus::Confirmed,
                vault_id: &vault_id,
                dek: &dek,
            },
        )
    })?;
    core.emit_item_changed(&item_id, ItemType::Credential);
    core.with_conn(|conn| credential_detail_by_conn(conn, &item_id))
}

pub fn credential_update(core: &AppCore, req: CredentialUpdateRequest) -> ApiResult<CredentialDetailDto> {
    core.require_unlocked()?;
    let item_id = req.item_id.clone();
    validate_uuid(&item_id, "凭据")?;
    let (vault_id, dek) = active_vault_key(core)?;
    core.with_tx(|conn| {
        let item = repo::get_active_item(conn, &item_id)?;
        if item.item_type != ItemType::Credential {
            return Err(ApiError::not_found("未找到对应凭据"));
        }
        if item.version != req.expected_version {
            return Err(ApiError::version_conflict());
        }
        let mut changed_keys: Vec<String> = Vec::new();
        let mut metadata_changed = false;
        let mut secret_changed = false;
        if let Some(title) = &req.title {
            validate_required_text(title, "服务名称", 300)?;
            let trimmed = title.trim().to_string();
            if trimmed != item.title {
                conn.execute(
                    "UPDATE items SET title = ?1 WHERE id = ?2",
                    params![trimmed, item_id],
                )?;
                changed_keys.push("title".to_string());
                metadata_changed = true;
            }
        }
        if let Some(kind) = req.credential_kind {
            conn.execute(
                "UPDATE credentials SET credential_kind = ?1 WHERE item_id = ?2",
                params![kind.as_str(), item_id],
            )?;
            changed_keys.push("credential_kind".to_string());
            metadata_changed = true;
        }
        if let Some(login_url) = &req.login_url {
            let normalized = match login_url {
                Some(v) if !v.trim().is_empty() => {
                    validate_url(v.trim(), "登录网址")?;
                    Some(v.trim().to_string())
                }
                _ => None,
            };
            conn.execute(
                "UPDATE credentials SET login_url = ?1 WHERE item_id = ?2",
                params![normalized, item_id],
            )?;
            changed_keys.push("login_url".to_string());
            metadata_changed = true;
        }
        if let Some(username) = &req.username {
            let normalized = username
                .as_ref()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if let Some(u) = normalized.as_deref() {
                validate_optional_text(u, "用户名", 200)?;
            }
            conn.execute(
                "UPDATE credentials SET username = ?1 WHERE item_id = ?2",
                params![normalized, item_id],
            )?;
            changed_keys.push("username".to_string());
            metadata_changed = true;
        }
        if let Some(email) = &req.email {
            let normalized = email
                .as_ref()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if let Some(e) = normalized.as_deref() {
                validate_optional_text(e, "邮箱", 254)?;
            }
            conn.execute(
                "UPDATE credentials SET email = ?1 WHERE item_id = ?2",
                params![normalized, item_id],
            )?;
            changed_keys.push("email".to_string());
            metadata_changed = true;
        }
        if let Some(notes) = &req.private_notes {
            validate_body(notes, "私人备注", 32 * 1024)?;
            conn.execute(
                "UPDATE credentials SET private_notes = ?1 WHERE item_id = ?2",
                params![notes, item_id],
            )?;
            changed_keys.push("private_notes".to_string());
            metadata_changed = true;
        }
        if let Some(folder) = &req.folder_id {
            if let Some(id) = folder {
                repo::validate_folder_for_item(conn, Some(id.as_str()), FolderScope::Vault)?;
            }
            conn.execute(
                "UPDATE items SET folder_id = ?1 WHERE id = ?2",
                params![folder, item_id],
            )?;
            changed_keys.push("folder_id".to_string());
            metadata_changed = true;
        }
        if let Some(tag_ids) = &req.tag_ids {
            repo::set_item_tags(conn, &item_id, tag_ids, FolderScope::Vault)?;
            changed_keys.push("tag_ids".to_string());
            metadata_changed = true;
        }
        if let Some(favorite) = req.favorite {
            conn.execute(
                "UPDATE items SET favorite = ?1 WHERE id = ?2",
                params![if favorite { 1 } else { 0 }, item_id],
            )?;
            changed_keys.push("favorite".to_string());
            metadata_changed = true;
        }
        let upserts = req.upsert_fields.as_deref().unwrap_or(&[]);
        let removes = req.remove_field_keys.as_deref().unwrap_or(&[]);
        validate_secret_fields(upserts)?;
        for key in removes {
            validate_secret_field_key(key)?;
            if upserts.iter().any(|f| f.field_key.as_str() == key.as_str()) {
                return Err(ApiError::validation("同一字段不能同时新增和删除"));
            }
        }
        for field in upserts {
            upsert_secret_field(conn, &item_id, field, &vault_id, &dek)?;
            changed_keys.push(field.field_key.clone());
            secret_changed = true;
        }
        for key in removes {
            let deleted = conn.execute(
                "DELETE FROM credential_secret_fields WHERE item_id = ?1 AND field_key = ?2",
                params![item_id, key],
            )?;
            if deleted > 0 {
                changed_keys.push(key.clone());
                secret_changed = true;
            }
        }
        if !metadata_changed && !secret_changed {
            return Ok(item_id.clone());
        }
        let updated = conn.execute(
            "UPDATE items SET updated_at = ?1, version = version + 1
             WHERE id = ?2 AND version = ?3 AND deleted_at IS NULL",
            params![now_iso(), item_id, req.expected_version],
        )?;
        if updated == 0 {
            return Err(ApiError::version_conflict());
        }
        let action = if secret_changed {
            CredentialChangeAction::SecretsUpdated
        } else {
            CredentialChangeAction::MetadataUpdated
        };
        repo::insert_credential_change_log(conn, &item_id, action, &changed_keys)?;
        repo::refresh_search_index(conn, &item_id)?;
        Ok(item_id.clone())
    })?;
    core.emit_item_changed(&item_id, ItemType::Credential);
    core.with_conn(|conn| credential_detail_by_conn(conn, &item_id))
}

pub fn credential_complete_draft(
    core: &AppCore,
    req: CredentialCompleteDraftRequest,
) -> ApiResult<CredentialDetailDto> {
    core.require_unlocked()?;
    let item_id = req.item_id.clone();
    validate_uuid(&item_id, "凭据")?;
    let (vault_id, dek) = active_vault_key(core)?;
    core.with_tx(|conn| {
        let item = repo::get_active_item(conn, &item_id)?;
        if item.item_type != ItemType::Credential {
            return Err(ApiError::not_found("未找到对应凭据"));
        }
        if item.version != req.expected_version {
            return Err(ApiError::version_conflict());
        }
        let row = get_credential_row(conn, &item_id)?
            .ok_or_else(|| ApiError::not_found("未找到对应凭据"))?;
        if row.status != CredentialStatus::DraftPendingCompletion {
            return Err(ApiError::conflict("该凭据不是待补全草稿"));
        }
        validate_secret_fields(&req.fields)?;
        let mut changed_keys: Vec<String> = Vec::new();
        if let Some(title) = &req.title {
            validate_required_text(title, "服务名称", 300)?;
            conn.execute(
                "UPDATE items SET title = ?1 WHERE id = ?2",
                params![title.trim(), item_id],
            )?;
            changed_keys.push("title".to_string());
        }
        if let Some(kind) = req.credential_kind {
            conn.execute(
                "UPDATE credentials SET credential_kind = ?1 WHERE item_id = ?2",
                params![kind.as_str(), item_id],
            )?;
            changed_keys.push("credential_kind".to_string());
        }
        if let Some(login_url) = &req.login_url {
            let normalized = match login_url {
                Some(v) if !v.trim().is_empty() => {
                    validate_url(v.trim(), "登录网址")?;
                    Some(v.trim().to_string())
                }
                _ => None,
            };
            conn.execute(
                "UPDATE credentials SET login_url = ?1 WHERE item_id = ?2",
                params![normalized, item_id],
            )?;
            changed_keys.push("login_url".to_string());
        }
        if let Some(username) = &req.username {
            let normalized = username
                .as_ref()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if let Some(u) = normalized.as_deref() {
                validate_optional_text(u, "用户名", 200)?;
            }
            conn.execute(
                "UPDATE credentials SET username = ?1 WHERE item_id = ?2",
                params![normalized, item_id],
            )?;
            changed_keys.push("username".to_string());
        }
        if let Some(email) = &req.email {
            let normalized = email
                .as_ref()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if let Some(e) = normalized.as_deref() {
                validate_optional_text(e, "邮箱", 254)?;
            }
            conn.execute(
                "UPDATE credentials SET email = ?1 WHERE item_id = ?2",
                params![normalized, item_id],
            )?;
            changed_keys.push("email".to_string());
        }
        if let Some(notes) = &req.private_notes {
            validate_body(notes, "私人备注", 32 * 1024)?;
            conn.execute(
                "UPDATE credentials SET private_notes = ?1 WHERE item_id = ?2",
                params![notes, item_id],
            )?;
            changed_keys.push("private_notes".to_string());
        }
        if let Some(folder) = &req.folder_id {
            if let Some(id) = folder {
                repo::validate_folder_for_item(conn, Some(id.as_str()), FolderScope::Vault)?;
            }
            conn.execute(
                "UPDATE items SET folder_id = ?1 WHERE id = ?2",
                params![folder, item_id],
            )?;
            changed_keys.push("folder_id".to_string());
        }
        if let Some(tag_ids) = &req.tag_ids {
            repo::set_item_tags(conn, &item_id, tag_ids, FolderScope::Vault)?;
            changed_keys.push("tag_ids".to_string());
        }
        if let Some(favorite) = req.favorite {
            conn.execute(
                "UPDATE items SET favorite = ?1 WHERE id = ?2",
                params![if favorite { 1 } else { 0 }, item_id],
            )?;
            changed_keys.push("favorite".to_string());
        }
        for field in &req.fields {
            upsert_secret_field(conn, &item_id, field, &vault_id, &dek)?;
            changed_keys.push(field.field_key.clone());
        }
        conn.execute(
            "UPDATE credentials SET status = 'confirmed', confirmed_at = ?1 WHERE item_id = ?2",
            params![now_iso(), item_id],
        )?;
        let updated = conn.execute(
            "UPDATE items SET updated_at = ?1, version = version + 1
             WHERE id = ?2 AND version = ?3 AND deleted_at IS NULL",
            params![now_iso(), item_id, req.expected_version],
        )?;
        if updated == 0 {
            return Err(ApiError::version_conflict());
        }
        repo::insert_credential_change_log(
            conn,
            &item_id,
            CredentialChangeAction::DraftCompleted,
            &changed_keys,
        )?;
        repo::refresh_search_index(conn, &item_id)?;
        Ok(())
    })?;
    core.emit(
        "inbox_changed",
        serde_json::json!({ "kind": "credential_draft" }),
    );
    core.emit_item_changed(&item_id, ItemType::Credential);
    core.with_conn(|conn| credential_detail_by_conn(conn, &item_id))
}

pub fn credential_cancel_draft(core: &AppCore, req: ItemIdRequest) -> ApiResult<CancelDraftResponse> {
    core.require_unlocked()?;
    validate_uuid(&req.item_id, "凭据")?;
    core.with_tx(|conn| {
        let item = repo::get_active_item(conn, &req.item_id)?;
        if item.item_type != ItemType::Credential {
            return Err(ApiError::not_found("未找到对应凭据"));
        }
        let row = get_credential_row(conn, &req.item_id)?
            .ok_or_else(|| ApiError::not_found("未找到对应凭据"))?;
        if row.status != CredentialStatus::DraftPendingCompletion {
            return Err(ApiError::conflict("只能取消待补全的账号草稿"));
        }
        conn.execute("DELETE FROM items WHERE id = ?1", params![req.item_id])?;
        Ok(())
    })?;
    core.emit(
        "inbox_changed",
        serde_json::json!({ "kind": "credential_draft" }),
    );
    Ok(CancelDraftResponse {
        item_id: req.item_id,
        cancelled: true,
    })
}

fn decrypt_field(core: &AppCore, item_id: &str, field_key: &str) -> ApiResult<String> {
    core.require_unlocked()?;
    validate_uuid(item_id, "凭据")?;
    validate_secret_field_key(field_key)?;
    let (vault_id, dek) = active_vault_key(core)?;
    core.with_conn(|conn| {
        let item = repo::get_active_item(conn, item_id)?;
        if item.item_type != ItemType::Credential {
            return Err(ApiError::not_found("未找到对应凭据"));
        }
        let row: Option<(Vec<u8>, Vec<u8>, i64)> = conn
            .query_row(
                "SELECT ciphertext, nonce, key_version FROM credential_secret_fields
                 WHERE item_id = ?1 AND field_key = ?2",
                params![item_id, field_key],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let (ciphertext, nonce, key_version) = row.ok_or_else(|| ApiError::not_found("未找到对应秘密字段"))?;
        let aad = field_aad(&vault_id, item_id, field_key, key_version);
        let plain = aead_decrypt(&dek, &nonce, &ciphertext, &aad)
            .map_err(|_| ApiError::from_code("VAULT_INTEGRITY_ERROR"))?;
        String::from_utf8(plain).map_err(|_| ApiError::from_code("VAULT_INTEGRITY_ERROR"))
    })
}

pub fn credential_reveal_field(
    core: &AppCore,
    req: CredentialRevealFieldRequest,
) -> ApiResult<RevealFieldResponse> {
    let value = decrypt_field(core, &req.item_id, &req.field_key)?;
    Ok(RevealFieldResponse {
        item_id: req.item_id,
        field_key: req.field_key,
        value,
    })
}

pub fn credential_copy_field(
    core: &AppCore,
    req: CredentialCopyFieldRequest,
) -> ApiResult<CopyFieldResponse> {
    let value = decrypt_field(core, &req.item_id, &req.field_key)?;
    let generation = {
        let mut last = core.clipboard_last.lock().map_err(|_| ApiError::internal())?;
        security::clipboard_set(&value)?;
        let generation = core.clipboard_generation.fetch_add(1, Ordering::SeqCst) + 1;
        *last = Some(ClipboardEntry {
            generation,
            secret: Zeroizing::new(value.clone()),
        });
        generation
    };
    let generation_state = core.clipboard_generation.clone();
    let last_state = core.clipboard_last.clone();
    let secret_copy = value.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(30));
        let current_generation = generation_state.load(Ordering::SeqCst);
        let current_clipboard = security::clipboard_get();
        if security::clipboard_timer_should_clear(
            generation,
            current_generation,
            current_clipboard.as_deref(),
            &secret_copy,
        ) {
            security::clipboard_clear_now();
        }
        if let Ok(mut guard) = last_state.lock() {
            if guard.as_ref().map(|entry| entry.generation) == Some(generation) {
                *guard = None;
            }
        }
    });
    let clears_at = (chrono::Utc::now() + chrono::Duration::seconds(30))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    Ok(CopyFieldResponse {
        copied: true,
        clear_after_seconds: 30,
        clears_at,
    })
}

pub fn credential_delete(core: &AppCore, req: CredentialDeleteRequest) -> ApiResult<DeleteItemResponse> {
    core.require_unlocked()?;
    validate_uuid(&req.item_id, "凭据")?;
    let deleted_at = core.with_tx(|conn| {
        let item = repo::get_active_item(conn, &req.item_id)?;
        if item.item_type != ItemType::Credential {
            return Err(ApiError::not_found("未找到对应凭据"));
        }
        repo::soft_delete_item(conn, &req.item_id, req.expected_version)
    })?;
    core.emit_item_changed(&req.item_id, ItemType::Credential);
    Ok(DeleteItemResponse {
        item_id: req.item_id,
        deleted_at,
    })
}

pub fn credential_history(
    core: &AppCore,
    req: ItemIdRequest,
) -> ApiResult<CredentialHistoryResponse> {
    core.require_unlocked()?;
    validate_uuid(&req.item_id, "凭据")?;
    core.with_conn(|conn| {
        let item = repo::get_item(conn, &req.item_id)?;
        if item.item_type != ItemType::Credential {
            return Err(ApiError::not_found("未找到对应凭据"));
        }
        let entries = repo::list_credential_change_log(conn, &req.item_id)?;
        Ok(CredentialHistoryResponse { entries })
    })
}

pub fn password_generate(req: PasswordGenerateRequest) -> ApiResult<PasswordGenerateResponse> {
    let length = req.length as usize;
    let value = security::generate_password(
        length,
        req.include_uppercase,
        req.include_lowercase,
        req.include_digits,
        req.include_symbols,
        req.exclude_ambiguous.unwrap_or(false),
    )?;
    Ok(PasswordGenerateResponse {
        value,
        length: req.length,
    })
}

pub fn inbox_list(core: &AppCore) -> ApiResult<InboxResponse> {
    let unlocked = core.is_unlocked();
    let software_drafts = core.with_conn(|conn| crate::service::software::list_software_drafts(conn))?;
    if unlocked {
        let credential_drafts = core.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT i.id, i.title, c.credential_kind, c.login_url, c.username, i.created_at, i.updated_at
                 FROM items i JOIN credentials c ON c.item_id = i.id
                 WHERE i.item_type = 'credential' AND c.status = 'draft_pending_completion'
                   AND i.deleted_at IS NULL ORDER BY i.created_at DESC",
            )?;
            let rows = stmt.query_map([], |row| {
                let kind: String = row.get(2)?;
                Ok(CredentialDraftSummaryDto {
                    item_id: row.get(0)?,
                    service_name: row.get(1)?,
                    credential_kind: CredentialKind::parse(&kind).unwrap_or(CredentialKind::Other),
                    login_url: row.get(3)?,
                    username: row.get(4)?,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            })?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })?;
        Ok(InboxResponse {
            software_drafts,
            credential_drafts_locked: false,
            credential_drafts,
        })
    } else {
        let any = core.with_conn(|conn| {
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM items i JOIN credentials c ON c.item_id = i.id
                 WHERE i.item_type = 'credential' AND c.status = 'draft_pending_completion'
                   AND i.deleted_at IS NULL",
                [],
                |row| row.get(0),
            )?;
            Ok(count > 0)
        })?;
        Ok(InboxResponse {
            software_drafts,
            credential_drafts_locked: any,
            credential_drafts: Vec::new(),
        })
    }
}

pub fn draft_list(core: &AppCore, req: DraftListRequest) -> ApiResult<DraftListResponse> {
    match req.kind {
        DraftKind::Software => core.with_conn(|conn| {
            let drafts = crate::service::software::list_software_drafts(conn)?;
            let items: Vec<DraftSummaryDto> = drafts
                .into_iter()
                .map(|s| DraftSummaryDto {
                    id: s.id,
                    kind: DraftKind::Software,
                    name: s.name,
                    source: s.source_kind,
                    created_at: s.created_at,
                    service_name: None,
                    username: None,
                    website: s.website,
                    status: Some(s.status),
                })
                .collect();
            let has_drafts = !items.is_empty();
            Ok(DraftListResponse {
                has_drafts,
                locked: Some(false),
                items: Some(items),
            })
        }),
        DraftKind::Credential => {
            if !core.is_unlocked() {
                let exists = core.with_conn(|conn| {
                    let count: i64 = conn.query_row(
                        "SELECT COUNT(*) FROM items i JOIN credentials c ON c.item_id = i.id
                         WHERE i.item_type = 'credential'
                           AND c.status = 'draft_pending_completion'
                           AND i.deleted_at IS NULL",
                        [],
                        |row| row.get(0),
                    )?;
                    Ok(count > 0)
                })?;
                return Ok(DraftListResponse {
                    has_drafts: exists,
                    locked: None,
                    items: None,
                });
            }
            core.with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT i.id, i.title, i.source_kind, i.created_at, c.username, c.login_url
                     FROM items i JOIN credentials c ON c.item_id = i.id
                     WHERE i.item_type = 'credential'
                       AND c.status = 'draft_pending_completion'
                       AND i.deleted_at IS NULL
                     ORDER BY i.created_at DESC",
                )?;
                let rows = stmt.query_map([], |row| {
                    let source_s: String = row.get(2)?;
                    Ok(DraftSummaryDto {
                        id: row.get(0)?,
                        kind: DraftKind::Credential,
                        name: row.get(1)?,
                        source: SourceKind::parse(&source_s).unwrap_or(SourceKind::Mcp),
                        created_at: row.get(3)?,
                        service_name: row.get(1)?,
                        username: row.get(4)?,
                        website: row.get(5)?,
                        status: None,
                    })
                })?;
                let mut items = Vec::new();
                for row in rows {
                    items.push(row?);
                }
                let has_drafts = !items.is_empty();
                Ok(DraftListResponse {
                    has_drafts,
                    locked: Some(false),
                    items: Some(items),
                })
            })
        }
    }
}
