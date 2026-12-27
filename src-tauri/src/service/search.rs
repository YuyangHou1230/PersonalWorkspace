use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::repo;
use crate::state::AppCore;
use rusqlite::{params, params_from_iter, Connection};

pub struct InternalSearch<'a> {
    pub query: &'a str,
    pub types: Vec<ItemType>,
    pub folder_id: Option<String>,
    pub tag_ids: Vec<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub date_field: String,
    pub source_kinds: Vec<SourceKind>,
    pub favorite: Option<bool>,
    pub include_archived: bool,
    pub allowed_folder_ids: Option<Vec<String>>,
    pub allow_private: bool,
    pub include_credentials: bool,
    pub include_software_drafts: bool,
    pub limit: i64,
    pub offset: i64,
}

fn tokenize_terms(query: &str) -> Vec<String> {
    let mut seen: Vec<String> = Vec::new();
    for part in query.split_whitespace() {
        let lowered = part.to_ascii_lowercase();
        if lowered.is_empty() {
            continue;
        }
        if !seen.iter().any(|s| s.to_ascii_lowercase() == lowered) {
            seen.push(part.to_string());
        }
        if seen.len() >= 10 {
            break;
        }
    }
    seen
}

fn collapse_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last_space = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !last_space && !out.is_empty() {
                out.push(' ');
                last_space = true;
            }
        } else if !ch.is_control() {
            out.push(ch);
            last_space = false;
        }
    }
    out.trim().to_string()
}

fn make_snippet(source: &str, terms: &[String]) -> String {
    let text = collapse_whitespace(source);
    if text.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = text.chars().collect();
    let max_chars = 160usize;
    if chars.len() <= max_chars {
        return text;
    }
    let lower = text.to_ascii_lowercase();
    let mut hit_byte: Option<usize> = None;
    for term in terms {
        let t = term.to_ascii_lowercase();
        if let Some(pos) = lower.find(&t) {
            hit_byte = Some(pos);
            break;
        }
    }
    let start_char = match hit_byte {
        Some(byte_idx) => {
            let char_idx = text[..byte_idx].chars().count();
            char_idx.saturating_sub(40)
        }
        None => 0,
    };
    let end_char = (start_char + max_chars).min(chars.len());
    let mut out = String::new();
    if start_char > 0 {
        out.push('…');
    }
    out.extend(chars[start_char..end_char].iter());
    if end_char < chars.len() {
        out.push('…');
    }
    out
}

fn compute_highlights(field: &str, text: &str, terms: &[String]) -> Vec<SearchHighlightDto> {
    let lower = text.to_ascii_lowercase();
    let mut out = Vec::new();
    for term in terms {
        let needle = term.to_ascii_lowercase();
        if needle.is_empty() {
            continue;
        }
        let mut from = 0usize;
        while from < lower.len() && out.len() < 20 {
            let Some(rel) = lower[from..].find(&needle) else {
                break;
            };
            let byte_idx = from + rel;
            if !text.is_char_boundary(byte_idx) || !text.is_char_boundary(byte_idx + needle.len()) {
                from = byte_idx + 1;
                continue;
            }
            let start = text[..byte_idx].encode_utf16().count() as u32;
            let end = start + needle.encode_utf16().count() as u32;
            out.push(SearchHighlightDto {
                field: field.to_string(),
                start,
                end,
            });
            from = byte_idx + needle.len();
        }
    }
    out
}

pub fn search_internal(
    conn: &Connection,
    p: &InternalSearch<'_>,
) -> ApiResult<(Vec<SearchHitDto>, i64)> {
    let query_trimmed: String = p.query.trim().chars().take(200).collect();
    if query_trimmed.is_empty() {
        return Err(ApiError::validation("搜索关键词不能为空"));
    }
    let terms = tokenize_terms(&query_trimmed);
    if terms.is_empty() {
        return Err(ApiError::validation("搜索关键词不能为空"));
    }
    let fts_terms: Vec<String> = terms
        .iter()
        .filter(|t| char_count(t) >= 3)
        .cloned()
        .collect();
    let short_terms: Vec<String> = terms
        .iter()
        .filter(|t| char_count(t) < 3)
        .cloned()
        .collect();

    let mut from = String::from(
        "FROM search_index_documents d
         JOIN items i ON i.id = d.item_id
         LEFT JOIN credentials c ON c.item_id = i.id AND i.item_type = 'credential'
         LEFT JOIN software sw ON sw.item_id = i.id AND i.item_type = 'software'
         WHERE i.deleted_at IS NULL",
    );
    let mut where_extra = String::new();
    let mut values: Vec<rusqlite::types::Value> = Vec::new();

    if !p.include_credentials {
        where_extra.push_str(" AND i.item_type <> 'credential'");
    } else {
        where_extra.push_str(
            " AND (i.item_type <> 'credential' OR c.status = 'confirmed')",
        );
    }
    if !p.include_software_drafts {
        where_extra.push_str(
            " AND (i.item_type <> 'software' OR COALESCE(sw.is_draft, 0) = 0)",
        );
    }
    if !p.allow_private {
        where_extra.push_str(
            " AND COALESCE(i.sensitivity, (SELECT f.sensitivity FROM folders f WHERE f.id = i.folder_id), 'normal') <> 'private'",
        );
    }
    if !p.types.is_empty() {
        where_extra.push_str(" AND i.item_type IN (");
        for (idx, t) in p.types.iter().enumerate() {
            if idx > 0 {
                where_extra.push(',');
            }
            where_extra.push('?');
            values.push(rusqlite::types::Value::Text(t.as_str().to_string()));
        }
        where_extra.push(')');
    }
    if let Some(allowed) = &p.allowed_folder_ids {
        if allowed.is_empty() {
            where_extra.push_str(" AND 0");
        } else {
            where_extra.push_str(" AND i.folder_id IN (");
            for (idx, id) in allowed.iter().enumerate() {
                if idx > 0 {
                    where_extra.push(',');
                }
                where_extra.push('?');
                values.push(rusqlite::types::Value::Text(id.clone()));
            }
            where_extra.push(')');
        }
    }
    if let Some(folder_id) = &p.folder_id {
        where_extra.push_str(" AND i.folder_id = ?");
        values.push(rusqlite::types::Value::Text(folder_id.clone()));
    }
    if !p.tag_ids.is_empty() {
        where_extra.push_str(
            " AND EXISTS (SELECT 1 FROM item_tags it WHERE it.item_id = i.id AND it.tag_id IN (",
        );
        for (idx, id) in p.tag_ids.iter().enumerate() {
            if idx > 0 {
                where_extra.push(',');
            }
            where_extra.push('?');
            values.push(rusqlite::types::Value::Text(id.clone()));
        }
        where_extra.push_str("))");
    }
    let date_col = if p.date_field == "createdAt" {
        "i.created_at"
    } else {
        "i.updated_at"
    };
    if let Some(from) = &p.date_from {
        where_extra.push_str(&format!(" AND {} >= ?", date_col));
        values.push(rusqlite::types::Value::Text(from.clone()));
    }
    if let Some(to) = &p.date_to {
        where_extra.push_str(&format!(" AND {} <= ?", date_col));
        values.push(rusqlite::types::Value::Text(to.clone()));
    }
    if !p.source_kinds.is_empty() {
        where_extra.push_str(" AND i.source_kind IN (");
        for (idx, kind) in p.source_kinds.iter().enumerate() {
            if idx > 0 {
                where_extra.push(',');
            }
            where_extra.push('?');
            values.push(rusqlite::types::Value::Text(kind.as_str().to_string()));
        }
        where_extra.push(')');
    }
    if let Some(fav) = p.favorite {
        where_extra.push_str(" AND i.favorite = ?");
        values.push(rusqlite::types::Value::Integer(if fav { 1 } else { 0 }));
    }
    if !p.include_archived {
        where_extra.push_str(" AND i.archived_at IS NULL");
    }
    if let Some(fts_query) = crate::service::escape_fts_terms(&fts_terms) {
        where_extra.push_str(" AND d.doc_id IN (SELECT rowid FROM search_fts WHERE search_fts MATCH ?)");
        values.push(rusqlite::types::Value::Text(fts_query));
    }
    for term in &short_terms {
        where_extra.push_str(
            " AND lower(d.title || ' ' || d.body || ' ' || d.extra || ' ' || d.tags || ' ' || d.folder) LIKE ? ESCAPE '\\'",
        );
        values.push(rusqlite::types::Value::Text(format!(
            "%{}%",
            escape_like(&term.to_ascii_lowercase())
        )));
    }
    from.push_str(&where_extra);

    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) {}", from),
        params_from_iter(values.clone()),
        |row| row.get(0),
    )?;

    let select_sql = format!(
        "SELECT i.id, i.item_type, d.title, i.folder_id, i.sensitivity, i.source_kind,
                i.updated_at, i.archived_at, d.body, d.extra, COALESCE(sw.is_draft, 0)
         {} ORDER BY i.updated_at DESC, i.id DESC LIMIT ? OFFSET ?",
        from
    );
    let mut paged = values;
    paged.push(rusqlite::types::Value::Integer(p.limit));
    paged.push(rusqlite::types::Value::Integer(p.offset));
    let raw: Vec<(String, String, String, Option<String>, Option<String>, String, String, Option<String>, String, String, i64)> = {
        let mut stmt = conn.prepare(&select_sql)?;
        let rows = stmt.query_map(params_from_iter(paged), |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
                row.get(7)?,
                row.get(8)?,
                row.get(9)?,
                row.get(10)?,
            ))
        })?;
        let mut v = Vec::new();
        for r in rows {
            v.push(r?);
        }
        v
    };

    let mut hits = Vec::new();
    for (
        id,
        item_type_s,
        idx_title,
        folder_id,
        sensitivity_s,
        source_kind_s,
        updated_at,
        archived_at,
        idx_body,
        idx_extra,
        is_draft,
    ) in raw
    {
        let item_type = ItemType::parse(&item_type_s).unwrap_or(ItemType::Note);
        let effective = if item_type == ItemType::Credential {
            Sensitivity::Secret
        } else if let Some(s) = sensitivity_s.as_deref().and_then(Sensitivity::parse) {
            s
        } else if let Some(fid) = folder_id.as_deref() {
            repo::get_folder_optional(conn, fid)?
                .map(|f| f.sensitivity)
                .unwrap_or(Sensitivity::Normal)
        } else {
            Sensitivity::Normal
        };
        let source_text = if item_type == ItemType::Credential {
            idx_extra.clone()
        } else if !idx_body.trim().is_empty() {
            format!("{} {}", idx_title, idx_body)
        } else {
            format!("{} {}", idx_title, idx_extra)
        };
        let snippet = make_snippet(&source_text, &terms);
        let mut highlights = compute_highlights("title", &idx_title, &terms);
        highlights.extend(compute_highlights("snippet", &snippet, &terms));
        let tags = repo::list_tags_for_item(conn, &id)?;
        hits.push(SearchHitDto {
            item_id: id,
            item_type,
            title: idx_title,
            snippet,
            highlights,
            folder_id,
            tags,
            effective_sensitivity: effective,
            archived: archived_at.is_some(),
            is_draft: is_draft != 0,
            source_kind: SourceKind::parse(&source_kind_s).unwrap_or(SourceKind::User),
            updated_at,
        });
    }
    Ok((hits, total))
}

pub fn search_query(core: &AppCore, req: SearchQueryRequest) -> ApiResult<SearchQueryResponse> {
    let (limit, offset) = validate_limit_offset(req.limit, req.offset)?;
    let query_trimmed: String = req.query.trim().chars().take(200).collect();
    if query_trimmed.is_empty() {
        return Err(ApiError::validation("搜索关键词不能为空"));
    }
    if let Some(folder_id) = req.folder_id.as_deref() {
        validate_uuid(folder_id, "文件夹")?;
    }
    for tag_id in &req.tag_ids {
        validate_uuid(tag_id, "标签")?;
    }
    if let Some(from) = req.date_from.as_deref() {
        validate_iso_time(from, "开始时间")?;
    }
    if let Some(to) = req.date_to.as_deref() {
        validate_iso_time(to, "结束时间")?;
    }
    let date_field = match req.date_field.as_deref() {
        None | Some("updatedAt") => "updatedAt".to_string(),
        Some("createdAt") => "createdAt".to_string(),
        _ => return Err(ApiError::validation("日期字段取值不合法")),
    };
    let unlocked = core.is_unlocked();
    let include_credentials =
        unlocked && (req.types.is_empty() || req.types.contains(&ItemType::Credential));
    let p = InternalSearch {
        query: &query_trimmed,
        types: req.types,
        folder_id: req.folder_id,
        tag_ids: req.tag_ids,
        date_from: req.date_from,
        date_to: req.date_to,
        date_field,
        source_kinds: req.source_kinds,
        favorite: req.favorite,
        include_archived: req.include_archived.unwrap_or(false),
        allowed_folder_ids: None,
        allow_private: true,
        include_credentials,
        include_software_drafts: true,
        limit,
        offset,
    };
    let (hits, total) = core.with_conn(|conn| search_internal(conn, &p))?;
    Ok(SearchQueryResponse {
        query: query_trimmed,
        hits,
        total,
        limit,
        offset,
        credentials_included: include_credentials,
    })
}
