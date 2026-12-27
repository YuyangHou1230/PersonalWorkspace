use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::mcp::auth::{self, AuthFailure, ConnectionAuth};
use crate::mcp::protocol::{tool_error, tool_success, RpcResponse};
use crate::mcp::schemas::{self, ToolArgs, ALL_TOOLS};
use crate::repo;
use crate::security::{random_bytes, sha256_hex};
use crate::service::audit;
use crate::service::credentials::{self, NewCredentialInput};
use crate::service::notes::{self, NoteCreateInput};
use crate::service::search::{self, InternalSearch};
use crate::service::software;
use crate::state::AppCore;
use base64::Engine as _;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

pub fn bridge_info(_core: &AppCore) -> McpBridgeInfoDto {
    let exe = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| "PersonalWorkspace.exe".to_string());
    McpBridgeInfoDto {
        executable_path: exe,
        subcommand: "mcp-stdio".to_string(),
        pipe_name: crate::mcp::pipe_name(),
        token_env_var: "PW_MCP_TOKEN".to_string(),
    }
}

fn validate_scopes(scopes: &[McpScope]) -> ApiResult<Vec<McpScope>> {
    if scopes.is_empty() {
        return Err(ApiError::validation("至少选择一个 MCP 工具权限"));
    }
    let mut out: Vec<McpScope> = Vec::new();
    for scope in scopes {
        if !out.contains(scope) {
            out.push(*scope);
        }
    }
    Ok(out)
}

fn validate_folder_ids(conn: &rusqlite::Connection, folder_ids: &[String]) -> ApiResult<Vec<String>> {
    if folder_ids.is_empty() {
        return Err(ApiError::validation("至少选择一个授权文件夹"));
    }
    let mut out = Vec::new();
    for id in folder_ids {
        validate_uuid(id, "文件夹")?;
        if repo::get_folder_optional(conn, id)?.is_none() {
            return Err(ApiError::not_found("未找到授权文件夹"));
        }
        if !out.contains(id) {
            out.push(id.clone());
        }
    }
    Ok(out)
}

fn validate_expires_at(expires_at: Option<&str>) -> ApiResult<Option<String>> {
    match expires_at {
        None => Ok(None),
        Some(value) => {
            validate_iso_time(value, "过期时间")?;
            let parsed = chrono::DateTime::parse_from_rfc3339(value)
                .map_err(|_| ApiError::validation("过期时间格式不正确"))?;
            if parsed <= chrono::Utc::now() {
                return Err(ApiError::validation("过期时间必须晚于当前时间"));
            }
            Ok(Some(value.to_string()))
        }
    }
}

fn connection_to_dto(conn: &ConnectionAuth) -> McpConnectionDto {
    conn.to_dto()
}

pub fn mcp_connection_list(core: &AppCore) -> ApiResult<McpConnectionListResponse> {
    let connections = core.with_conn(|db| {
        let rows = auth::list_connections(db)?;
        Ok(rows.iter().map(connection_to_dto).collect::<Vec<_>>())
    })?;
    Ok(McpConnectionListResponse {
        connections,
        bridge: bridge_info(core),
    })
}

pub fn mcp_connection_create(
    core: &AppCore,
    req: McpConnectionCreateRequest,
) -> ApiResult<McpConnectionCreateResponse> {
    validate_required_text(&req.name, "连接名称", 100)?;
    let scopes = validate_scopes(&req.scopes)?;
    let expires_at = validate_expires_at(req.expires_at.as_deref())?;
    let token_bytes = random_bytes(32);
    let token = format!(
        "pwm_{}",
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&token_bytes)
    );
    let token_hash = auth::token_hash(&token);
    let token_prefix: String = token.chars().take(12).collect();
    let id = new_id();
    let created_at = now_iso();
    let dto = core.with_tx(|conn| {
        let folder_ids = validate_folder_ids(conn, &req.folder_ids)?;
        let scopes_json = serde_json::to_string(
            &scopes.iter().map(|s| s.as_str()).collect::<Vec<_>>(),
        )?;
        let folders_json = serde_json::to_string(&folder_ids)?;
        conn.execute(
            "INSERT INTO agent_connections(id, name, token_hash, token_prefix, scopes_json,
             folder_ids_json, allow_private, expires_at, revoked_at, created_at, last_used_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, NULL)",
            params![
                id,
                req.name.trim(),
                token_hash,
                token_prefix,
                scopes_json,
                folders_json,
                if req.allow_private { 1 } else { 0 },
                expires_at,
                created_at
            ],
        )?;
        let conn_auth = auth::get_connection(conn, &id)?
            .ok_or_else(|| ApiError::internal())?;
        Ok(connection_to_dto(&conn_auth))
    })?;
    Ok(McpConnectionCreateResponse {
        connection: dto,
        token,
    })
}

pub fn mcp_connection_update(
    core: &AppCore,
    req: McpConnectionUpdateRequest,
) -> ApiResult<McpConnectionDto> {
    validate_uuid(&req.id, "连接")?;
    if let Some(name) = &req.name {
        validate_required_text(name, "连接名称", 100)?;
    }
    let new_scopes = match &req.scopes {
        Some(scopes) => Some(validate_scopes(scopes)?),
        None => None,
    };
    core.with_tx(|conn| {
        let current = auth::get_connection(conn, &req.id)?
            .ok_or_else(|| ApiError::not_found("未找到对应连接"))?;
        if current.revoked_at.is_some() {
            return Err(ApiError::conflict("已撤销的连接不能修改"));
        }
        let name = req
            .name
            .as_deref()
            .map(|s| s.trim().to_string())
            .unwrap_or(current.name.clone());
        let scopes = new_scopes.unwrap_or(current.scopes.clone());
        let scopes_json = serde_json::to_string(
            &scopes.iter().map(|s| s.as_str()).collect::<Vec<_>>(),
        )?;
        let folder_ids = match &req.folder_ids {
            Some(ids) => validate_folder_ids(conn, ids)?,
            None => current.folder_ids.clone(),
        };
        let folders_json = serde_json::to_string(&folder_ids)?;
        let allow_private = req.allow_private.unwrap_or(current.allow_private);
        let expires_at = match &req.expires_at {
            Some(inner) => validate_expires_at(inner.as_deref())?,
            None => current.expires_at.clone(),
        };
        conn.execute(
            "UPDATE agent_connections SET name = ?1, scopes_json = ?2, folder_ids_json = ?3,
             allow_private = ?4, expires_at = ?5 WHERE id = ?6",
            params![
                name,
                scopes_json,
                folders_json,
                if allow_private { 1 } else { 0 },
                expires_at,
                req.id
            ],
        )?;
        let updated = auth::get_connection(conn, &req.id)?
            .ok_or_else(|| ApiError::internal())?;
        Ok(connection_to_dto(&updated))
    })
}

pub fn mcp_connection_revoke(
    core: &AppCore,
    req: McpConnectionIdRequest,
) -> ApiResult<McpConnectionDto> {
    validate_uuid(&req.id, "连接")?;
    core.with_tx(|conn| {
        let current = auth::get_connection(conn, &req.id)?
            .ok_or_else(|| ApiError::not_found("未找到对应连接"))?;
        if current.revoked_at.is_none() {
            conn.execute(
                "UPDATE agent_connections SET revoked_at = ?1 WHERE id = ?2",
                params![now_iso(), req.id],
            )?;
        }
        let updated = auth::get_connection(conn, &req.id)?
            .ok_or_else(|| ApiError::internal())?;
        Ok(connection_to_dto(&updated))
    })
}

fn connection_id_for_token(conn: &rusqlite::Connection, token: &str) -> Option<(String, String)> {
    let hash = auth::token_hash(token);
    conn.query_row(
        "SELECT id, name FROM agent_connections WHERE token_hash = ?1",
        params![hash],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .ok()
    .flatten()
}

fn emit_agent_activity(
    core: &AppCore,
    agent_name: &str,
    tool: &str,
    item_id: Option<String>,
    result_class: McpResultClass,
) {
    let _ = core.emit(
        "agent_activity",
        serde_json::to_value(crate::events::AgentActivityPayload {
            agent_name: agent_name.to_string(),
            tool: tool.to_string(),
            item_id,
            result_class: result_class.as_str(),
        })
        .unwrap_or_default(),
    );
}

fn record_denied(
    core: &AppCore,
    connection_id: Option<&str>,
    tool: &str,
    result_class: McpResultClass,
    detail: Option<&str>,
) {
    let _ = core.with_tx(|conn| {
        audit::insert_mcp_audit(
            conn,
            connection_id,
            tool,
            None,
            result_class,
            McpPermissionResult::Denied,
            detail,
        )
    });
}

fn record_audit_allowed(
    conn: &rusqlite::Connection,
    connection_id: Option<&str>,
    tool: &str,
    item_id: Option<&str>,
    result_class: McpResultClass,
) -> ApiResult<()> {
    audit::insert_mcp_audit(
        conn,
        connection_id,
        tool,
        item_id,
        result_class,
        McpPermissionResult::Allowed,
        None,
    )
}

pub fn handle_initialize(core: &AppCore, token: Option<&str>) -> RpcResponse {
    let Some(token) = token else {
        return RpcResponse::err(ApiError::from_code("MCP_UNAUTHORIZED"));
    };
    let auth_result = core.with_conn(|conn| auth::auth_connection(conn, token));
    match auth_result {
        Ok(Ok(connection)) => {
            let _ = core.with_tx(|conn| auth::update_last_used(conn, &connection.id));
            RpcResponse::ok(json!({
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "personal-workspace", "version": core.app_version }
            }))
        }
        _ => RpcResponse::err(ApiError::from_code("MCP_UNAUTHORIZED")),
    }
}

pub fn handle_tools_list(core: &AppCore, token: Option<&str>) -> RpcResponse {
    let Some(token) = token else {
        return RpcResponse::err(ApiError::from_code("MCP_UNAUTHORIZED"));
    };
    let auth_result = core.with_conn(|conn| auth::auth_connection(conn, token));
    match auth_result {
        Ok(Ok(connection)) => {
            let _ = core.with_tx(|conn| auth::update_last_used(conn, &connection.id));
            let tools = schemas::schemas_for_scopes(&connection.scopes);
            RpcResponse::ok(json!({ "tools": tools }))
        }
        _ => RpcResponse::err(ApiError::from_code("MCP_UNAUTHORIZED")),
    }
}

fn canonical_json(value: &Value) -> String {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let inner = keys
                .iter()
                .map(|k| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(k).unwrap_or_default(),
                        canonical_json(&map[*k])
                    )
                })
                .collect::<Vec<_>>()
                .join(",");
            format!("{{{}}}", inner)
        }
        Value::Array(items) => format!(
            "[{}]",
            items
                .iter()
                .map(canonical_json)
                .collect::<Vec<_>>()
                .join(",")
        ),
        _ => serde_json::to_string(value).unwrap_or_default(),
    }
}

fn tool_request_hash(tool: &str, arguments: &Value) -> String {
    sha256_hex(format!("{}\n{}", tool, canonical_json(arguments)).as_bytes())
}

#[derive(Debug, Clone)]
struct ToolFailure {
    error_code: &'static str,
    result_class: McpResultClass,
    detail: Option<&'static str>,
}

impl ToolFailure {
    fn forbidden_folder(detail: &'static str) -> Self {
        Self {
            error_code: "forbidden",
            result_class: McpResultClass::ForbiddenFolder,
            detail: Some(detail),
        }
    }
    fn invalid_input(detail: &'static str) -> Self {
        Self {
            error_code: "invalid_input",
            result_class: McpResultClass::InvalidInput,
            detail: Some(detail),
        }
    }
}

enum WriteOutcome {
    Success {
        response: Value,
        audit_item_id: Option<String>,
        event_item_id: Option<String>,
        inbox_kind: Option<&'static str>,
    },
    Replay {
        response: Value,
    },
    Conflict,
    Denied(ToolFailure),
}

struct IdemRecord {
    tool: String,
    request_hash: String,
    response_json: String,
    expires_at: String,
}

fn map_validation_error(err: ApiError) -> Result<ToolFailure, ApiError> {
    match err.code.as_str() {
        "VALIDATION_FAILED" | "INVALID_REQUEST" | "INVALID_PATH" => {
            Ok(ToolFailure::invalid_input("validation"))
        }
        "FOLDER_SCOPE_MISMATCH" => Ok(ToolFailure::forbidden_folder("folder_scope")),
        "VERSION_CONFLICT" => Ok(ToolFailure {
            error_code: "version_conflict",
            result_class: McpResultClass::VersionConflict,
            detail: Some("version_mismatch"),
        }),
        "NOT_FOUND" => Ok(ToolFailure {
            error_code: "not_found",
            result_class: McpResultClass::NotFound,
            detail: Some("not_found"),
        }),
        "MCP_VAULT_LOCKED" | "VAULT_LOCKED" => Ok(ToolFailure {
            error_code: "vault_locked",
            result_class: McpResultClass::DeniedVaultLocked,
            detail: Some("vault_locked"),
        }),
        _ => Err(err),
    }
}

fn validate_tag_names(tags: &[String]) -> Result<(), ToolFailure> {
    if tags.len() > 50 {
        return Err(ToolFailure::invalid_input("validation"));
    }
    for tag in tags {
        validate_required_text(tag, "标签", 50)
            .map_err(|_| ToolFailure::invalid_input("validation"))?;
    }
    Ok(())
}

fn insert_idempotency(
    conn: &rusqlite::Connection,
    connection_id: &str,
    request_id: &str,
    tool: &str,
    request_hash: &str,
    response: &Value,
) -> ApiResult<()> {
    let now = now_iso();
    let expires_at = (chrono::Utc::now() + chrono::Duration::hours(24))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    conn.execute(
        "INSERT INTO mcp_idempotency(connection_id, request_id, tool, request_hash, response_json, created_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            connection_id,
            request_id,
            tool,
            request_hash,
            serde_json::to_string(response)?,
            now,
            expires_at
        ],
    )?;
    Ok(())
}

pub fn handle_tool_call(
    core: &AppCore,
    token: Option<&str>,
    tool: &str,
    arguments: Value,
) -> Value {
    let token = token.unwrap_or("");
    let auth_result = match core.with_conn(|conn| auth::auth_connection(conn, token)) {
        Ok(v) => v,
        Err(_) => {
            record_denied(core, None, tool, McpResultClass::InternalError, Some("internal_error"));
            return tool_error("app_unavailable");
        }
    };
    let connection = match auth_result {
        Ok(conn) => conn,
        Err(failure) => {
            let detail = match failure {
                AuthFailure::InvalidToken => "invalid_token",
                AuthFailure::Revoked => "revoked",
                AuthFailure::Expired => "expired",
            };
            let known = core
                .with_conn(|conn| Ok(connection_id_for_token(conn, token)))
                .ok()
                .flatten();
            let (conn_id, agent_name) = match known {
                Some((id, name)) => (Some(id), Some(name)),
                None => (None, None),
            };
            record_denied(
                core,
                conn_id.as_deref(),
                tool,
                McpResultClass::DeniedScope,
                Some(detail),
            );
            if let Some(name) = agent_name {
                emit_agent_activity(core, &name, tool, None, McpResultClass::DeniedScope);
            }
            return tool_error("forbidden");
        }
    };

    let _ = core.with_tx(|conn| auth::update_last_used(conn, &connection.id));

    if !ALL_TOOLS.contains(&tool) {
        record_denied(
            core,
            Some(connection.id.as_str()),
            tool,
            McpResultClass::InvalidInput,
            Some("unknown_tool"),
        );
        emit_agent_activity(core, &connection.name, tool, None, McpResultClass::InvalidInput);
        return tool_error("invalid_input");
    }
    let Some(required_scope) = schemas::scope_for_tool(tool) else {
        return tool_error("invalid_input");
    };
    if !connection.has_scope(required_scope) {
        record_denied(
            core,
            Some(connection.id.as_str()),
            tool,
            McpResultClass::DeniedScope,
            Some("scope_missing"),
        );
        emit_agent_activity(core, &connection.name, tool, None, McpResultClass::DeniedScope);
        return tool_error("forbidden");
    }
    let args = match schemas::parse_tool_arguments(tool, &arguments) {
        Ok(a) => a,
        Err(_) => {
            record_denied(
                core,
                Some(connection.id.as_str()),
                tool,
                McpResultClass::InvalidInput,
                Some("schema_rejected"),
            );
            emit_agent_activity(core, &connection.name, tool, None, McpResultClass::InvalidInput);
            return tool_error("invalid_input");
        }
    };

    if let ToolArgs::SearchItems {
        query,
        types,
        folder_id,
        tag_ids,
        limit,
        ..
    } = &args
    {
        return handle_search_tool(
            core,
            &connection,
            query.as_str(),
            types,
            folder_id.as_deref(),
            tag_ids,
            *limit,
        );
    }
    handle_write_tool(core, &connection, tool, &arguments, args)
}

fn handle_search_tool(
    core: &AppCore,
    connection: &ConnectionAuth,
    query: &str,
    types: &[String],
    folder_id: Option<&str>,
    tag_ids: &[String],
    limit: i64,
) -> Value {
    let outcome = core.with_conn(|conn| {
        let allowed = connection.allowed_folder_ids(conn)?;
        if let Some(fid) = folder_id {
            validate_uuid(fid, "文件夹")?;
            if !allowed.contains(&fid.to_string()) {
                return Ok(Err(ToolFailure::forbidden_folder("folder_out_of_scope")));
            }
        }
        for tag in tag_ids {
            validate_uuid(tag, "标签")?;
        }
        let mut item_types = Vec::new();
        if types.is_empty() {
            item_types.push(ItemType::Note);
            item_types.push(ItemType::Software);
        } else {
            for t in types {
                match t.as_str() {
                    "note" => item_types.push(ItemType::Note),
                    "software" => item_types.push(ItemType::Software),
                    _ => return Ok(Err(ToolFailure::invalid_input("validation"))),
                }
            }
        }
        let search = InternalSearch {
            query,
            types: item_types,
            folder_id: folder_id.map(|s| s.to_string()),
            tag_ids: tag_ids.to_vec(),
            date_from: None,
            date_to: None,
            date_field: "updatedAt".to_string(),
            source_kinds: Vec::new(),
            favorite: None,
            include_archived: false,
            allowed_folder_ids: Some(allowed),
            allow_private: connection.allow_private,
            include_credentials: false,
            include_software_drafts: false,
            limit,
            offset: 0,
        };
        match search::search_internal(conn, &search) {
            Ok((hits, total)) => {
                let items: Vec<Value> = hits
                    .into_iter()
                    .map(|h| {
                        json!({
                            "id": h.item_id,
                            "type": h.item_type.as_str(),
                            "title": h.title,
                            "snippet": h.snippet,
                            "updatedAt": h.updated_at
                        })
                    })
                    .collect();
                Ok(Ok((items, total > limit)))
            }
            Err(err) => match map_validation_error(err) {
                Ok(failure) => Ok(Err(failure)),
                Err(e) => Err(e),
            },
        }
    });
    match outcome {
        Ok(Ok((items, truncated))) => {
            let _ = core.with_tx(|conn| {
                record_audit_allowed(
                    conn,
                    Some(connection.id.as_str()),
                    schemas::TOOL_SEARCH_ITEMS,
                    None,
                    McpResultClass::Success,
                )
            });
            emit_agent_activity(
                core,
                &connection.name,
                schemas::TOOL_SEARCH_ITEMS,
                None,
                McpResultClass::Success,
            );
            tool_success(json!({ "items": items, "truncated": truncated }))
        }
        Ok(Err(failure)) => {
            record_denied(
                core,
                Some(connection.id.as_str()),
                schemas::TOOL_SEARCH_ITEMS,
                failure.result_class,
                failure.detail,
            );
            emit_agent_activity(
                core,
                &connection.name,
                schemas::TOOL_SEARCH_ITEMS,
                None,
                failure.result_class,
            );
            tool_error(failure.error_code)
        }
        Err(_) => {
            record_denied(
                core,
                Some(connection.id.as_str()),
                schemas::TOOL_SEARCH_ITEMS,
                McpResultClass::InternalError,
                Some("internal_error"),
            );
            emit_agent_activity(
                core,
                &connection.name,
                schemas::TOOL_SEARCH_ITEMS,
                None,
                McpResultClass::InternalError,
            );
            tool_error("app_unavailable")
        }
    }
}

fn handle_write_tool(
    core: &AppCore,
    connection: &ConnectionAuth,
    tool: &str,
    raw_arguments: &Value,
    args: ToolArgs,
) -> Value {
    let Some(request_id) = args.request_id().map(|s| s.to_string()) else {
        record_denied(
            core,
            Some(connection.id.as_str()),
            tool,
            McpResultClass::InvalidInput,
            Some("schema_rejected"),
        );
        emit_agent_activity(core, &connection.name, tool, None, McpResultClass::InvalidInput);
        return tool_error("invalid_input");
    };
    let request_hash = tool_request_hash(tool, raw_arguments);
    let conn_id = connection.id.clone();
    let conn_name = connection.name.clone();
    let allow_private = connection.allow_private;
    let allowed_snapshot = match core.with_conn(|conn| {
        let allowed = connection.allowed_folder_ids(conn)?;
        Ok(allowed)
    }) {
        Ok(v) => v,
        Err(_) => {
            record_denied(
                core,
                Some(conn_id.as_str()),
                tool,
                McpResultClass::InternalError,
                Some("internal_error"),
            );
            return tool_error("app_unavailable");
        }
    };
    let auth_for_tx = connection.clone();
    let outcome: ApiResult<WriteOutcome> = core.with_tx(|conn| {
        let existing: Option<IdemRecord> = conn
            .query_row(
                "SELECT tool, request_hash, response_json, expires_at FROM mcp_idempotency
                 WHERE connection_id = ?1 AND request_id = ?2",
                params![conn_id, request_id],
                |row| {
                    Ok(IdemRecord {
                        tool: row.get(0)?,
                        request_hash: row.get(1)?,
                        response_json: row.get(2)?,
                        expires_at: row.get(3)?,
                    })
                },
            )
            .optional()?;
        if let Some(record) = existing {
            if record.expires_at <= now_iso() {
                conn.execute(
                    "DELETE FROM mcp_idempotency WHERE connection_id = ?1 AND request_id = ?2",
                    params![conn_id, request_id],
                )?;
            } else if record.tool == tool && record.request_hash == request_hash {
                record_audit_allowed(
                    conn,
                    Some(conn_id.as_str()),
                    tool,
                    None,
                    McpResultClass::IdempotentReplay,
                )?;
                let response: Value = serde_json::from_str(&record.response_json)
                    .unwrap_or_else(|_| json!({}));
                return Ok(WriteOutcome::Replay { response });
            } else {
                audit::insert_mcp_audit(
                    conn,
                    Some(conn_id.as_str()),
                    tool,
                    None,
                    McpResultClass::IdempotencyConflict,
                    McpPermissionResult::Allowed,
                    Some("idempotency_conflict"),
                )?;
                return Ok(WriteOutcome::Conflict);
            }
        }
        let mutation: Result<WriteOutcome, ApiError> = (|| {
            match &args {
                ToolArgs::SearchItems { .. } => Err(ApiError::internal()),
                ToolArgs::NoteCreate {
                    title,
                    markdown_body,
                    folder_id,
                    tags,
                    ..
                } => {
                    if !allowed_snapshot.contains(folder_id) {
                        return Ok(WriteOutcome::Denied(ToolFailure::forbidden_folder(
                            "folder_out_of_scope",
                        )));
                    }
                    let folder = match repo::get_folder_optional(conn, folder_id)? {
                        Some(f) if f.scope == FolderScope::Workspace => f,
                        _ => {
                            return Ok(WriteOutcome::Denied(ToolFailure::forbidden_folder(
                                "folder_scope",
                            )));
                        }
                    };
                    if folder.sensitivity == Sensitivity::Private && !allow_private {
                        return Ok(WriteOutcome::Denied(ToolFailure::forbidden_folder(
                            "private_not_allowed",
                        )));
                    }
                    if let Err(f) = validate_tag_names(tags) {
                        return Ok(WriteOutcome::Denied(f));
                    }
                    let input = NoteCreateInput {
                        title: title.clone(),
                        markdown_body: markdown_body.clone(),
                        folder_id: Some(folder_id.clone()),
                        tag_ids: Vec::new(),
                        sensitivity: None,
                        favorite: false,
                        pinned: false,
                    };
                    let id = match notes::create_note_tx(
                        conn,
                        &input,
                        SourceKind::Mcp,
                        Some(auth_for_tx.id.as_str()),
                    ) {
                        Ok(id) => id,
                        Err(e) => match map_validation_error(e)? {
                            failure => return Ok(WriteOutcome::Denied(failure)),
                        },
                    };
                    if !tags.is_empty() {
                        let mut tag_ids = Vec::new();
                        for name in tags {
                            tag_ids.push(repo::ensure_tag_by_name(
                                conn,
                                name,
                                FolderScope::Workspace,
                            )?);
                        }
                        repo::set_item_tags(conn, &id, &tag_ids, FolderScope::Workspace)?;
                    }
                    let response = json!({ "id": id, "type": "note", "status": "created" });
                    insert_idempotency(conn, &conn_id, &request_id, tool, &request_hash, &response)?;
                    record_audit_allowed(conn, Some(conn_id.as_str()), tool, Some(id.as_str()), McpResultClass::Success)?;
                    Ok(WriteOutcome::Success {
                        response,
                        audit_item_id: Some(id.clone()),
                        event_item_id: Some(id),
                        inbox_kind: None,
                    })
                }
                ToolArgs::NoteAppend {
                    item_id,
                    append_text,
                    expected_version,
                    ..
                } => {
                    if validate_uuid(item_id, "笔记").is_err() {
                        return Ok(WriteOutcome::Denied(ToolFailure::invalid_input(
                            "validation",
                        )));
                    }
                    let item = match repo::get_item_optional(conn, item_id)? {
                        Some(i) if i.deleted_at.is_none() && i.item_type == ItemType::Note => i,
                        _ => {
                            return Ok(WriteOutcome::Denied(ToolFailure {
                                error_code: "not_found",
                                result_class: McpResultClass::NotFound,
                                detail: Some("not_found"),
                            }));
                        }
                    };
                    let folder_ok = match item.folder_id.as_deref() {
                        Some(fid) => {
                            allowed_snapshot.contains(&fid.to_string())
                                && repo::get_folder_optional(conn, fid)?
                                    .map(|f| f.scope == FolderScope::Workspace)
                                    .unwrap_or(false)
                        }
                        None => false,
                    };
                    if !folder_ok {
                        return Ok(WriteOutcome::Denied(ToolFailure::forbidden_folder(
                            "folder_out_of_scope",
                        )));
                    }
                    let effective = repo::effective_sensitivity(conn, &item)?;
                    if effective == Sensitivity::Private && !allow_private {
                        return Ok(WriteOutcome::Denied(ToolFailure::forbidden_folder(
                            "private_not_allowed",
                        )));
                    }
                    if item.version != *expected_version {
                        return Ok(WriteOutcome::Denied(ToolFailure {
                            error_code: "version_conflict",
                            result_class: McpResultClass::VersionConflict,
                            detail: Some("version_mismatch"),
                        }));
                    }
                    let new_version = match notes::append_note_tx(
                        conn,
                        item_id,
                        append_text,
                        *expected_version,
                        &auth_for_tx.id,
                    ) {
                        Ok(v) => v,
                        Err(e) => match map_validation_error(e)? {
                            failure => return Ok(WriteOutcome::Denied(failure)),
                        },
                    };
                    let response = json!({
                        "id": item_id,
                        "type": "note",
                        "status": "appended",
                        "version": new_version
                    });
                    insert_idempotency(conn, &conn_id, &request_id, tool, &request_hash, &response)?;
                    record_audit_allowed(
                        conn,
                        Some(conn_id.as_str()),
                        tool,
                        Some(item_id.as_str()),
                        McpResultClass::Success,
                    )?;
                    Ok(WriteOutcome::Success {
                        response,
                        audit_item_id: Some(item_id.clone()),
                        event_item_id: Some(item_id.clone()),
                        inbox_kind: None,
                    })
                }
                ToolArgs::SoftwareCreate {
                    name,
                    software_kind,
                    website,
                    download_url,
                    platforms,
                    category,
                    purpose,
                    tags,
                    folder_id,
                    ..
                } => {
                    if !allowed_snapshot.contains(folder_id) {
                        return Ok(WriteOutcome::Denied(ToolFailure::forbidden_folder(
                            "folder_out_of_scope",
                        )));
                    }
                    let folder = match repo::get_folder_optional(conn, folder_id)? {
                        Some(f) if f.scope == FolderScope::Workspace => f,
                        _ => {
                            return Ok(WriteOutcome::Denied(ToolFailure::forbidden_folder(
                                "folder_scope",
                            )));
                        }
                    };
                    if folder.sensitivity == Sensitivity::Private && !allow_private {
                        return Ok(WriteOutcome::Denied(ToolFailure::forbidden_folder(
                            "private_not_allowed",
                        )));
                    }
                    if let Err(f) = validate_tag_names(tags) {
                        return Ok(WriteOutcome::Denied(f));
                    }
                    let kind = match SoftwareKind::parse(software_kind) {
                        Some(k) => k,
                        None => {
                            return Ok(WriteOutcome::Denied(ToolFailure::invalid_input(
                                "validation",
                            )));
                        }
                    };
                    let create_req = SoftwareCreateRequest {
                        name: name.clone(),
                        software_kind: kind,
                        website: website.clone(),
                        download_url: download_url.clone(),
                        platforms: platforms.clone(),
                        category: category.clone(),
                        status: None,
                        rating: None,
                        purpose: purpose.clone(),
                        pros: None,
                        cons: None,
                        notes: None,
                        folder_id: Some(folder_id.clone()),
                        tag_ids: Vec::new(),
                        sensitivity: None,
                        favorite: None,
                        save_as_draft: Some(true),
                    };
                    let id = match software::create_software_tx(
                        conn,
                        &create_req,
                        SourceKind::Mcp,
                        Some(auth_for_tx.id.as_str()),
                        Some(true),
                    ) {
                        Ok(id) => id,
                        Err(e) => match map_validation_error(e)? {
                            failure => return Ok(WriteOutcome::Denied(failure)),
                        },
                    };
                    if !tags.is_empty() {
                        let mut tag_ids = Vec::new();
                        for tag in tags {
                            tag_ids.push(repo::ensure_tag_by_name(
                                conn,
                                tag,
                                FolderScope::Workspace,
                            )?);
                        }
                        repo::set_item_tags(conn, &id, &tag_ids, FolderScope::Workspace)?;
                    }
                    let workspace_allowed: Vec<String> = {
                        let mut out = Vec::new();
                        for fid in &allowed_snapshot {
                            if let Some(f) = repo::get_folder_optional(conn, fid)? {
                                if f.scope == FolderScope::Workspace {
                                    out.push(fid.clone());
                                }
                            }
                        }
                        out
                    };
                    let duplicates = software::duplicate_candidates_for(
                        conn,
                        name,
                        website.as_deref(),
                        Some(id.as_str()),
                        Some(workspace_allowed.as_slice()),
                        allow_private,
                    )?;
                    let response = json!({
                        "id": id,
                        "type": "software",
                        "status": "draft",
                        "possibleDuplicate": !duplicates.is_empty()
                    });
                    insert_idempotency(conn, &conn_id, &request_id, tool, &request_hash, &response)?;
                    record_audit_allowed(conn, Some(conn_id.as_str()), tool, Some(id.as_str()), McpResultClass::Success)?;
                    Ok(WriteOutcome::Success {
                        response,
                        audit_item_id: Some(id.clone()),
                        event_item_id: Some(id),
                        inbox_kind: Some("software_draft"),
                    })
                }
                ToolArgs::CredentialCreateDraft {
                    service_name,
                    credential_kind,
                    login_url,
                    username,
                    email,
                    tags,
                    folder_id,
                    ..
                } => {
                    if !core.is_unlocked() {
                        return Ok(WriteOutcome::Denied(ToolFailure {
                            error_code: "vault_locked",
                            result_class: McpResultClass::DeniedVaultLocked,
                            detail: Some("vault_locked"),
                        }));
                    }
                    if !allowed_snapshot.contains(folder_id) {
                        return Ok(WriteOutcome::Denied(ToolFailure::forbidden_folder(
                            "folder_out_of_scope",
                        )));
                    }
                    let folder = match repo::get_folder_optional(conn, folder_id)? {
                        Some(f) if f.scope == FolderScope::Vault => f,
                        _ => {
                            return Ok(WriteOutcome::Denied(ToolFailure::forbidden_folder(
                                "folder_scope",
                            )));
                        }
                    };
                    let _ = folder;
                    if let Err(f) = validate_tag_names(tags) {
                        return Ok(WriteOutcome::Denied(f));
                    }
                    let kind = match CredentialKind::parse(credential_kind) {
                        Some(k) => k,
                        None => {
                            return Ok(WriteOutcome::Denied(ToolFailure::invalid_input(
                                "validation",
                            )));
                        }
                    };
                    let vault_id = core
                        .vault
                        .lock()
                        .map_err(|_| ApiError::internal())?
                        .vault_id
                        .clone()
                        .unwrap_or_default();
                    let zero_dek = [0u8; 32];
                    let input = NewCredentialInput {
                        title: service_name.as_str(),
                        credential_kind: kind,
                        login_url: login_url.as_ref().map(|s| s.as_str()),
                        username: username.as_ref().map(|s| s.as_str()),
                        email: email.as_ref().map(|s| s.as_str()),
                        private_notes: "",
                        folder_id: Some(folder_id.as_str()),
                        tag_ids: &[],
                        fields: &[],
                        favorite: false,
                        source: SourceKind::Mcp,
                        source_connection_id: Some(auth_for_tx.id.as_str()),
                        status: CredentialStatus::DraftPendingCompletion,
                        vault_id: vault_id.as_str(),
                        dek: &zero_dek,
                    };
                    let id = match credentials::create_credential_tx(conn, &input) {
                        Ok(id) => id,
                        Err(e) => match map_validation_error(e)? {
                            failure => return Ok(WriteOutcome::Denied(failure)),
                        },
                    };
                    if !tags.is_empty() {
                        let mut tag_ids = Vec::new();
                        for tag in tags {
                            tag_ids.push(repo::ensure_tag_by_name(conn, tag, FolderScope::Vault)?);
                        }
                        repo::set_item_tags(conn, &id, &tag_ids, FolderScope::Vault)?;
                    }
                    let response = json!({
                        "id": id,
                        "type": "credential",
                        "status": "draft_pending_completion"
                    });
                    insert_idempotency(conn, &conn_id, &request_id, tool, &request_hash, &response)?;
                    record_audit_allowed(
                        conn,
                        Some(conn_id.as_str()),
                        tool,
                        Some(id.as_str()),
                        McpResultClass::Success,
                    )?;
                    Ok(WriteOutcome::Success {
                        response,
                        audit_item_id: Some(id.clone()),
                        event_item_id: None,
                        inbox_kind: Some("credential_draft"),
                    })
                }
            }
        })();
        mutation
    });

    match outcome {
        Ok(WriteOutcome::Success {
            response,
            audit_item_id: _,
            event_item_id,
            inbox_kind,
        }) => {
            emit_agent_activity(core, &conn_name, tool, event_item_id, McpResultClass::Success);
            if let Some(kind) = inbox_kind {
                let _ = core.emit(
                    "inbox_changed",
                    serde_json::json!({ "kind": kind }),
                );
            }
            tool_success(response)
        }
        Ok(WriteOutcome::Replay { response }) => {
            emit_agent_activity(
                core,
                &conn_name,
                tool,
                None,
                McpResultClass::IdempotentReplay,
            );
            tool_success(response)
        }
        Ok(WriteOutcome::Conflict) => {
            emit_agent_activity(
                core,
                &conn_name,
                tool,
                None,
                McpResultClass::IdempotencyConflict,
            );
            tool_error("idempotency_conflict")
        }
        Ok(WriteOutcome::Denied(failure)) => {
            record_denied(
                core,
                Some(conn_id.as_str()),
                tool,
                failure.result_class,
                failure.detail,
            );
            emit_agent_activity(core, &conn_name, tool, None, failure.result_class);
            tool_error(failure.error_code)
        }
        Err(_) => {
            record_denied(
                core,
                Some(conn_id.as_str()),
                tool,
                McpResultClass::InternalError,
                Some("internal_error"),
            );
            emit_agent_activity(core, &conn_name, tool, None, McpResultClass::InternalError);
            tool_error("app_unavailable")
        }
    }
}
