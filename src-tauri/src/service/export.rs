use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::repo;
use crate::security::sha256_hex;
use crate::state::{
    AppCore, ExportPlan, ExportPlanAttachment, ExportPlanItem,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

fn scope_invalid(message: &str) -> ApiError {
    ApiError::new("EXPORT_SCOPE_INVALID", message, false)
}

fn plan_stale() -> ApiError {
    ApiError::from_code("EXPORT_PLAN_STALE")
}

fn validate_scope_uuid(value: &str, label: &str) -> ApiResult<()> {
    validate_uuid(value, label).map_err(|_| scope_invalid("导出范围中的标识无效"))
}

fn hash_file(path: &Path) -> ApiResult<(String, i64)> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = sha2::Sha256::new();
    use sha2::Digest;
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0i64;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        total += n as i64;
        hasher.update(&buf[..n]);
    }
    Ok((hex::encode(hasher.finalize()), total))
}

fn snapshot_attachments(
    conn: &Connection,
    core: &AppCore,
    item_id: &str,
) -> ApiResult<Vec<ExportPlanAttachment>> {
    let rows = repo::list_attachments(conn, item_id)?;
    let mut out = Vec::new();
    for att in rows {
        if att.sha256.len() < 2 {
            return Err(ApiError::from_code("ATTACHMENT_INTEGRITY_FAILED"));
        }
        let blob = core
            .paths
            .attachments_dir
            .join(&att.sha256[..2])
            .join(&att.sha256);
        if !blob.is_file() {
            return Err(ApiError::from_code("ATTACHMENT_INTEGRITY_FAILED"));
        }
        let (actual_sha, actual_size) = hash_file(&blob)?;
        if actual_sha != att.sha256 || actual_size != att.size_bytes {
            return Err(ApiError::from_code("ATTACHMENT_INTEGRITY_FAILED"));
        }
        out.push(ExportPlanAttachment {
            attachment_id: att.id,
            original_name: att.original_name,
            sha256: att.sha256,
            size_bytes: att.size_bytes,
            content_type: att.content_type,
        });
    }
    Ok(out)
}

fn item_is_draft(conn: &Connection, item: &repo::ItemRow) -> ApiResult<bool> {
    if item.item_type != ItemType::Software {
        return Ok(false);
    }
    let is_draft: i64 = conn
        .query_row(
            "SELECT is_draft FROM software WHERE item_id = ?1",
            params![item.id],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(0);
    Ok(is_draft != 0)
}

fn collect_active_items_in_folder(
    conn: &Connection,
    folder_id: &str,
) -> ApiResult<Vec<repo::ItemRow>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM items
         WHERE deleted_at IS NULL AND folder_id = ?1
           AND item_type IN ('note', 'software')
         ORDER BY updated_at DESC, id DESC",
    )?;
    let ids: Vec<String> = stmt
        .query_map(params![folder_id], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::new();
    for id in ids {
        out.push(repo::get_item(conn, &id)?);
    }
    Ok(out)
}

fn collect_all_active_items(conn: &Connection) -> ApiResult<Vec<repo::ItemRow>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM items
         WHERE deleted_at IS NULL AND item_type IN ('note', 'software')
         ORDER BY updated_at DESC, id DESC",
    )?;
    let ids: Vec<String> = stmt
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::new();
    for id in ids {
        out.push(repo::get_item(conn, &id)?);
    }
    Ok(out)
}

struct PreviewSelection {
    plan_items: Vec<ExportPlanItem>,
    excluded_private: i64,
    excluded_draft: i64,
    excluded_trash: i64,
    excluded_credential: i64,
    total_attachments: i64,
    total_bytes: i64,
}

fn build_selection(
    conn: &Connection,
    core: &AppCore,
    scope: &ExportScopeInput,
    include_private: &[String],
) -> ApiResult<PreviewSelection> {
    let kind = scope.kind.as_str();
    if !matches!(kind, "allOrdinary" | "folder" | "items") {
        return Err(scope_invalid("导出范围类型不受支持"));
    }
    if kind == "allOrdinary" && (scope.folder_id.is_some() || scope.item_ids.is_some()) {
        return Err(scope_invalid("allOrdinary 范围不能附带 folderId 或 itemIds"));
    }
    if kind == "folder" {
        if scope.item_ids.is_some() {
            return Err(scope_invalid("folder 范围不能附带 itemIds"));
        }
        let Some(folder_id) = scope.folder_id.as_deref().filter(|s| !s.trim().is_empty()) else {
            return Err(scope_invalid("folder 范围必须提供 folderId"));
        };
        validate_scope_uuid(folder_id, "文件夹")?;
        let Some(folder) = repo::get_folder_optional(conn, folder_id)? else {
            return Err(scope_invalid("导出文件夹不存在"));
        };
        if folder.scope != FolderScope::Workspace {
            return Err(scope_invalid("不能导出保险库文件夹"));
        }
    }
    if kind == "items" {
        if scope.folder_id.is_some() {
            return Err(scope_invalid("items 范围不能附带 folderId"));
        }
        let Some(ids) = scope.item_ids.as_ref().filter(|v| !v.is_empty()) else {
            return Err(scope_invalid("items 范围必须提供非空 itemIds"));
        };
        for id in ids {
            validate_scope_uuid(id, "条目")?;
        }
    }

    let mut candidates: Vec<repo::ItemRow> = match kind {
        "allOrdinary" => collect_all_active_items(conn)?,
        "folder" => {
            collect_active_items_in_folder(conn, scope.folder_id.as_deref().unwrap_or(""))?
        }
        "items" => {
            let mut ids: Vec<String> = Vec::new();
            for id in scope.item_ids.as_ref().unwrap() {
                if !ids.contains(id) {
                    ids.push(id.clone());
                }
            }
            let mut list = Vec::new();
            for id in &ids {
                let Some(item) = repo::get_item_optional(conn, id)? else {
                    return Err(scope_invalid("所选条目不存在"));
                };
                if item.deleted_at.is_some() || item.item_type == ItemType::Credential {
                    return Err(scope_invalid("所选条目不在可导出范围"));
                }
                if item.item_type != ItemType::Note && item.item_type != ItemType::Software {
                    return Err(scope_invalid("所选条目类型不支持导出"));
                }
                if item_is_draft(conn, &item)? {
                    return Err(scope_invalid("草稿不能作为导出条目"));
                }
                list.push(item);
            }
            list.sort_by(|a, b| {
                b.updated_at
                    .cmp(&a.updated_at)
                    .then_with(|| b.id.cmp(&a.id))
            });
            list
        }
        _ => unreachable!(),
    };

    let candidate_ids: Vec<String> = candidates.iter().map(|i| i.id.clone()).collect();
    for private_id in include_private {
        if !candidate_ids.contains(private_id) {
            return Err(scope_invalid("私人条目不在所选导出范围内"));
        }
    }

    let mut plan_items = Vec::new();
    let mut excluded_private = 0i64;
    let mut excluded_draft = 0i64;
    let mut total_attachments = 0i64;
    let mut total_bytes = 0i64;
    for item in candidates.drain(..) {
        if item_is_draft(conn, &item)? {
            excluded_draft += 1;
            continue;
        }
        let effective = repo::effective_sensitivity(conn, &item)?;
        if effective == Sensitivity::Secret {
            excluded_private += 1;
            continue;
        }
        if effective == Sensitivity::Private && !include_private.contains(&item.id) {
            excluded_private += 1;
            continue;
        }
        let attachments = snapshot_attachments(conn, core, &item.id)?;
        let item_bytes: i64 = attachments.iter().map(|a| a.size_bytes).sum();
        total_attachments += attachments.len() as i64;
        total_bytes += item_bytes;
        plan_items.push(ExportPlanItem {
            item_id: item.id.clone(),
            item_type: item.item_type,
            title: item.title.clone(),
            effective_sensitivity: effective,
            included_reason: if effective == Sensitivity::Private {
                "privateSelected".to_string()
            } else {
                "normal".to_string()
            },
            version: item.version,
            attachments,
        });
    }

    let excluded_trash = if kind == "items" {
        0
    } else if kind == "folder" {
        conn.query_row(
            "SELECT COUNT(*) FROM items
             WHERE deleted_at IS NOT NULL AND folder_id = ?1
               AND item_type IN ('note', 'software')",
            params![scope.folder_id],
            |row| row.get(0),
        )?
    } else {
        conn.query_row(
            "SELECT COUNT(*) FROM items
             WHERE deleted_at IS NOT NULL AND item_type IN ('note', 'software')",
            [],
            |row| row.get(0),
        )?
    };
    let excluded_credential = if core.is_unlocked() {
        conn.query_row(
            "SELECT COUNT(*) FROM items
             WHERE deleted_at IS NULL AND item_type = 'credential'",
            [],
            |row| row.get(0),
        )?
    } else {
        0
    };
    Ok(PreviewSelection {
        plan_items,
        excluded_private,
        excluded_draft,
        excluded_trash,
        excluded_credential,
        total_attachments,
        total_bytes,
    })
}

pub fn export_preview(
    core: &AppCore,
    req: ExportPreviewRequest,
) -> ApiResult<ExportPreviewResponse> {
    let mut include_private: Vec<String> = Vec::new();
    for id in &req.include_private_item_ids {
        validate_scope_uuid(id, "条目")?;
        if !include_private.contains(id) {
            include_private.push(id.clone());
        }
    }
    let selection = core.with_conn(|conn| {
        build_selection(conn, core, &req.scope, &include_private)
    })?;
    let plan_id = new_id();
    let expires_at_instant = Instant::now() + Duration::from_secs(10 * 60);
    let expires_at = (chrono::Utc::now() + chrono::Duration::minutes(10))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let items_dto: Vec<ExportPlanItemDto> = selection
        .plan_items
        .iter()
        .map(|item| ExportPlanItemDto {
            item_id: item.item_id.clone(),
            item_type: item.item_type,
            title: item.title.clone(),
            effective_sensitivity: item.effective_sensitivity,
            attachment_count: item.attachments.len() as i64,
            included_reason: item.included_reason.clone(),
        })
        .collect();
    let response = ExportPreviewResponse {
        plan_id: plan_id.clone(),
        expires_at,
        items: items_dto,
        excluded_private_count: selection.excluded_private,
        excluded_draft_count: selection.excluded_draft,
        excluded_trash_count: selection.excluded_trash,
        excluded_credential_count: selection.excluded_credential,
        total_attachments: selection.total_attachments,
        total_bytes: selection.total_bytes,
    };
    let plan = ExportPlan {
        id: plan_id.clone(),
        created_at: Instant::now(),
        expires_at: expires_at_instant,
        scope_kind: req.scope.kind,
        item_ids: selection
            .plan_items
            .iter()
            .map(|i| i.item_id.clone())
            .collect(),
        include_private_ids: include_private,
        items: selection.plan_items,
        total_attachments: selection.total_attachments,
        total_bytes: selection.total_bytes,
        running: false,
    };
    {
        let mut plans = core.export_plans.lock().map_err(|_| ApiError::internal())?;
        let now = Instant::now();
        plans.retain(|_, p| p.running || p.expires_at > now);
        plans.insert(plan_id, plan);
    }
    Ok(response)
}

#[derive(Debug, Clone)]
struct NoteExportData {
    id: String,
    title: String,
    markdown_body: String,
    effective_sensitivity: Sensitivity,
    created_at: String,
    updated_at: String,
    tags: Vec<String>,
}

#[derive(Debug, Clone)]
struct SoftwareExportData {
    id: String,
    name: String,
    software_kind: SoftwareKind,
    website: Option<String>,
    download_url: Option<String>,
    platforms: Vec<String>,
    category: Option<String>,
    status: SoftwareStatus,
    rating: Option<i64>,
    purpose: String,
    pros: String,
    cons: String,
    notes: String,
    source_kind: SourceKind,
    created_at: String,
    updated_at: String,
    tags: Vec<String>,
    related_note_ids: Vec<String>,
}

fn load_note_export(conn: &Connection, item_id: &str) -> ApiResult<Option<NoteExportData>> {
    let Some(item) = repo::get_item_optional(conn, item_id)? else {
        return Ok(None);
    };
    if item.item_type != ItemType::Note || item.deleted_at.is_some() {
        return Ok(None);
    }
    let body: String = conn
        .query_row(
            "SELECT markdown_body FROM notes WHERE item_id = ?1",
            params![item_id],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or_default();
    let effective = repo::effective_sensitivity(conn, &item)?;
    let tags = repo::list_tags_for_item(conn, item_id)?
        .into_iter()
        .map(|t| t.name)
        .collect();
    Ok(Some(NoteExportData {
        id: item.id,
        title: item.title,
        markdown_body: body,
        effective_sensitivity: effective,
        created_at: item.created_at,
        updated_at: item.updated_at,
        tags,
    }))
}

fn load_software_export(
    conn: &Connection,
    item_id: &str,
    exported_note_ids: &[String],
) -> ApiResult<Option<SoftwareExportData>> {
    let Some(item) = repo::get_item_optional(conn, item_id)? else {
        return Ok(None);
    };
    if item.item_type != ItemType::Software || item.deleted_at.is_some() {
        return Ok(None);
    }
    let is_draft: i64 = conn
        .query_row(
            "SELECT is_draft FROM software WHERE item_id = ?1",
            params![item_id],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(0);
    if is_draft != 0 {
        return Ok(None);
    }
    let row = conn
        .query_row(
            "SELECT software_kind, website, download_url, platforms_json, category, status,
                    rating, purpose, pros, cons, notes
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
                ))
            },
        )
        .optional()?
        .ok_or_else(|| ApiError::not_found("未找到对应软件"))?;
    let tags = repo::list_tags_for_item(conn, item_id)?
        .into_iter()
        .map(|t| t.name)
        .collect();
    let mut related_note_ids = Vec::new();
    for link in repo::list_links(conn, item_id)? {
        if link.relation == LinkRelation::RelatedNote {
            let other = if link.from_item_id == item_id {
                link.to_item_id
            } else {
                link.from_item_id
            };
            if exported_note_ids.contains(&other) && !related_note_ids.contains(&other) {
                related_note_ids.push(other);
            }
        }
    }
    Ok(Some(SoftwareExportData {
        id: item.id,
        name: item.title,
        software_kind: row.0,
        website: row.1,
        download_url: row.2,
        platforms: crate::service::parse_platforms_json(&row.3),
        category: row.4,
        status: row.5,
        rating: row.6,
        purpose: row.7,
        pros: row.8,
        cons: row.9,
        notes: row.10,
        source_kind: item.source_kind,
        created_at: item.created_at,
        updated_at: item.updated_at,
        tags,
        related_note_ids,
    }))
}

fn verify_plan_matches_live(core: &AppCore, plan: &ExportPlan) -> ApiResult<()> {
    core.with_conn(|conn| {
        for planned in &plan.items {
            let Some(item) = repo::get_item_optional(conn, &planned.item_id)? else {
                return Err(plan_stale());
            };
            if item.deleted_at.is_some()
                || item.item_type != planned.item_type
                || item.version != planned.version
            {
                return Err(plan_stale());
            }
            let effective = repo::effective_sensitivity(conn, &item)?;
            if effective == Sensitivity::Secret || effective != planned.effective_sensitivity {
                return Err(plan_stale());
            }
            if effective == Sensitivity::Private
                && !plan.include_private_ids.contains(&planned.item_id)
            {
                return Err(plan_stale());
            }
            if item_is_draft(conn, &item)? {
                return Err(plan_stale());
            }
            let current_attachments = repo::list_attachments(conn, &planned.item_id)?;
            if current_attachments.len() != planned.attachments.len() {
                return Err(plan_stale());
            }
            for planned_att in &planned.attachments {
                let Some(current) = current_attachments
                    .iter()
                    .find(|a| a.id == planned_att.attachment_id)
                else {
                    return Err(plan_stale());
                };
                if current.sha256 != planned_att.sha256
                    || current.size_bytes != planned_att.size_bytes
                    || current.original_name != planned_att.original_name
                    || current.content_type != planned_att.content_type
                {
                    return Err(plan_stale());
                }
            }
        }
        Ok(())
    })
}

fn write_file_counted(
    path: &Path,
    data: &[u8],
    total_bytes: &mut i64,
) -> ApiResult<(String, i64)> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut file = std::fs::File::create(path)?;
    file.write_all(data)?;
    file.flush()?;
    let size = data.len() as i64;
    *total_bytes += size;
    Ok((sha256_hex(data), size))
}

fn write_export_tree(
    core: &AppCore,
    plan: &ExportPlan,
    out_dir: &Path,
) -> ApiResult<(i64, i64, i64)> {
    let plan_note_ids: Vec<String> = plan
        .items
        .iter()
        .filter(|i| i.item_type == ItemType::Note)
        .map(|i| i.item_id.clone())
        .collect();
    let mut written_files = 0i64;
    let mut written_attachments = 0i64;
    let mut total_bytes = 0i64;
    let mut manifest_notes: Vec<serde_json::Value> = Vec::new();
    let mut manifest_software: Vec<serde_json::Value> = Vec::new();
    let mut software_objects: Vec<serde_json::Value> = Vec::new();
    let mut manifest_files: Vec<serde_json::Value> = Vec::new();
    let mut note_count = 0i64;
    let mut software_count = 0i64;
    let exported_at = now_iso();

    for planned in &plan.items {
        match planned.item_type {
            ItemType::Note => {
                let data = core.with_conn(|conn| load_note_export(conn, &planned.item_id))?;
                let Some(note) =
                    data.filter(|n| n.effective_sensitivity == planned.effective_sensitivity)
                else {
                    return Err(plan_stale());
                };
                let mut front = String::new();
                front.push_str("---\n");
                front.push_str(&format!("id: {}\n", serde_json::to_string(&note.id)?));
                front.push_str(&format!("title: {}\n", serde_json::to_string(&note.title)?));
                front.push_str(&format!(
                    "sensitivity: {}\n",
                    serde_json::to_string(note.effective_sensitivity.as_str())?
                ));
                front.push_str(&format!(
                    "createdAt: {}\n",
                    serde_json::to_string(&note.created_at)?
                ));
                front.push_str(&format!(
                    "updatedAt: {}\n",
                    serde_json::to_string(&note.updated_at)?
                ));
                front.push_str(&format!("tags: {}\n", serde_json::to_string(&note.tags)?));
                front.push_str("---\n\n");
                let mut note_bytes = front.into_bytes();
                note_bytes.extend_from_slice(note.markdown_body.as_bytes());
                let note_rel = format!("notes/{}.md", note.id);
                let (sha, size) = write_file_counted(
                    &out_dir.join(&note_rel),
                    &note_bytes,
                    &mut total_bytes,
                )?;
                written_files += 1;
                note_count += 1;
                manifest_files.push(serde_json::json!({
                    "path": note_rel,
                    "sizeBytes": size,
                    "sha256": sha,
                }));
                let mut attachment_manifest = Vec::new();
                for (idx, att) in planned.attachments.iter().enumerate() {
                    if att.sha256.len() < 2 {
                        return Err(ApiError::from_code("ATTACHMENT_INTEGRITY_FAILED"));
                    }
                    let blob = core
                        .paths
                        .attachments_dir
                        .join(&att.sha256[..2])
                        .join(&att.sha256);
                    if !blob.is_file() {
                        return Err(ApiError::from_code("ATTACHMENT_INTEGRITY_FAILED"));
                    }
                    let safe_name = sanitize_file_name(&att.original_name);
                    let att_rel = format!(
                        "notes/{}-attachments/{:02}-{}",
                        note.id,
                        idx + 1,
                        safe_name
                    );
                    let att_path = out_dir.join(&att_rel);
                    if let Some(parent) = att_path.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    std::fs::copy(&blob, &att_path)?;
                    let (actual_sha, actual_size) = hash_file(&att_path)?;
                    if actual_sha != att.sha256 || actual_size != att.size_bytes {
                        return Err(ApiError::from_code("ATTACHMENT_INTEGRITY_FAILED"));
                    }
                    total_bytes += actual_size;
                    written_attachments += 1;
                    manifest_files.push(serde_json::json!({
                        "path": att_rel,
                        "sizeBytes": actual_size,
                        "sha256": actual_sha,
                    }));
                    attachment_manifest.push(serde_json::json!({
                        "originalName": att.original_name,
                        "path": att_rel,
                        "sha256": att.sha256,
                        "sizeBytes": att.size_bytes
                    }));
                }
                manifest_notes.push(serde_json::json!({
                    "itemId": note.id,
                    "title": note.title,
                    "path": note_rel,
                    "sensitivity": note.effective_sensitivity.as_str(),
                    "attachments": attachment_manifest
                }));
            }
            ItemType::Software => {
                let data = core.with_conn(|conn| {
                    load_software_export(conn, &planned.item_id, &plan_note_ids)
                })?;
                let Some(s) = data else {
                    return Err(plan_stale());
                };
                let object = serde_json::json!({
                    "id": s.id,
                    "name": s.name,
                    "softwareKind": s.software_kind.as_str(),
                    "website": s.website,
                    "downloadUrl": s.download_url,
                    "platforms": s.platforms,
                    "category": s.category,
                    "status": s.status.as_str(),
                    "rating": s.rating,
                    "purpose": s.purpose,
                    "pros": s.pros,
                    "cons": s.cons,
                    "notes": s.notes,
                    "tags": s.tags,
                    "sourceKind": s.source_kind.as_str(),
                    "createdAt": s.created_at,
                    "updatedAt": s.updated_at,
                    "relatedNoteIds": s.related_note_ids
                });
                manifest_software.push(serde_json::json!({
                    "itemId": s.id,
                    "name": s.name
                }));
                software_objects.push(object);
                software_count += 1;
            }
            ItemType::Credential => return Err(plan_stale()),
        }
    }
    if note_count != plan_note_ids.len() as i64
        || software_count
            != plan
                .items
                .iter()
                .filter(|i| i.item_type == ItemType::Software)
                .count() as i64
        || (note_count + software_count) != plan.items.len() as i64
    {
        return Err(plan_stale());
    }
    let software_json = serde_json::to_vec_pretty(&software_objects)?;
    let software_rel = "software/software.json";
    let (sw_sha, sw_size) =
        write_file_counted(&out_dir.join(software_rel), &software_json, &mut total_bytes)?;
    written_files += 1;
    manifest_files.push(serde_json::json!({
        "path": software_rel,
        "sizeBytes": sw_size,
        "sha256": sw_sha,
    }));
    let manifest = serde_json::json!({
        "formatVersion": 1,
        "planId": plan.id,
        "scope": plan.scope_kind,
        "exportedAt": exported_at,
        "encoding": "utf-8",
        "counts": {
            "items": plan.items.len(),
            "notes": note_count,
            "software": software_count,
            "attachments": written_attachments,
            "files": written_files
        },
        "notes": manifest_notes,
        "software": manifest_software,
        "files": manifest_files,
        "notesPath": "notes/",
        "softwarePath": software_rel,
        "excluded": {
            "vault": true,
            "credentials": true,
            "drafts": true,
            "trash": true
        }
    });
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)?;
    write_file_counted(
        &out_dir.join("manifest.json"),
        &manifest_bytes,
        &mut total_bytes,
    )?;
    written_files += 1;
    if written_attachments != plan.total_attachments {
        return Err(plan_stale());
    }
    Ok((written_files, written_attachments, total_bytes))
}

fn is_empty_directory(path: &Path) -> ApiResult<bool> {
    let mut entries = std::fs::read_dir(path)?;
    Ok(entries.next().is_none())
}

pub fn export_run(core: &AppCore, req: ExportRunRequest) -> ApiResult<ExportRunResponse> {
    let plan = {
        let mut plans = core.export_plans.lock().map_err(|_| ApiError::internal())?;
        let now = Instant::now();
        let expired = match plans.get(&req.plan_id) {
            Some(existing) => existing.expires_at <= now,
            None => return Err(ApiError::from_code("EXPORT_PLAN_NOT_FOUND")),
        };
        if expired {
            plans.remove(&req.plan_id);
            return Err(ApiError::from_code("EXPORT_PLAN_NOT_FOUND"));
        }
        let Some(plan) = plans.get_mut(&req.plan_id) else {
            return Err(ApiError::from_code("EXPORT_PLAN_NOT_FOUND"));
        };
        if plan.running {
            return Err(plan_stale());
        }
        plan.running = true;
        plan.clone()
    };
    let result = run_plan_impl(core, &plan, &req.target_dir);
    match result {
        Ok(response) => {
            if let Ok(mut plans) = core.export_plans.lock() {
                plans.remove(&plan.id);
            }
            Ok(response)
        }
        Err(err) => {
            if let Ok(mut plans) = core.export_plans.lock() {
                if let Some(p) = plans.get_mut(&plan.id) {
                    p.running = false;
                }
            }
            Err(err)
        }
    }
}

fn run_plan_impl(
    core: &AppCore,
    plan: &ExportPlan,
    target_dir_str: &str,
) -> ApiResult<ExportRunResponse> {
    verify_plan_matches_live(core, plan)?;
    let target_dir = PathBuf::from(target_dir_str);
    if target_dir_str.trim().is_empty() || path_is_forbidden_for_write(&target_dir) {
        return Err(ApiError::from_code("INVALID_PATH"));
    }
    let Some(file_name) = target_dir.file_name() else {
        return Err(ApiError::from_code("INVALID_PATH"));
    };
    let Some(parent) = target_dir.parent() else {
        return Err(ApiError::from_code("INVALID_PATH"));
    };
    let target_existed_empty = if target_dir.exists() {
        if !target_dir.is_dir() {
            return Err(ApiError::from_code("EXPORT_TARGET_NOT_EMPTY"));
        }
        if !is_empty_directory(&target_dir)? {
            return Err(ApiError::from_code("EXPORT_TARGET_NOT_EMPTY"));
        }
        true
    } else {
        false
    };
    std::fs::create_dir_all(parent)?;
    let temp_name = format!(
        ".{}.export-tmp-{}",
        file_name.to_string_lossy(),
        new_id()
    );
    let temp_dir = parent.join(temp_name);
    std::fs::create_dir_all(&temp_dir)?;
    let outcome = (|| -> ApiResult<(i64, i64, i64)> {
        write_export_tree(core, plan, &temp_dir)
    })();
    let (written_files, written_attachments, total_bytes) = match outcome {
        Ok(v) => v,
        Err(err) => {
            let _ = std::fs::remove_dir_all(&temp_dir);
            return Err(err);
        }
    };
    if target_existed_empty {
        if let Err(_) = std::fs::remove_dir(&target_dir) {
            let _ = std::fs::remove_dir_all(&temp_dir);
            return Err(ApiError::from_code("IO_ERROR"));
        }
    }
    if std::fs::rename(&temp_dir, &target_dir).is_err() {
        let _ = std::fs::remove_dir_all(&temp_dir);
        if target_existed_empty {
            let _ = std::fs::create_dir_all(&target_dir);
        }
        return Err(ApiError::from_code("IO_ERROR"));
    }
    Ok(ExportRunResponse {
        target_dir: target_dir.to_string_lossy().to_string(),
        written_files,
        written_attachments,
        manifest_path: target_dir.join("manifest.json").to_string_lossy().to_string(),
        total_bytes,
    })
}
