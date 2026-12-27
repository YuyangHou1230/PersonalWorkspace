use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::repo;
use crate::state::AppCore;
use rusqlite::{params, params_from_iter};

pub fn mcp_audit_list(core: &AppCore, req: McpAuditListRequest) -> ApiResult<McpAuditListResponse> {
    let (limit, offset) = validate_limit_offset(req.limit, req.offset)?;
    if let Some(id) = req.connection_id.as_deref() {
        if !id.is_empty() {
            validate_uuid(id, "连接")?;
        }
    }
    if let Some(from) = req.from.as_deref() {
        validate_iso_time(from, "开始时间")?;
    }
    if let Some(to) = req.to.as_deref() {
        validate_iso_time(to, "结束时间")?;
    }
    core.with_conn(|conn| {
        let mut where_sql = String::from("1 = 1");
        let mut values: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(cid) = req.connection_id.as_deref().filter(|s| !s.is_empty()) {
            where_sql.push_str(" AND connection_id = ?");
            values.push(rusqlite::types::Value::Text(cid.to_string()));
        }
        if let Some(from) = req.from.as_deref() {
            where_sql.push_str(" AND at >= ?");
            values.push(rusqlite::types::Value::Text(from.to_string()));
        }
        if let Some(to) = req.to.as_deref() {
            where_sql.push_str(" AND at <= ?");
            values.push(rusqlite::types::Value::Text(to.to_string()));
        }
        let total: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM audit_log WHERE {}", where_sql),
            params_from_iter(values.clone()),
            |row| row.get(0),
        )?;
        let sql = format!(
            "SELECT id, at, connection_id, actor_kind, tool, item_id, result_class,
                    permission_result, detail_code
             FROM audit_log WHERE {} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?",
            where_sql
        );
        let mut paged = values;
        paged.push(rusqlite::types::Value::Integer(limit));
        paged.push(rusqlite::types::Value::Integer(offset));
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(paged), |row| {
            Ok(McpAuditEntryDto {
                id: row.get(0)?,
                at: row.get(1)?,
                connection_id: row.get(2)?,
                actor_kind: row.get(3)?,
                tool: row.get(4)?,
                item_id: row.get(5)?,
                result_class: row.get(6)?,
                permission_result: row.get(7)?,
                detail_code: row.get(8)?,
            })
        })?;
        let mut entries = Vec::new();
        for row in rows {
            entries.push(row?);
        }
        Ok(McpAuditListResponse {
            entries,
            total,
            limit,
            offset,
        })
    })
}

pub fn mcp_audit_clear(core: &AppCore, req: McpAuditClearRequest) -> ApiResult<McpAuditClearResponse> {
    if let Some(before) = req.before.as_deref() {
        validate_iso_time(before, "截止时间")?;
    }
    let cleared = core.with_tx(|conn| {
        let count = match req.before.as_deref() {
            Some(before) => conn.execute("DELETE FROM audit_log WHERE at < ?1", params![before])?,
            None => conn.execute("DELETE FROM audit_log", [])?,
        };
        Ok(count as i64)
    })?;
    core.emit("audit_changed", serde_json::json!({ "source": "mcp" }));
    Ok(McpAuditClearResponse { cleared })
}

pub fn mcp_audit_settings_update(
    core: &AppCore,
    req: McpAuditSettingsUpdateRequest,
) -> ApiResult<McpAuditSettingsResponse> {
    if !(1..=30).contains(&req.retention_days) {
        return Err(ApiError::validation("审计日志保留天数必须在 1 到 30 之间"));
    }
    core.with_tx(|conn| {
        repo::set_setting_raw(
            conn,
            "mcp_audit_retention_days",
            &serde_json::json!(req.retention_days),
        )
    })?;
    Ok(McpAuditSettingsResponse {
        retention_days: req.retention_days,
    })
}

pub fn cleanup_expired(core: &AppCore) {
    let retention_days = core
        .with_conn(|conn| Ok(repo::get_setting_i64(conn, "mcp_audit_retention_days", 30)))
        .unwrap_or(30);
    let cutoff = (chrono::Utc::now() - chrono::Duration::days(retention_days.max(1)))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let now = now_iso();
    let _ = core.with_tx(|conn| {
        conn.execute("DELETE FROM audit_log WHERE at < ?1", params![cutoff])?;
        conn.execute("DELETE FROM mcp_idempotency WHERE expires_at < ?1", params![now])?;
        Ok(())
    });
}

pub fn insert_mcp_audit(
    conn: &rusqlite::Connection,
    connection_id: Option<&str>,
    tool: &str,
    item_id: Option<&str>,
    result_class: McpResultClass,
    permission_result: McpPermissionResult,
    detail_code: Option<&str>,
) -> ApiResult<()> {
    repo::insert_audit(
        conn,
        "mcp",
        connection_id,
        tool,
        item_id,
        result_class.as_str(),
        permission_result.as_str(),
        detail_code,
    )
}
