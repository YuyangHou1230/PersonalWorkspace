use crate::error::{ApiError, ApiResult};
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

macro_rules! string_enum {
    ($name:ident { $($variant:ident => $s:literal),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        pub enum $name {
            $(#[serde(rename = $s)] $variant),+
        }
        impl $name {
            pub fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $s),+
                }
            }
            pub fn parse(value: &str) -> Option<Self> {
                match value {
                    $($s => Some(Self::$variant),)+
                    _ => None,
                }
            }
        }
    };
}

string_enum!(ItemType {
    Note => "note",
    Software => "software",
    Credential => "credential",
});
string_enum!(Sensitivity {
    Normal => "normal",
    Private => "private",
    Secret => "secret",
});
string_enum!(SourceKind {
    User => "user",
    Mcp => "mcp",
    Ai => "ai",
    Import => "import",
    System => "system",
});
string_enum!(FolderScope {
    Workspace => "workspace",
    Vault => "vault",
});
string_enum!(NoteVersionCause {
    Create => "create",
    Autosave => "autosave",
    Manual => "manual",
    Restore => "restore",
    AiApplied => "ai_applied",
    McpAppend => "mcp_append",
});
string_enum!(NoteSaveCause {
    Autosave => "autosave",
    Manual => "manual",
});
string_enum!(SoftwareKind {
    Desktop => "desktop",
    WebService => "web_service",
    BrowserExtension => "browser_extension",
    AiTool => "ai_tool",
});
string_enum!(SoftwareStatus {
    WantToTry => "want_to_try",
    Using => "using",
    Deprecated => "deprecated",
});
string_enum!(CredentialKind {
    Login => "login",
    ApiKey => "api_key",
    Server => "server",
    License => "license",
    SecureNote => "secure_note",
    Other => "other",
});
string_enum!(CredentialStatus {
    DraftPendingCompletion => "draft_pending_completion",
    Confirmed => "confirmed",
});
string_enum!(SecretFieldType {
    Password => "password",
    TotpSecret => "totp_secret",
    RecoveryCodes => "recovery_codes",
    ApiKey => "api_key",
    LicenseKey => "license_key",
    Custom => "custom",
});
string_enum!(LinkRelation {
    RelatedNote => "related_note",
    RelatedSoftware => "related_software",
    RelatedCredential => "related_credential",
});
string_enum!(VaultState {
    Uninitialized => "uninitialized",
    Locked => "locked",
    Unlocked => "unlocked",
});
string_enum!(BackupState {
    Never => "never",
    Running => "running",
    Succeeded => "succeeded",
    Failed => "failed",
    NeedsUnlock => "needs_unlock",
});
string_enum!(BackupKind {
    Scheduled => "scheduled",
    Manual => "manual",
    PreMigration => "pre_migration",
    PostPasswordChange => "post_password_change",
});
string_enum!(BackupRecordStatus {
    Succeeded => "succeeded",
    Failed => "failed",
});
string_enum!(VaultLockReason {
    Manual => "manual",
    IdleTimeout => "idle_timeout",
    SessionLock => "session_lock",
    AppExit => "app_exit",
    MasterPasswordChanged => "master_password_changed",
});
string_enum!(McpScope {
    SearchItems => "search_items",
    NoteCreate => "note_create",
    NoteAppend => "note_append",
    SoftwareCreate => "software_create",
    CredentialCreateDraft => "credential_create_draft",
});
string_enum!(McpConnectionStatus {
    Active => "active",
    Expired => "expired",
    Revoked => "revoked",
});
string_enum!(McpResultClass {
    Success => "success",
    IdempotentReplay => "idempotent_replay",
    DeniedScope => "denied_scope",
    DeniedVaultLocked => "denied_vault_locked",
    ForbiddenFolder => "forbidden_folder",
    InvalidInput => "invalid_input",
    IdempotencyConflict => "idempotency_conflict",
    VersionConflict => "version_conflict",
    NotFound => "not_found",
    InternalError => "internal_error",
});
string_enum!(McpPermissionResult {
    Allowed => "allowed",
    Denied => "denied",
    NotApplicable => "not_applicable",
});
string_enum!(AiPurpose {
    NoteSummary => "note_summary",
    NoteTitle => "note_title",
    NoteTags => "note_tags",
    NoteTodo => "note_todo",
    SoftwareDraft => "software_draft",
});
string_enum!(AiLogPurpose {
    NoteSummary => "note_summary",
    NoteTitle => "note_title",
    NoteTags => "note_tags",
    NoteTodo => "note_todo",
    SoftwareDraft => "software_draft",
    ConnectionTest => "connection_test",
});
string_enum!(AiFieldSource {
    NoteTitle => "noteTitle",
    NoteBody => "noteBody",
    NoteSelection => "noteSelection",
    SoftwareField => "softwareField",
    UserText => "userText",
});
string_enum!(CredentialChangeAction {
    Created => "created",
    MetadataUpdated => "metadata_updated",
    SecretsUpdated => "secrets_updated",
    DraftCompleted => "draft_completed",
});
string_enum!(DraftKind {
    Software => "software",
    Credential => "credential",
});

pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub fn now_unix_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn validate_uuid(value: &str, label: &str) -> ApiResult<()> {
    if value.is_empty() || value.len() > 64 {
        return Err(ApiError::validation(format!("{label} 不是有效的标识")));
    }
    uuid::Uuid::parse_str(value)
        .map(|_| ())
        .map_err(|_| ApiError::validation(format!("{label} 不是有效的标识")))
}

pub fn char_count(value: &str) -> usize {
    value.chars().count()
}

pub fn has_forbidden_control_chars(value: &str, allow_newlines: bool) -> bool {
    value.chars().any(|c| {
        if allow_newlines && (c == '\n' || c == '\r' || c == '\t') {
            false
        } else {
            c.is_control()
        }
    })
}

pub fn validate_required_text(value: &str, label: &str, max_chars: usize) -> ApiResult<()> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(ApiError::validation(format!("{label} 不能为空")));
    }
    if char_count(value) > max_chars {
        return Err(ApiError::validation(format!("{label} 超过长度限制")));
    }
    if has_forbidden_control_chars(value, false) {
        return Err(ApiError::validation(format!("{label} 包含不允许的控制字符")));
    }
    Ok(())
}

pub fn validate_optional_text(value: &str, label: &str, max_chars: usize) -> ApiResult<()> {
    if char_count(value) > max_chars {
        return Err(ApiError::validation(format!("{label} 超过长度限制")));
    }
    if has_forbidden_control_chars(value, true) {
        return Err(ApiError::validation(format!("{label} 包含不允许的控制字符")));
    }
    Ok(())
}

pub fn validate_body(value: &str, label: &str, max_bytes: usize) -> ApiResult<()> {
    if value.len() > max_bytes {
        return Err(ApiError::validation(format!("{label} 超过大小限制")));
    }
    if value.contains('\0') {
        return Err(ApiError::validation(format!("{label} 包含不允许的字符")));
    }
    Ok(())
}

pub fn validate_url(value: &str, label: &str) -> ApiResult<()> {
    if value.len() > 2048 || has_forbidden_control_chars(value, false) {
        return Err(ApiError::validation(format!("{label} 不是有效的网址")));
    }
    let parsed = url::Url::parse(value)
        .map_err(|_| ApiError::validation(format!("{label} 不是有效的网址")))?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err(ApiError::validation(format!("{label} 仅支持 http/https"))),
    }
    if parsed.username() != "" || parsed.password().is_some() {
        return Err(ApiError::validation(format!(
            "{label} 不能包含用户名或密码"
        )));
    }
    Ok(())
}

pub fn validate_optional_url(value: &Option<String>, label: &str) -> ApiResult<()> {
    if let Some(v) = value {
        if !v.trim().is_empty() {
            validate_url(v, label)?;
        }
    }
    Ok(())
}

pub fn validate_iso_time(value: &str, label: &str) -> ApiResult<()> {
    chrono::DateTime::parse_from_rfc3339(value)
        .map(|_| ())
        .map_err(|_| ApiError::validation(format!("{label} 不是有效的时间")))
}

pub fn validate_secret_field_key(value: &str) -> ApiResult<()> {
    let mut chars = value.chars();
    match chars.next() {
        Some(c) if c.is_ascii_lowercase() => {}
        _ => return Err(ApiError::validation("秘密字段标识格式不正确")),
    }
    if value.len() > 64 {
        return Err(ApiError::validation("秘密字段标识过长"));
    }
    for c in chars {
        if !(c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') {
            return Err(ApiError::validation("秘密字段标识格式不正确"));
        }
    }
    Ok(())
}

pub fn normalize_name(value: &str) -> String {
    value
        .trim()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn normalize_url(value: &str) -> Option<String> {
    let parsed = url::Url::parse(value.trim()).ok()?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let host = parsed.host_str()?.to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_string();
    let path = parsed.path().trim_end_matches('/').to_lowercase();
    Some(format!("{}{}", host, path))
}

pub fn sanitize_file_name(name: &str) -> String {
    let base = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("attachment")
        .trim();
    let mut out: String = base
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        .take(200)
        .collect();
    while out.starts_with('.') {
        out.remove(0);
    }
    if out.trim().is_empty() {
        out = "attachment".to_string();
    }
    out
}

pub fn escape_like(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 8);
    for c in value.chars() {
        match c {
            '%' | '_' | '\\' => {
                out.push('\\');
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    out
}

pub fn escape_fts_phrase(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

pub fn is_valid_mcp_request_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn validate_sensitivity_for_note_or_software(
    value: Option<Sensitivity>,
) -> ApiResult<()> {
    if value == Some(Sensitivity::Secret) {
        return Err(ApiError::from_code("SENSITIVITY_SECRET_USE_VAULT"));
    }
    Ok(())
}

pub fn validate_limit_offset(limit: Option<i64>, offset: Option<i64>) -> ApiResult<(i64, i64)> {
    let limit = limit.unwrap_or(50);
    let offset = offset.unwrap_or(0);
    if !(1..=200).contains(&limit) {
        return Err(ApiError::validation("分页大小必须在 1 到 200 之间"));
    }
    if !(0..=1_000_000).contains(&offset) {
        return Err(ApiError::validation("分页偏移量超出范围"));
    }
    Ok((limit, offset))
}

pub fn path_is_forbidden_for_write(path: &std::path::Path) -> bool {
    if !path.is_absolute() {
        return true;
    }
    let text = path.to_string_lossy().to_lowercase();
    let forbidden_prefixes = [
        "c:\\windows",
        "c:\\program files",
        "c:\\program files (x86)",
        "c:\\programdata",
        "\\\\windows",
    ];
    forbidden_prefixes
        .iter()
        .any(|prefix| text == *prefix || text.starts_with(&format!("{prefix}\\")))
}
