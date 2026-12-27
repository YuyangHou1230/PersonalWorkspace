use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApiError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

pub type ApiResult<T> = Result<T, ApiError>;

impl ApiError {
    pub fn new(code: &str, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            retryable,
        }
    }

    pub fn invalid_request() -> Self {
        Self::new("INVALID_REQUEST", "请求格式不受支持", false)
    }

    pub fn validation(message: impl Into<String>) -> Self {
        Self::new("VALIDATION_FAILED", message, false)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new("NOT_FOUND", message, false)
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new("CONFLICT", message, false)
    }

    pub fn version_conflict() -> Self {
        Self::new(
            "VERSION_CONFLICT",
            "内容已在其他位置更新，请重新加载后再保存",
            false,
        )
    }

    pub fn vault_locked() -> Self {
        Self::new("VAULT_LOCKED", "保险库已锁定，请先解锁后再操作", false)
    }

    pub fn vault_not_initialized() -> Self {
        Self::new("VAULT_NOT_INITIALIZED", "请先设置主密码并初始化保险库", false)
    }

    pub fn master_password_incorrect(message: impl Into<String>) -> Self {
        Self::new("MASTER_PASSWORD_INCORRECT", message, true)
    }

    pub fn internal() -> Self {
        Self::new("INTERNAL_ERROR", "内部错误，请查看诊断信息", false)
    }

    pub fn from_code(code: &str) -> Self {
        let (message, retryable) = match code {
            "INVALID_REQUEST" => ("请求格式不受支持", false),
            "VALIDATION_FAILED" => ("输入内容不符合要求", false),
            "NOT_FOUND" => ("未找到对应内容", false),
            "CONFLICT" => ("内容与现有数据冲突", false),
            "VERSION_CONFLICT" => ("内容已在其他位置更新，请重新加载后再保存", false),
            "FOLDER_CYCLE" => ("文件夹不能移动到自身或子文件夹内", false),
            "INVALID_PATH" => ("路径无效", false),
            "SENSITIVITY_SECRET_USE_VAULT" => ("秘密等级内容请在保险库中创建", false),
            "FOLDER_SCOPE_MISMATCH" => ("文件夹类型不匹配", false),
            "VAULT_NOT_INITIALIZED" => ("请先设置主密码并初始化保险库", false),
            "VAULT_ALREADY_INITIALIZED" => ("保险库已初始化", false),
            "VAULT_LOCKED" => ("保险库已锁定，请先解锁后再操作", false),
            "MASTER_PASSWORD_INCORRECT" => ("主密码不正确，请重试", true),
            "WEAK_MASTER_PASSWORD" => ("主密码不符合长度要求（至少 12 个字符）", false),
            "MASTER_PASSWORD_MISMATCH" => ("两次输入的主密码不一致", false),
            "MASTER_PASSWORD_UNCHANGED" => ("新主密码不能与当前主密码相同", false),
            "MASTER_PASSWORD_CHANGE_BACKUP_FAILED" => {
                ("主密码已恢复原状：新备份生成失败，请检查备份目录后重试", true)
            }
            "VAULT_INTEGRITY_ERROR" => ("保险库数据校验失败，无法解密", false),
            "ATTACHMENT_SECRET_UNSUPPORTED" => {
                ("秘密等级附件需同等级加密保护，当前版本暂不支持", false)
            }
            "ATTACHMENT_NOT_ALLOWED_FOR_CREDENTIAL" => ("凭据条目不支持普通附件", false),
            "ATTACHMENT_TOO_LARGE" => ("附件超过 25 MiB 限制", false),
            "ATTACHMENT_SOURCE_INVALID" => ("无法读取所选文件", false),
            "ATTACHMENT_NOT_FOUND" => ("未找到附件", false),
            "ATTACHMENT_PREVIEW_TOO_LARGE" => ("附件过大，无法内联预览", false),
            "ATTACHMENT_OPEN_FAILED" => ("无法调用系统程序打开附件", true),
            "CLIPBOARD_UNAVAILABLE" => ("无法访问系统剪贴板，请重试", true),
            "BACKUP_PASSWORD_INCORRECT" => ("备份主密码不正确", true),
            "BACKUP_CORRUPTED" => ("备份文件损坏或完整性校验失败", false),
            "BACKUP_UNSUPPORTED_VERSION" => ("备份格式版本不受支持", false),
            "BACKUP_TARGET_NOT_EMPTY" => ("当前工作区已有数据，不能覆盖恢复", false),
            "BACKUP_DIR_UNAVAILABLE" => ("备份目录不可写，请检查路径与权限", true),
            "BACKUP_PREVIEW_NOT_FOUND" => ("恢复预览不存在或已过期", false),
            "BACKUP_SNAPSHOT_FAILED" => ("无法生成一致的数据库快照，请重试", true),
            "BACKUP_RECOVERY_FAILED" => ("无法从中断的恢复操作中安全恢复工作区", false),
            "MIGRATION_FAILED" => ("数据库升级失败，已恢复迁移前快照", false),
            "MIGRATION_BACKUP_FAILED" => ("迁移前备份失败，已取消升级", false),
            "AI_NOT_CONFIGURED" => ("请先在设置中配置 AI 提供方", false),
            "AI_SECRET_FORBIDDEN" => ("秘密等级内容绝不能发送给 AI", false),
            "AI_PRIVATE_CONSENT_REQUIRED" => ("发送私人等级内容需要本次单独确认", false),
            "AI_PREVIEW_NOT_FOUND" => ("发送预览不存在", false),
            "AI_PREVIEW_EXPIRED" => ("发送预览已过期，请重新预览", false),
            "AI_PREVIEW_ALREADY_USED" => ("该预览已确认发送或已取消，不能重复发送", false),
            "AI_PREVIEW_CANCELLED" => ("发送已取消", false),
            "AI_PREVIEW_STALE" => ("内容已更新，请重新预览后再发送", false),
            "AI_PROVIDER_ERROR" => ("模型服务返回错误，请稍后重试", true),
            "AI_TIMEOUT" => ("模型请求超时，请稍后重试", true),
            "AI_RESPONSE_INVALID" => ("模型返回内容无法解析", true),
            "AI_SUGGESTION_NOT_FOUND" => ("建议不存在或已清理", false),
            "AI_SUGGESTION_EXPIRED" => ("建议已过期，请重新发送预览", false),
            "AI_SUGGESTION_ALREADY_APPLIED" => ("该建议已应用", false),
            "AI_APPLY_CONFLICT" => ("条目已更新，请重新预览后再应用", false),
            "AI_API_KEY_STORE_FAILED" => ("无法安全保存 API Key", false),
            "MCP_UNAUTHORIZED" => ("MCP 连接未授权或已失效", false),
            "MCP_FORBIDDEN" => ("当前连接无权执行该操作", false),
            "MCP_SCHEMA_REJECTED" => ("输入不符合要求", false),
            "MCP_VAULT_LOCKED" => ("请打开并解锁工作台", false),
            "MCP_IDEMPOTENCY_CONFLICT" => ("相同请求 ID 对应了不同内容", false),
            "EXPORT_PLAN_NOT_FOUND" => ("导出计划不存在或已过期", false),
            "EXPORT_PLAN_STALE" => ("所选内容已更新，请重新预览导出范围", false),
            "EXPORT_SCOPE_INVALID" => ("导出范围无效或条目不在所选范围内", false),
            "EXPORT_TARGET_NOT_EMPTY" => ("导出目录必须为空或不存在", false),
            "SHORTCUT_CONFLICT" => ("快捷键已被其他程序占用，请更换", false),
            "DB_BUSY" => ("本地数据暂时繁忙，请重试", true),
            "IO_ERROR" => ("文件读写失败，请检查权限与磁盘空间", true),
            "UNSUPPORTED_OPERATION" => ("当前版本不支持该操作", false),
            "INTERNAL_ERROR" => ("内部错误，请查看诊断信息", false),
            _ => ("内部错误，请查看诊断信息", false),
        };
        Self::new(code, message, retryable)
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ApiError {}

impl From<rusqlite::Error> for ApiError {
    fn from(err: rusqlite::Error) -> Self {
        if let rusqlite::Error::SqliteFailure(code, _) = &err {
            if code.code == rusqlite::ErrorCode::DatabaseBusy
                || code.code == rusqlite::ErrorCode::DatabaseLocked
            {
                return ApiError::from_code("DB_BUSY");
            }
        }
        ApiError::internal()
    }
}

impl From<std::io::Error> for ApiError {
    fn from(_: std::io::Error) -> Self {
        ApiError::from_code("IO_ERROR")
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(_: serde_json::Error) -> Self {
        ApiError::new("INTERNAL_ERROR", "内部错误，请查看诊断信息", false)
    }
}
