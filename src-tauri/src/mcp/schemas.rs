use crate::domain::McpScope;
use serde_json::{json, Map, Value};

pub const TOOL_SEARCH_ITEMS: &str = "search_items";
pub const TOOL_NOTE_CREATE: &str = "note_create";
pub const TOOL_NOTE_APPEND: &str = "note_append";
pub const TOOL_SOFTWARE_CREATE: &str = "software_create";
pub const TOOL_CREDENTIAL_CREATE_DRAFT: &str = "credential_create_draft";

pub const ALL_TOOLS: [&str; 5] = [
    TOOL_SEARCH_ITEMS,
    TOOL_NOTE_CREATE,
    TOOL_NOTE_APPEND,
    TOOL_SOFTWARE_CREATE,
    TOOL_CREDENTIAL_CREATE_DRAFT,
];

pub fn scope_for_tool(name: &str) -> Option<McpScope> {
    match name {
        TOOL_SEARCH_ITEMS => Some(McpScope::SearchItems),
        TOOL_NOTE_CREATE => Some(McpScope::NoteCreate),
        TOOL_NOTE_APPEND => Some(McpScope::NoteAppend),
        TOOL_SOFTWARE_CREATE => Some(McpScope::SoftwareCreate),
        TOOL_CREDENTIAL_CREATE_DRAFT => Some(McpScope::CredentialCreateDraft),
        _ => None,
    }
}

fn request_id_schema() -> Value {
    json!({ "type": "string", "pattern": "^[A-Za-z0-9_-]{1,128}$" })
}

pub fn tool_definition(name: &str) -> Option<Value> {
    match name {
        TOOL_SEARCH_ITEMS => Some(json!({
            "name": TOOL_SEARCH_ITEMS,
            "description": "在已授权文件夹内搜索普通/私人笔记和软件（不含凭据与草稿）。",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "requestId": request_id_schema(),
                    "query": { "type": "string", "minLength": 1, "maxLength": 200 },
                    "types": { "type": "array", "items": { "enum": ["note", "software"] }, "maxItems": 2 },
                    "folderId": { "type": "string" },
                    "tagIds": { "type": "array", "items": { "type": "string" }, "maxItems": 20 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
                },
                "required": ["query"]
            }
        })),
        TOOL_NOTE_CREATE => Some(json!({
            "name": TOOL_NOTE_CREATE,
            "description": "在已授权文件夹内创建笔记。",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "requestId": request_id_schema(),
                    "title": { "type": "string", "minLength": 1, "maxLength": 300 },
                    "markdownBody": { "type": "string", "maxLength": 2097152 },
                    "folderId": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string", "minLength": 1, "maxLength": 50 }, "maxItems": 50 }
                },
                "required": ["requestId", "title", "markdownBody", "folderId"]
            }
        })),
        TOOL_NOTE_APPEND => Some(json!({
            "name": TOOL_NOTE_APPEND,
            "description": "向已授权范围内指定笔记追加文本；版本不匹配时拒绝。",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "requestId": request_id_schema(),
                    "itemId": { "type": "string" },
                    "appendText": { "type": "string", "minLength": 1, "maxLength": 1048576 },
                    "expectedVersion": { "type": "integer", "minimum": 1 }
                },
                "required": ["requestId", "itemId", "appendText", "expectedVersion"]
            }
        })),
        TOOL_SOFTWARE_CREATE => Some(json!({
            "name": TOOL_SOFTWARE_CREATE,
            "description": "在已授权文件夹内创建软件草稿，并提示是否可能重复（不返回已有条目详情）。",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "requestId": request_id_schema(),
                    "name": { "type": "string", "minLength": 1, "maxLength": 200 },
                    "softwareKind": { "enum": ["desktop", "web_service", "browser_extension", "ai_tool"] },
                    "website": { "type": "string", "maxLength": 2048 },
                    "downloadUrl": { "type": "string", "maxLength": 2048 },
                    "platforms": { "type": "array", "items": { "type": "string", "maxLength": 40 }, "maxItems": 20 },
                    "category": { "type": "string", "maxLength": 100 },
                    "purpose": { "type": "string", "maxLength": 32768 },
                    "tags": { "type": "array", "items": { "type": "string", "maxLength": 50 }, "maxItems": 50 },
                    "folderId": { "type": "string" }
                },
                "required": ["requestId", "name", "softwareKind", "folderId"]
            }
        })),
        TOOL_CREDENTIAL_CREATE_DRAFT => Some(json!({
            "name": TOOL_CREDENTIAL_CREATE_DRAFT,
            "description": "在已授权的保险库文件夹内创建不含任何秘密字段的账号草稿；需工作台已解锁并由本人补全。",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "requestId": request_id_schema(),
                    "serviceName": { "type": "string", "minLength": 1, "maxLength": 300 },
                    "credentialKind": { "enum": ["login", "api_key", "server", "license", "secure_note", "other"] },
                    "loginUrl": { "type": "string", "maxLength": 2048 },
                    "username": { "type": "string", "maxLength": 200 },
                    "email": { "type": "string", "maxLength": 254 },
                    "tags": { "type": "array", "items": { "type": "string", "maxLength": 50 }, "maxItems": 50 },
                    "folderId": { "type": "string" }
                },
                "required": ["requestId", "serviceName", "credentialKind", "folderId"]
            }
        })),
        _ => None,
    }
}

fn allowed_keys(name: &str) -> &'static [&'static str] {
    match name {
        TOOL_SEARCH_ITEMS => &[
            "requestId",
            "query",
            "types",
            "folderId",
            "tagIds",
            "limit",
        ],
        TOOL_NOTE_CREATE => &["requestId", "title", "markdownBody", "folderId", "tags"],
        TOOL_NOTE_APPEND => &["requestId", "itemId", "appendText", "expectedVersion"],
        TOOL_SOFTWARE_CREATE => &[
            "requestId",
            "name",
            "softwareKind",
            "website",
            "downloadUrl",
            "platforms",
            "category",
            "purpose",
            "tags",
            "folderId",
        ],
        TOOL_CREDENTIAL_CREATE_DRAFT => &[
            "requestId",
            "serviceName",
            "credentialKind",
            "loginUrl",
            "username",
            "email",
            "tags",
            "folderId",
        ],
        _ => &[],
    }
}

fn get_string(obj: &Map<String, Value>, key: &str, required: bool) -> Result<Option<String>, ()> {
    match obj.get(key) {
        None => {
            if required {
                Err(())
            } else {
                Ok(None)
            }
        }
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(()),
    }
}

fn get_string_array(obj: &Map<String, Value>, key: &str, max_items: usize) -> Result<Option<Vec<String>>, ()> {
    match obj.get(key) {
        None => Ok(None),
        Some(Value::Array(items)) => {
            if items.len() > max_items {
                return Err(());
            }
            let mut out = Vec::new();
            for item in items {
                match item {
                    Value::String(s) => out.push(s.clone()),
                    _ => return Err(()),
                }
            }
            Ok(Some(out))
        }
        Some(_) => Err(()),
    }
}

#[derive(Debug, Clone)]
pub enum ToolArgs {
    SearchItems {
        request_id: Option<String>,
        query: String,
        types: Vec<String>,
        folder_id: Option<String>,
        tag_ids: Vec<String>,
        limit: i64,
    },
    NoteCreate {
        request_id: String,
        title: String,
        markdown_body: String,
        folder_id: String,
        tags: Vec<String>,
    },
    NoteAppend {
        request_id: String,
        item_id: String,
        append_text: String,
        expected_version: i64,
    },
    SoftwareCreate {
        request_id: String,
        name: String,
        software_kind: String,
        website: Option<String>,
        download_url: Option<String>,
        platforms: Vec<String>,
        category: Option<String>,
        purpose: Option<String>,
        tags: Vec<String>,
        folder_id: String,
    },
    CredentialCreateDraft {
        request_id: String,
        service_name: String,
        credential_kind: String,
        login_url: Option<String>,
        username: Option<String>,
        email: Option<String>,
        tags: Vec<String>,
        folder_id: String,
    },
}

impl ToolArgs {
    pub fn request_id(&self) -> Option<&str> {
        match self {
            ToolArgs::SearchItems { request_id, .. } => request_id.as_deref(),
            ToolArgs::NoteCreate { request_id, .. } => Some(request_id),
            ToolArgs::NoteAppend { request_id, .. } => Some(request_id),
            ToolArgs::SoftwareCreate { request_id, .. } => Some(request_id),
            ToolArgs::CredentialCreateDraft { request_id, .. } => Some(request_id),
        }
    }
}

fn validate_request_id(obj: &Map<String, Value>, required: bool) -> Result<Option<String>, ()> {
    let id = get_string(obj, "requestId", required)?;
    if let Some(value) = &id {
        if !crate::domain::is_valid_mcp_request_id(value) {
            return Err(());
        }
    }
    Ok(id)
}

/// Strict allowlist parser. Any unknown field (including any secret-looking field)
/// is rejected without echoing the field name or value.
pub fn parse_tool_arguments(name: &str, arguments: &Value) -> Result<ToolArgs, ()> {
    let obj = arguments.as_object().ok_or(())?;
    let allowed = allowed_keys(name);
    if allowed.is_empty() {
        return Err(());
    }
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(());
        }
    }
    match name {
        TOOL_SEARCH_ITEMS => {
            let request_id = validate_request_id(obj, false)?;
            let query = get_string(obj, "query", true)?.ok_or(())?;
            if query.trim().is_empty() || query.chars().count() > 200 {
                return Err(());
            }
            let types = get_string_array(obj, "types", 2)?.unwrap_or_default();
            for t in &types {
                if t != "note" && t != "software" {
                    return Err(());
                }
            }
            let folder_id = get_string(obj, "folderId", false)?;
            let tag_ids = get_string_array(obj, "tagIds", 20)?.unwrap_or_default();
            let limit = match obj.get("limit") {
                None => 20i64,
                Some(Value::Number(n)) => n
                    .as_i64()
                    .filter(|v| (1..=50).contains(v))
                    .ok_or(())?,
                Some(_) => return Err(()),
            };
            Ok(ToolArgs::SearchItems {
                request_id,
                query,
                types,
                folder_id,
                tag_ids,
                limit,
            })
        }
        TOOL_NOTE_CREATE => {
            let request_id = validate_request_id(obj, true)?.ok_or(())?;
            let title = get_string(obj, "title", true)?.ok_or(())?;
            let markdown_body = get_string(obj, "markdownBody", true)?.ok_or(())?;
            let folder_id = get_string(obj, "folderId", true)?.ok_or(())?;
            let tags = get_string_array(obj, "tags", 50)?.unwrap_or_default();
            Ok(ToolArgs::NoteCreate {
                request_id,
                title,
                markdown_body,
                folder_id,
                tags,
            })
        }
        TOOL_NOTE_APPEND => {
            let request_id = validate_request_id(obj, true)?.ok_or(())?;
            let item_id = get_string(obj, "itemId", true)?.ok_or(())?;
            let append_text = get_string(obj, "appendText", true)?.ok_or(())?;
            let expected_version = match obj.get("expectedVersion") {
                Some(Value::Number(n)) => n.as_i64().filter(|v| *v >= 1).ok_or(())?,
                _ => return Err(()),
            };
            Ok(ToolArgs::NoteAppend {
                request_id,
                item_id,
                append_text,
                expected_version,
            })
        }
        TOOL_SOFTWARE_CREATE => {
            let request_id = validate_request_id(obj, true)?.ok_or(())?;
            let name = get_string(obj, "name", true)?.ok_or(())?;
            let software_kind = get_string(obj, "softwareKind", true)?.ok_or(())?;
            if !["desktop", "web_service", "browser_extension", "ai_tool"].contains(&software_kind.as_str()) {
                return Err(());
            }
            let website = get_string(obj, "website", false)?;
            let download_url = get_string(obj, "downloadUrl", false)?;
            let platforms = get_string_array(obj, "platforms", 20)?.unwrap_or_default();
            let category = get_string(obj, "category", false)?;
            let purpose = get_string(obj, "purpose", false)?;
            let tags = get_string_array(obj, "tags", 50)?.unwrap_or_default();
            let folder_id = get_string(obj, "folderId", true)?.ok_or(())?;
            Ok(ToolArgs::SoftwareCreate {
                request_id,
                name,
                software_kind,
                website,
                download_url,
                platforms,
                category,
                purpose,
                tags,
                folder_id,
            })
        }
        TOOL_CREDENTIAL_CREATE_DRAFT => {
            let request_id = validate_request_id(obj, true)?.ok_or(())?;
            let service_name = get_string(obj, "serviceName", true)?.ok_or(())?;
            let credential_kind = get_string(obj, "credentialKind", true)?.ok_or(())?;
            if !["login", "api_key", "server", "license", "secure_note", "other"]
                .contains(&credential_kind.as_str())
            {
                return Err(());
            }
            let login_url = get_string(obj, "loginUrl", false)?;
            let username = get_string(obj, "username", false)?;
            let email = get_string(obj, "email", false)?;
            let tags = get_string_array(obj, "tags", 50)?.unwrap_or_default();
            let folder_id = get_string(obj, "folderId", true)?.ok_or(())?;
            Ok(ToolArgs::CredentialCreateDraft {
                request_id,
                service_name,
                credential_kind,
                login_url,
                username,
                email,
                tags,
                folder_id,
            })
        }
        _ => Err(()),
    }
}

pub fn schemas_for_scopes(scopes: &[McpScope]) -> Vec<Value> {
    ALL_TOOLS
        .iter()
        .filter(|name| {
            scope_for_tool(name)
                .map(|scope| scopes.contains(&scope))
                .unwrap_or(false)
        })
        .filter_map(|name| tool_definition(name))
        .collect()
}
