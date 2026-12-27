use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::repo;
use crate::service::sync_attachments_sensitivity;
use crate::state::AppCore;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};

fn software_row_json(text: &str) -> Vec<String> {
    serde_json::from_str(text).unwrap_or_default()
}

pub fn validate_software_name(name: &str) -> ApiResult<()> {
    validate_required_text(name, "软件名称", 200)
}

fn validate_platforms(platforms: &[String]) -> ApiResult<()> {
    if platforms.len() > 20 {
        return Err(ApiError::validation("支持平台数量超过限制"));
    }
    for p in platforms {
        validate_required_text(p, "支持平台", 40)?;
    }
    Ok(())
}

fn validate_rating(rating: Option<i64>) -> ApiResult<()> {
    if let Some(r) = rating {
        if !(1..=5).contains(&r) {
            return Err(ApiError::validation("评分必须在 1 到 5 之间"));
        }
    }
    Ok(())
}

pub fn normalize_optional_url(value: Option<&str>, label: &str) -> ApiResult<Option<String>> {
    match value {
        Some(v) if !v.trim().is_empty() => {
            validate_url(v.trim(), label)?;
            Ok(Some(v.trim().to_string()))
        }
        _ => Ok(None),
    }
}

pub fn duplicate_candidates_for(
    conn: &Connection,
    name: &str,
    website: Option<&str>,
    exclude_id: Option<&str>,
    only_folders: Option<&[String]>,
    allow_private: bool,
) -> ApiResult<Vec<DuplicateCandidateDto>> {
    let norm_name = normalize_name(name);
    let norm_site = website.and_then(normalize_url);
    if norm_name.is_empty() && norm_site.is_none() {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(
        "SELECT i.id, i.title, s.website, s.is_draft, i.folder_id, i.sensitivity
         FROM software s JOIN items i ON i.id = s.item_id
         WHERE i.deleted_at IS NULL ORDER BY i.updated_at DESC LIMIT 500",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, i64>(3)? != 0,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, Option<String>>(5)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, title, website_value, is_draft, folder_id, sensitivity) = row?;
        if exclude_id == Some(id.as_str()) {
            continue;
        }
        if let Some(allowed) = only_folders {
            let ok = folder_id
                .as_deref()
                .map(|f| allowed.iter().any(|a| a == f))
                .unwrap_or(false);
            if !ok {
                continue;
            }
            if sensitivity.as_deref() == Some("private") && !allow_private {
                continue;
            }
        }
        let name_match = !norm_name.is_empty() && normalize_name(&title) == norm_name;
        let site_match = norm_site.is_some()
            && website_value
                .as_deref()
                .and_then(normalize_url)
                .map(|s| Some(&s) == norm_site.as_ref())
                .unwrap_or(false);
        if name_match || site_match {
            let reason = if name_match && site_match {
                "name_and_website"
            } else if name_match {
                "name"
            } else {
                "website"
            };
            out.push(DuplicateCandidateDto {
                item_id: id,
                name: title,
                website: website_value,
                reason: reason.to_string(),
                is_draft,
            });
        }
    }
    Ok(out)
}

pub fn software_check_duplicates(
    core: &AppCore,
    req: SoftwareCheckDuplicatesRequest,
) -> ApiResult<DuplicateCheckResponse> {
    validate_software_name(&req.name)?;
    if let Some(website) = req.website.as_deref() {
        if !website.trim().is_empty() {
            validate_url(website.trim(), "官网")?;
        }
    }
    let candidates = core.with_conn(|conn| {
        duplicate_candidates_for(
            conn,
            &req.name,
            req.website.as_deref(),
            req.exclude_item_id.as_deref(),
            None,
            true,
        )
    })?;
    Ok(DuplicateCheckResponse { candidates })
}

pub fn create_software_tx(
    conn: &Connection,
    req: &SoftwareCreateRequest,
    source: SourceKind,
    source_connection_id: Option<&str>,
    force_draft: Option<bool>,
) -> ApiResult<String> {
    validate_software_name(&req.name)?;
    let website = normalize_optional_url(req.website.as_deref(), "官网")?;
    let download_url = normalize_optional_url(req.download_url.as_deref(), "下载地址")?;
    validate_platforms(&req.platforms)?;
    if let Some(category) = &req.category {
        if char_count(category) > 100 {
            return Err(ApiError::validation("分类超过长度限制"));
        }
    }
    validate_rating(req.rating)?;
    for (label, text) in [
        ("用途", req.purpose.as_deref()),
        ("优点", req.pros.as_deref()),
        ("缺点", req.cons.as_deref()),
        ("备注", req.notes.as_deref()),
    ] {
        if let Some(t) = text {
            validate_body(t, label, 32 * 1024)?;
        }
    }
    validate_sensitivity_for_note_or_software(req.sensitivity)?;
    repo::validate_folder_for_item(conn, req.folder_id.as_deref(), FolderScope::Workspace)?;
    let title = req.name.trim().to_string();
    let item_id = new_id();
    let is_draft = force_draft.unwrap_or_else(|| req.save_as_draft.unwrap_or(false));
    repo::insert_item(
        conn,
        &repo::NewItem {
            id: &item_id,
            item_type: ItemType::Software,
            title: &title,
            folder_id: req.folder_id.as_deref(),
            sensitivity: req.sensitivity,
            source_kind: source,
            source_connection_id,
            favorite: req.favorite.unwrap_or(false),
            pinned: false,
        },
    )?;
    let status = req.status.unwrap_or(SoftwareStatus::WantToTry);
    let platforms_json = serde_json::to_string(&req.platforms).unwrap_or_else(|_| "[]".to_string());
    conn.execute(
        "INSERT INTO software(item_id, software_kind, website, download_url, platforms_json,
         category, status, rating, purpose, pros, cons, notes, is_draft)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            item_id,
            req.software_kind.as_str(),
            website,
            download_url,
            platforms_json,
            req.category,
            status.as_str(),
            req.rating,
            req.purpose.clone().unwrap_or_default(),
            req.pros.clone().unwrap_or_default(),
            req.cons.clone().unwrap_or_default(),
            req.notes.clone().unwrap_or_default(),
            if is_draft { 1 } else { 0 }
        ],
    )?;
    repo::set_item_tags(conn, &item_id, &req.tag_ids, FolderScope::Workspace)?;
    repo::refresh_search_index(conn, &item_id)?;
    Ok(item_id)
}

pub fn software_detail_by_conn(
    conn: &Connection,
    item_id: &str,
    unlocked: bool,
) -> ApiResult<SoftwareDetailDto> {
    let item = repo::get_item(conn, item_id)?;
    if item.item_type != ItemType::Software {
        return Err(ApiError::not_found("未找到对应软件"));
    }
    let row = conn
        .query_row(
            "SELECT software_kind, website, download_url, platforms_json, category, status,
                    rating, purpose, pros, cons, notes, is_draft
             FROM software WHERE item_id = ?1",
            params![item_id],
            |row| {
                let kind: String = row.get(0)?;
                let status: String = row.get(5)?;
                Ok((
                    SoftwareKind::parse(&kind).unwrap_or(SoftwareKind::Desktop),
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    SoftwareStatus::parse(&status).unwrap_or(SoftwareStatus::WantToTry),
                    row.get::<_, Option<i64>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, String>(10)?,
                    row.get::<_, i64>(11)? != 0,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| ApiError::not_found("未找到对应软件"))?;
    let effective = repo::effective_sensitivity(conn, &item)?;
    let tags = repo::list_tags_for_item(conn, item_id)?;
    let attachments = repo::list_attachments(conn, item_id)?;
    let all_links = repo::list_links(conn, item_id)?;
    let mut links = Vec::new();
    let mut credential_links = Vec::new();
    let mut has_locked_credential_links = false;
    for link in all_links {
        if link.relation == LinkRelation::RelatedCredential {
            let other_id = if link.from_item_id == item_id {
                link.to_item_id.clone()
            } else {
                link.from_item_id.clone()
            };
            if !unlocked {
                has_locked_credential_links = true;
                continue;
            }
            links.push(link);
            if let Ok(other) = repo::get_item(conn, &other_id) {
                if other.item_type == ItemType::Credential && other.deleted_at.is_none() {
                    if let Some((kind_s, username, login_url)) = conn
                        .query_row(
                            "SELECT credential_kind, username, login_url FROM credentials WHERE item_id = ?1",
                            params![other_id],
                            |row| {
                                Ok((
                                    row.get::<_, String>(0)?,
                                    row.get::<_, Option<String>>(1)?,
                                    row.get::<_, Option<String>>(2)?,
                                ))
                            },
                        )
                        .optional()?
                    {
                        credential_links.push(CredentialLinkDto {
                            item_id: other.id.clone(),
                            service_name: other.title.clone(),
                            username,
                            login_url,
                            credential_kind: CredentialKind::parse(&kind_s)
                                .unwrap_or(CredentialKind::Other),
                        });
                    }
                }
            }
        } else {
            links.push(link);
        }
    }
    Ok(SoftwareDetailDto {
        id: item.id,
        name: item.title,
        software_kind: row.0,
        website: row.1,
        download_url: row.2,
        platforms: software_row_json(&row.3),
        category: row.4,
        status: row.5,
        rating: row.6,
        purpose: row.7,
        pros: row.8,
        cons: row.9,
        notes: row.10,
        folder_id: item.folder_id,
        explicit_sensitivity: item.sensitivity,
        effective_sensitivity: effective,
        favorite: item.favorite,
        pinned: item.pinned,
        archived: item.archived_at.is_some(),
        is_draft: row.11,
        source_kind: item.source_kind,
        source_connection_id: item.source_connection_id,
        ai_modified: item.ai_modified,
        created_at: item.created_at,
        updated_at: item.updated_at,
        version: item.version,
        tags,
        links,
        linked_credentials: LinkedCredentialsDto {
            locked: has_locked_credential_links && !unlocked,
            items: credential_links,
        },
        attachments,
    })
}

pub fn software_get(core: &AppCore, req: ItemIdRequest) -> ApiResult<SoftwareDetailDto> {
    validate_uuid(&req.item_id, "软件")?;
    let unlocked = core.is_unlocked();
    core.with_conn(|conn| software_detail_by_conn(conn, &req.item_id, unlocked))
}

pub fn software_create(core: &AppCore, req: SoftwareCreateRequest) -> ApiResult<SoftwareCreateResponse> {
    let item_id = core.with_tx(|conn| {
        create_software_tx(conn, &req, SourceKind::User, None, None)
    })?;
    let duplicates = core.with_conn(|conn| {
        duplicate_candidates_for(
            conn,
            &req.name,
            req.website.as_deref(),
            Some(item_id.as_str()),
            None,
            true,
        )
    })?;
    let is_draft = core.with_conn(|conn| {
        let value: i64 = conn.query_row(
            "SELECT is_draft FROM software WHERE item_id = ?1",
            params![item_id],
            |row| row.get::<_, i64>(0),
        )?;
        Ok(value != 0)
    })?;
    core.emit_item_changed(&item_id, ItemType::Software);
    if is_draft {
        core.emit(
            "inbox_changed",
            serde_json::json!({ "kind": "software_draft" }),
        );
    }
    let unlocked = core.is_unlocked();
    let item = core.with_conn(|conn| software_detail_by_conn(conn, &item_id, unlocked))?;
    Ok(SoftwareCreateResponse {
        item,
        duplicate_candidates: duplicates,
    })
}

pub fn software_update(core: &AppCore, req: SoftwareUpdateRequest) -> ApiResult<SoftwareDetailDto> {
    validate_uuid(&req.item_id, "软件")?;
    if let Some(name) = &req.name {
        validate_software_name(name)?;
    }
    if let Some(Some(site)) = &req.website {
        normalize_optional_url(Some(site.as_str()), "官网")?;
    }
    if let Some(Some(url)) = &req.download_url {
        normalize_optional_url(Some(url.as_str()), "下载地址")?;
    }
    if let Some(platforms) = &req.platforms {
        validate_platforms(platforms)?;
    }
    if let Some(Some(rating)) = req.rating {
        validate_rating(Some(rating))?;
    }
    if let Some(Some(s)) = req.sensitivity {
        validate_sensitivity_for_note_or_software(Some(s))?;
    }
    for (label, text) in [
        ("用途", req.purpose.as_deref()),
        ("优点", req.pros.as_deref()),
        ("缺点", req.cons.as_deref()),
        ("备注", req.notes.as_deref()),
    ] {
        if let Some(t) = text {
            validate_body(t, label, 32 * 1024)?;
        }
    }
    let item_id = core.with_tx(|conn| {
        let item = repo::get_active_item(conn, &req.item_id)?;
        if item.item_type != ItemType::Software {
            return Err(ApiError::not_found("未找到对应软件"));
        }
        if item.version != req.expected_version {
            return Err(ApiError::version_conflict());
        }
        let mut changed = false;
        if let Some(name) = &req.name {
            let trimmed = name.trim().to_string();
            if trimmed != item.title {
                conn.execute(
                    "UPDATE items SET title = ?1 WHERE id = ?2",
                    params![trimmed, req.item_id],
                )?;
                changed = true;
            }
        }
        if let Some(kind) = req.software_kind {
            conn.execute(
                "UPDATE software SET software_kind = ?1 WHERE item_id = ?2",
                params![kind.as_str(), req.item_id],
            )?;
            changed = true;
        }
        if let Some(website) = &req.website {
            let normalized = normalize_optional_url(website.as_deref(), "官网")?;
            conn.execute(
                "UPDATE software SET website = ?1 WHERE item_id = ?2",
                params![normalized, req.item_id],
            )?;
            changed = true;
        }
        if let Some(download) = &req.download_url {
            let normalized = normalize_optional_url(download.as_deref(), "下载地址")?;
            conn.execute(
                "UPDATE software SET download_url = ?1 WHERE item_id = ?2",
                params![normalized, req.item_id],
            )?;
            changed = true;
        }
        if let Some(platforms) = &req.platforms {
            let json = serde_json::to_string(platforms).unwrap_or_else(|_| "[]".to_string());
            conn.execute(
                "UPDATE software SET platforms_json = ?1 WHERE item_id = ?2",
                params![json, req.item_id],
            )?;
            changed = true;
        }
        if let Some(category) = &req.category {
            if let Some(c) = category {
                if char_count(c) > 100 {
                    return Err(ApiError::validation("分类超过长度限制"));
                }
            }
            conn.execute(
                "UPDATE software SET category = ?1 WHERE item_id = ?2",
                params![category, req.item_id],
            )?;
            changed = true;
        }
        if let Some(status) = req.status {
            conn.execute(
                "UPDATE software SET status = ?1 WHERE item_id = ?2",
                params![status.as_str(), req.item_id],
            )?;
            changed = true;
        }
        if let Some(rating) = req.rating {
            conn.execute(
                "UPDATE software SET rating = ?1 WHERE item_id = ?2",
                params![rating, req.item_id],
            )?;
            changed = true;
        }
        if let Some(purpose) = &req.purpose {
            conn.execute(
                "UPDATE software SET purpose = ?1 WHERE item_id = ?2",
                params![purpose, req.item_id],
            )?;
            changed = true;
        }
        if let Some(pros) = &req.pros {
            conn.execute(
                "UPDATE software SET pros = ?1 WHERE item_id = ?2",
                params![pros, req.item_id],
            )?;
            changed = true;
        }
        if let Some(cons) = &req.cons {
            conn.execute(
                "UPDATE software SET cons = ?1 WHERE item_id = ?2",
                params![cons, req.item_id],
            )?;
            changed = true;
        }
        if let Some(notes) = &req.notes {
            conn.execute(
                "UPDATE software SET notes = ?1 WHERE item_id = ?2",
                params![notes, req.item_id],
            )?;
            changed = true;
        }
        if let Some(folder) = &req.folder_id {
            if let Some(id) = folder {
                repo::validate_folder_for_item(conn, Some(id.as_str()), FolderScope::Workspace)?;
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
                params![if archived { Some(now_iso()) } else { None }, req.item_id],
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
    core.emit_item_changed(&item_id, ItemType::Software);
    let unlocked = core.is_unlocked();
    core.with_conn(|conn| software_detail_by_conn(conn, &item_id, unlocked))
}

pub fn software_delete(core: &AppCore, req: SoftwareDeleteRequest) -> ApiResult<DeleteItemResponse> {
    validate_uuid(&req.item_id, "软件")?;
    let deleted_at = core.with_tx(|conn| {
        let item = repo::get_active_item(conn, &req.item_id)?;
        if item.item_type != ItemType::Software {
            return Err(ApiError::not_found("未找到对应软件"));
        }
        repo::soft_delete_item(conn, &req.item_id, req.expected_version)
    })?;
    core.emit_item_changed(&req.item_id, ItemType::Software);
    Ok(DeleteItemResponse {
        item_id: req.item_id,
        deleted_at,
    })
}

pub fn software_confirm_draft(
    core: &AppCore,
    req: SoftwareConfirmDraftRequest,
) -> ApiResult<SoftwareDetailDto> {
    validate_uuid(&req.item_id, "软件")?;
    core.with_tx(|conn| {
        let item = repo::get_active_item(conn, &req.item_id)?;
        if item.item_type != ItemType::Software {
            return Err(ApiError::not_found("未找到对应软件"));
        }
        if item.version != req.expected_version {
            return Err(ApiError::version_conflict());
        }
        let is_draft: i64 = conn.query_row(
            "SELECT is_draft FROM software WHERE item_id = ?1",
            params![req.item_id],
            |row| row.get(0),
        )?;
        if is_draft == 0 {
            return Err(ApiError::conflict("该软件条目不是草稿"));
        }
        conn.execute(
            "UPDATE software SET is_draft = 0 WHERE item_id = ?1",
            params![req.item_id],
        )?;
        let updated = conn.execute(
            "UPDATE items SET updated_at = ?1, version = version + 1
             WHERE id = ?2 AND version = ?3 AND deleted_at IS NULL",
            params![now_iso(), req.item_id, req.expected_version],
        )?;
        if updated == 0 {
            return Err(ApiError::version_conflict());
        }
        repo::refresh_search_index(conn, &req.item_id)?;
        Ok(())
    })?;
    core.emit(
        "inbox_changed",
        serde_json::json!({ "kind": "software_draft" }),
    );
    core.emit_item_changed(&req.item_id, ItemType::Software);
    let unlocked = core.is_unlocked();
    core.with_conn(|conn| software_detail_by_conn(conn, &req.item_id, unlocked))
}

pub fn software_cancel_draft(core: &AppCore, req: ItemIdRequest) -> ApiResult<CancelDraftResponse> {
    validate_uuid(&req.item_id, "软件")?;
    core.with_tx(|conn| {
        let item = repo::get_active_item(conn, &req.item_id)?;
        if item.item_type != ItemType::Software {
            return Err(ApiError::not_found("未找到对应软件"));
        }
        let is_draft: i64 = conn.query_row(
            "SELECT is_draft FROM software WHERE item_id = ?1",
            params![req.item_id],
            |row| row.get(0),
        )?;
        if is_draft == 0 {
            return Err(ApiError::conflict("该软件条目不是草稿"));
        }
        conn.execute("DELETE FROM items WHERE id = ?1", params![req.item_id])?;
        Ok(())
    })?;
    core.emit(
        "inbox_changed",
        serde_json::json!({ "kind": "software_draft" }),
    );
    Ok(CancelDraftResponse {
        item_id: req.item_id,
        cancelled: true,
    })
}

fn validate_link_pair(
    from_type: ItemType,
    to_type: ItemType,
    relation: LinkRelation,
) -> ApiResult<()> {
    let ok = match relation {
        LinkRelation::RelatedNote => {
            (from_type == ItemType::Software && to_type == ItemType::Note)
                || (from_type == ItemType::Note && to_type == ItemType::Note)
        }
        LinkRelation::RelatedSoftware => {
            (from_type == ItemType::Note && to_type == ItemType::Software)
                || (from_type == ItemType::Software && to_type == ItemType::Software)
        }
        LinkRelation::RelatedCredential => {
            (from_type == ItemType::Software && to_type == ItemType::Credential)
                || (from_type == ItemType::Note && to_type == ItemType::Credential)
        }
    };
    if !ok {
        return Err(ApiError::validation("关联类型与条目类型不匹配"));
    }
    Ok(())
}

pub fn item_link_add(core: &AppCore, req: ItemLinkAddRequest) -> ApiResult<LinkDto> {
    validate_uuid(&req.from_item_id, "来源条目")?;
    validate_uuid(&req.to_item_id, "目标条目")?;
    if req.from_item_id == req.to_item_id {
        return Err(ApiError::validation("条目不能关联自身"));
    }
    let (link, from_type) = core.with_tx(|conn| {
        let from = repo::get_active_item(conn, &req.from_item_id)?;
        let to = repo::get_active_item(conn, &req.to_item_id)?;
        validate_link_pair(from.item_type, to.item_type, req.relation)?;
        if (from.item_type == ItemType::Credential || to.item_type == ItemType::Credential)
            && !core.is_unlocked()
        {
            return Err(ApiError::vault_locked());
        }
        if to.item_type == ItemType::Credential {
            let status: String = conn.query_row(
                "SELECT status FROM credentials WHERE item_id = ?1",
                params![req.to_item_id],
                |row| row.get(0),
            )?;
            if status != CredentialStatus::Confirmed.as_str() {
                return Err(ApiError::conflict("账号草稿补全后才能关联"));
            }
        }
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM links WHERE from_item_id = ?1 AND to_item_id = ?2 AND relation = ?3",
                params![req.from_item_id, req.to_item_id, req.relation.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        if existing.is_some() {
            return Err(ApiError::conflict("关联已存在"));
        }
        let id = new_id();
        let created_at = now_iso();
        conn.execute(
            "INSERT INTO links(id, from_item_id, to_item_id, relation, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                id,
                req.from_item_id,
                req.to_item_id,
                req.relation.as_str(),
                created_at
            ],
        )?;
        Ok((
            LinkDto {
                id,
                from_item_id: req.from_item_id.clone(),
                to_item_id: req.to_item_id.clone(),
                relation: req.relation,
                created_at,
            },
            from.item_type,
        ))
    })?;
    core.emit_item_changed(&req.from_item_id, from_type);
    Ok(link)
}

pub fn item_link_remove(core: &AppCore, req: ItemLinkRemoveRequest) -> ApiResult<LinkRemoveResponse> {
    validate_uuid(&req.link_id, "关联")?;
    core.with_tx(|conn| {
        let row: Option<(String, String, String)> = conn
            .query_row(
                "SELECT from_item_id, to_item_id, relation FROM links WHERE id = ?1",
                params![req.link_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((from_id, to_id, relation)) = row else {
            return Err(ApiError::not_found("未找到对应关联"));
        };
        if relation == LinkRelation::RelatedCredential.as_str() && !core.is_unlocked() {
            return Err(ApiError::vault_locked());
        }
        let _ = (from_id, to_id);
        conn.execute("DELETE FROM links WHERE id = ?1", params![req.link_id])?;
        Ok(())
    })?;
    Ok(LinkRemoveResponse {
        link_id: req.link_id,
        removed: true,
    })
}

pub fn item_link_list(core: &AppCore, req: ItemIdRequest) -> ApiResult<LinkListResponse> {
    validate_uuid(&req.item_id, "条目")?;
    let unlocked = core.is_unlocked();
    core.with_conn(|conn| {
        let item = repo::get_item(conn, &req.item_id)?;
        if item.item_type == ItemType::Credential && !unlocked {
            return Err(ApiError::vault_locked());
        }
        let all = repo::list_links(conn, &req.item_id)?;
        if !unlocked {
            let has_locked = all
                .iter()
                .any(|l| l.relation == LinkRelation::RelatedCredential);
            return Ok(LinkListResponse {
                has_locked,
                links: None,
                credential_links_locked: None,
            });
        }
        Ok(LinkListResponse {
            has_locked: false,
            links: Some(all),
            credential_links_locked: Some(false),
        })
    })
}

pub fn software_list(core: &AppCore, req: SoftwareListRequest) -> ApiResult<SoftwareListResponse> {
    let (limit, offset) = validate_limit_offset(req.limit, req.offset)?;
    if let Some(folder_id) = req.folder_id.as_deref() {
        validate_uuid(folder_id, "文件夹")?;
    }
    if let Some(tag_id) = req.tag_id.as_deref() {
        validate_uuid(tag_id, "标签")?;
    }
    core.with_conn(|conn| {
        let mut where_sql = String::from("i.item_type = 'software' AND i.deleted_at IS NULL");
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
            where_sql.push_str(" AND s.status = ?");
            values.push(rusqlite::types::Value::Text(status.as_str().to_string()));
        }
        if let Some(kind) = req.software_kind {
            where_sql.push_str(" AND s.software_kind = ?");
            values.push(rusqlite::types::Value::Text(kind.as_str().to_string()));
        }
        if let Some(fav) = req.favorite {
            where_sql.push_str(" AND i.favorite = ?");
            values.push(rusqlite::types::Value::Integer(if fav { 1 } else { 0 }));
        }
        if req.include_drafts != Some(true) {
            where_sql.push_str(" AND s.is_draft = 0");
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
        let total: i64 = conn.query_row(
            &format!(
                "SELECT COUNT(*) FROM items i JOIN software s ON s.item_id = i.id WHERE {}",
                where_sql
            ),
            params_from_iter(values.clone()),
            |row| row.get(0),
        )?;
        let sql = format!(
            "SELECT i.id FROM items i JOIN software s ON s.item_id = i.id WHERE {}
             ORDER BY i.pinned DESC, i.updated_at DESC, i.id DESC LIMIT ? OFFSET ?",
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
            items.push(software_summary_by_conn(conn, &id)?);
        }
        Ok(SoftwareListResponse {
            items,
            total,
            limit,
            offset,
        })
    })
}

fn software_summary_by_conn(conn: &Connection, item_id: &str) -> ApiResult<SoftwareSummaryDto> {
    let item = repo::get_item(conn, item_id)?;
    let effective = repo::effective_sensitivity(conn, &item)?;
    let tags = repo::list_tags_for_item(conn, item_id)?;
    let row = conn.query_row(
        "SELECT software_kind, website, category, status, rating, is_draft FROM software WHERE item_id = ?1",
        params![item_id],
        |row| {
            let kind: String = row.get(0)?;
            let status: String = row.get(3)?;
            Ok((
                SoftwareKind::parse(&kind).unwrap_or(SoftwareKind::Desktop),
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                SoftwareStatus::parse(&status).unwrap_or(SoftwareStatus::WantToTry),
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, i64>(5)? != 0,
            ))
        },
    )?;
    Ok(SoftwareSummaryDto {
        id: item.id,
        name: item.title,
        software_kind: row.0,
        website: row.1,
        category: row.2,
        status: row.3,
        rating: row.4,
        folder_id: item.folder_id,
        explicit_sensitivity: item.sensitivity,
        effective_sensitivity: effective,
        favorite: item.favorite,
        archived: item.archived_at.is_some(),
        is_draft: row.5,
        source_kind: item.source_kind,
        created_at: item.created_at,
        updated_at: item.updated_at,
        version: item.version,
        tags,
    })
}

pub fn list_software_drafts(conn: &Connection) -> ApiResult<Vec<SoftwareSummaryDto>> {
    let mut stmt = conn.prepare(
        "SELECT i.id FROM items i JOIN software s ON s.item_id = i.id
         WHERE i.item_type = 'software' AND s.is_draft = 1 AND i.deleted_at IS NULL
         ORDER BY i.created_at DESC",
    )?;
    let ids: Vec<String> = stmt
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::new();
    for id in ids {
        out.push(software_summary_by_conn(conn, &id)?);
    }
    Ok(out)
}
