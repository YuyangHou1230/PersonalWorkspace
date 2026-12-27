use crate::db::{open_and_migrate, MigrationInfo, WorkspacePaths};
use crate::domain::*;
use crate::dto::{
    AiMessageDto, BackupStatusResponse, NoteDetailDto, SoftwareDetailDto, VaultStatusResponse,
};
use crate::error::{ApiError, ApiResult};
use crate::events::{
    AppStatusPayload, BackupStatusPayload, EventSink, VaultLockedPayload,
    VaultStatusEventPayload, VaultUnlockedPayload,
};
use crate::security::{self, clipboard_clear_if_matches};
use rusqlite::{Connection, TransactionBehavior};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicI64, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

pub struct AiRuntimeConfig {
    pub provider_name: String,
    pub base_url: String,
    pub model: String,
}

pub trait AiTransport: Send + Sync {
    fn chat(
        &self,
        config: &AiRuntimeConfig,
        api_key: &str,
        messages: &[AiMessageDto],
        purpose: &str,
    ) -> ApiResult<String>;

    fn list_models(&self, _base_url: &str, _api_key: Option<&str>) -> ApiResult<Vec<String>> {
        Err(ApiError::from_code("AI_PROVIDER_ERROR"))
    }
}

pub struct VaultSession {
    pub initialized: bool,
    pub unlocked: bool,
    pub vault_id: Option<String>,
    pub dek: Option<Zeroizing<[u8; 32]>>,
    pub backup_key: Option<Zeroizing<[u8; 32]>>,
    pub unlocked_at: Option<String>,
    pub auto_lock_at: Option<String>,
    pub last_activity: Option<Instant>,
    pub envelope_version: Option<i64>,
    pub rotated_at: Option<String>,
    pub auto_lock_minutes: i64,
    pub failed_attempts: u32,
    pub backoff_until: Option<Instant>,
}

impl VaultSession {
    pub fn locked_default() -> Self {
        Self {
            initialized: false,
            unlocked: false,
            vault_id: None,
            dek: None,
            backup_key: None,
            unlocked_at: None,
            auto_lock_at: None,
            last_activity: None,
            envelope_version: None,
            rotated_at: None,
            auto_lock_minutes: 5,
            failed_attempts: 0,
            backoff_until: None,
        }
    }

    pub fn vault_state(&self) -> VaultState {
        if !self.initialized {
            VaultState::Uninitialized
        } else if self.unlocked && self.dek.is_some() {
            VaultState::Unlocked
        } else {
            VaultState::Locked
        }
    }

    pub fn clear_keys(&mut self) {
        self.unlocked = false;
        self.dek = None;
        self.backup_key = None;
        self.unlocked_at = None;
        self.auto_lock_at = None;
        self.last_activity = None;
    }

    pub fn dek_ref(&self) -> ApiResult<&[u8; 32]> {
        if !self.unlocked {
            return Err(ApiError::vault_locked());
        }
        self.dek
            .as_deref()
            .ok_or_else(ApiError::vault_locked)
    }

    pub fn backup_key_ref(&self) -> ApiResult<&[u8; 32]> {
        if !self.unlocked {
            return Err(ApiError::vault_locked());
        }
        self.backup_key
            .as_deref()
            .ok_or_else(ApiError::vault_locked)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreviewState {
    Previewed,
    Sending,
    Used,
    Cancelled,
}

pub struct PendingPreview {
    pub id: String,
    pub created_at: Instant,
    pub expires_at: Instant,
    pub state: PreviewState,
    pub provider_name: String,
    pub model: String,
    pub purpose: AiPurpose,
    pub field_names: Vec<String>,
    pub messages: Vec<AiMessageDto>,
    pub item_id: Option<String>,
    pub item_version: Option<i64>,
    pub allow_private: bool,
    pub total_chars: i64,
}

pub struct AiSuggestion {
    pub id: String,
    pub content: String,
    pub provider_name: String,
    pub model: String,
    pub purpose: AiPurpose,
    pub item_id: Option<String>,
    pub generated_at: String,
    pub expires_at: Instant,
    pub applied: bool,
}

#[derive(Debug, Clone)]
pub struct ExportPlan {
    pub id: String,
    pub created_at: Instant,
    pub expires_at: Instant,
    pub scope_kind: String,
    pub item_ids: Vec<String>,
    pub include_private_ids: Vec<String>,
    pub items: Vec<ExportPlanItem>,
    pub total_attachments: i64,
    pub total_bytes: i64,
    pub running: bool,
}

#[derive(Debug, Clone)]
pub struct ExportPlanItem {
    pub item_id: String,
    pub item_type: ItemType,
    pub title: String,
    pub effective_sensitivity: Sensitivity,
    pub included_reason: String,
    pub version: i64,
    pub attachments: Vec<ExportPlanAttachment>,
}

#[derive(Debug, Clone)]
pub struct ExportPlanAttachment {
    pub attachment_id: String,
    pub original_name: String,
    pub sha256: String,
    pub size_bytes: i64,
    pub content_type: String,
}

pub struct ClipboardEntry {
    pub generation: u64,
    pub secret: Zeroizing<String>,
}

pub struct RestorePreviewEntry {
    pub id: String,
    pub staging_dir: std::path::PathBuf,
    pub created_at: Instant,
    pub summary: crate::dto::RestorePreviewResponse,
}

#[derive(Debug, Clone)]
pub struct BackupRuntime {
    pub running: bool,
    pub needs_unlock: bool,
    pub last_state: BackupState,
}

impl Default for BackupRuntime {
    fn default() -> Self {
        Self {
            running: false,
            needs_unlock: false,
            last_state: BackupState::Never,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ShortcutState {
    pub accelerator: String,
    pub registered: bool,
    pub error_code: Option<String>,
}

pub enum ShortcutCommand {
    Register {
        accelerator: String,
        reply: std::sync::mpsc::SyncSender<ApiResult<()>>,
    },
    Shutdown,
}

pub struct AppCore {
    pub paths: WorkspacePaths,
    pub db: Mutex<Connection>,
    pub vault: Mutex<VaultSession>,
    pub previews: Mutex<HashMap<String, PendingPreview>>,
    pub suggestions: Mutex<HashMap<String, AiSuggestion>>,
    pub export_plans: Mutex<HashMap<String, ExportPlan>>,
    pub restore_previews: Mutex<HashMap<String, RestorePreviewEntry>>,
    pub clipboard_last: Arc<Mutex<Option<ClipboardEntry>>>,
    pub clipboard_generation: Arc<AtomicU64>,
    pub ai_transport: Arc<dyn AiTransport>,
    pub event_sink: Arc<dyn EventSink>,
    pub app_version: String,
    pub migration: Mutex<MigrationInfo>,
    pub backup_runtime: Mutex<BackupRuntime>,
    pub shortcut: Arc<Mutex<ShortcutState>>,
    pub shortcut_tx: Mutex<Option<std::sync::mpsc::Sender<ShortcutCommand>>>,
    pub audit_cleanup_counter: AtomicUsize,
    pub last_cleanup_day: AtomicI64,
}

pub struct AppState {
    core_result: Result<Arc<AppCore>, ApiError>,
}

impl AppState {
    pub fn new(core_result: Result<Arc<AppCore>, ApiError>) -> Self {
        Self { core_result }
    }

    pub fn core(&self) -> ApiResult<Arc<AppCore>> {
        self.core_result.clone()
    }
}

impl AppCore {
    pub fn open(
        paths: WorkspacePaths,
        event_sink: Arc<dyn EventSink>,
        ai_transport: Arc<dyn AiTransport>,
        app_version: String,
    ) -> ApiResult<Self> {
        paths.ensure_dirs()?;
        // Recover an interrupted restore (if any) before opening the database.
        crate::service::backup::recover_interrupted_restore_paths(&paths)?;
        crate::service::backup::cleanup_stale_restore_paths(&paths);
        let (conn, migration) = open_and_migrate(&paths)?;
        let auto_lock_minutes = crate::repo::get_setting_i64(&conn, "auto_lock_minutes", 5);
        let mut session = VaultSession::locked_default();
        session.auto_lock_minutes = auto_lock_minutes;
        if let Some(envelope) = crate::repo::get_vault_envelope_optional(&conn)? {
            session.initialized = true;
            session.vault_id = Some(envelope.vault_id);
            session.envelope_version = Some(envelope.envelope_version);
            session.rotated_at = envelope.rotated_at;
        }
        let shortcut_accelerator =
            crate::repo::get_setting_string(&conn, "capture_shortcut", "Ctrl+Alt+Space");
        let core = Self {
            paths,
            db: Mutex::new(conn),
            vault: Mutex::new(session),
            previews: Mutex::new(HashMap::new()),
            suggestions: Mutex::new(HashMap::new()),
            export_plans: Mutex::new(HashMap::new()),
            restore_previews: Mutex::new(HashMap::new()),
            clipboard_last: Arc::new(Mutex::new(None)),
            clipboard_generation: Arc::new(AtomicU64::new(0)),
            ai_transport,
            event_sink,
            app_version,
            migration: Mutex::new(migration),
            backup_runtime: Mutex::new(BackupRuntime::default()),
            shortcut: Arc::new(Mutex::new(ShortcutState {
                accelerator: shortcut_accelerator,
                registered: false,
                error_code: None,
            })),
            shortcut_tx: Mutex::new(None),
            audit_cleanup_counter: AtomicUsize::new(0),
            last_cleanup_day: AtomicI64::new(0),
        };
        core.emit_app_status();
        Ok(core)
    }

    pub fn with_conn<T>(&self, f: impl FnOnce(&Connection) -> ApiResult<T>) -> ApiResult<T> {
        let guard = self
            .db
            .lock()
            .map_err(|_| ApiError::internal())?;
        f(&guard)
    }

    pub fn with_tx<T>(&self, f: impl FnOnce(&Connection) -> ApiResult<T>) -> ApiResult<T> {
        let mut guard = self
            .db
            .lock()
            .map_err(|_| ApiError::internal())?;
        let tx = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let out = f(&tx)?;
        tx.commit()?;
        Ok(out)
    }

    pub fn emit(&self, event: &str, payload: serde_json::Value) {
        self.event_sink.emit(event, payload);
    }

    pub fn emit_vault_status(&self) {
        if let Ok(status) = self.vault_status_snapshot() {
            let locked = status.vault_state != VaultState::Unlocked;
            let payload = VaultStatusEventPayload {
                locked,
                auto_lock_at: if locked { None } else { status.auto_lock_at },
            };
            if let Ok(value) = serde_json::to_value(payload) {
                self.emit("vault_status", value);
            }
        }
    }

    pub fn vault_status_snapshot(&self) -> ApiResult<VaultStatusResponse> {
        let session = self.vault.lock().map_err(|_| ApiError::internal())?;
        let retry_after_ms = session.backoff_until.and_then(|until| {
            let now = Instant::now();
            if until > now {
                Some(until.duration_since(now).as_millis() as i64)
            } else {
                None
            }
        });
        Ok(VaultStatusResponse {
            vault_state: session.vault_state(),
            auto_lock_minutes: session.auto_lock_minutes,
            unlocked_at: session.unlocked_at.clone(),
            auto_lock_at: session.auto_lock_at.clone(),
            retry_after_ms,
            envelope_version: session.envelope_version,
            rotated_at: session.rotated_at.clone(),
        })
    }

    pub fn touch_user_activity(&self) {
        if let Ok(mut session) = self.vault.lock() {
            if session.unlocked {
                let now = Instant::now();
                session.last_activity = Some(now);
                session.auto_lock_at = Some(
                    (chrono::Utc::now()
                        + chrono::Duration::minutes(session.auto_lock_minutes.max(1)))
                    .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                );
            }
        }
    }

    pub fn is_unlocked(&self) -> bool {
        self.vault
            .lock()
            .map(|s| s.unlocked && s.dek.is_some())
            .unwrap_or(false)
    }

    pub fn require_unlocked(&self) -> ApiResult<()> {
        let session = self.vault.lock().map_err(|_| ApiError::internal())?;
        if !session.initialized {
            return Err(ApiError::vault_not_initialized());
        }
        if !session.unlocked || session.dek.is_none() {
            return Err(ApiError::vault_locked());
        }
        Ok(())
    }

    pub fn lock_vault(&self, reason: VaultLockReason) -> ApiResult<VaultStatusResponse> {
        let locked_at = now_iso();
        {
            let mut session = self.vault.lock().map_err(|_| ApiError::internal())?;
            let was_unlocked = session.unlocked;
            session.clear_keys();
            if was_unlocked {
                self.clipboard_generation.fetch_add(1, Ordering::SeqCst);
                let last = self.clipboard_last.lock().ok().and_then(|mut g| g.take());
                if let Some(entry) = last {
                    let text = entry.secret.to_string();
                    std::thread::spawn(move || {
                        let _ = clipboard_clear_if_matches(&text);
                    });
                }
            }
        }
        let _ = self.emit(
            "vault_locked",
            serde_json::to_value(VaultLockedPayload {
                reason: reason.as_str(),
                locked_at,
            })
            .unwrap_or_default(),
        );
        self.emit_vault_status();
        self.vault_status_snapshot()
    }

    pub fn emit_vault_unlocked(&self) {
        let unlocked_at = now_iso();
        let _ = self.emit(
            "vault_unlocked",
            serde_json::to_value(VaultUnlockedPayload { unlocked_at }).unwrap_or_default(),
        );
        self.emit_vault_status();
    }

    pub fn emit_backup_status(&self) {
        if let Ok(status) = crate::service::backup::backup_status(self) {
            let (state, error) = match status.state {
                BackupState::Running => ("running", None),
                BackupState::Succeeded => ("success", None),
                BackupState::Failed => (
                    "failed",
                    Some(
                        status
                            .last_error_code
                            .clone()
                            .unwrap_or_else(|| "BACKUP_FAILED".to_string()),
                    ),
                ),
                BackupState::NeedsUnlock => ("failed", Some("VAULT_LOCKED".to_string())),
                BackupState::Never => ("idle", status.last_error_code.clone()),
            };
            let _ = self.emit(
                "backup_status",
                serde_json::to_value(BackupStatusPayload {
                    state,
                    last_success_at: status.last_success_at,
                    error,
                })
                .unwrap_or_default(),
            );
        }
    }

    pub fn emit_app_status(&self) {
        let _ = self.emit(
            "app_status",
            serde_json::to_value(AppStatusPayload {
                online: crate::platform::network_available(),
            })
            .unwrap_or_default(),
        );
    }

    pub fn emit_item_changed(&self, id: &str, item_type: ItemType) {
        if item_type == ItemType::Credential && !self.is_unlocked() {
            return;
        }
        let _ = self.emit(
            "item_changed",
            serde_json::to_value(crate::events::ItemChangedPayload {
                id: id.to_string(),
                item_type: item_type.as_str(),
            })
            .unwrap_or_default(),
        );
    }

    pub fn touch_after_command(&self) {
        self.touch_user_activity();
    }
}

pub fn lock_if_idle(core: &AppCore) -> ApiResult<bool> {
    if platform_locked() {
        if core.is_unlocked() {
            let _ = core.lock_vault(VaultLockReason::SessionLock);
            return Ok(true);
        }
        return Ok(false);
    }
    let timeout_minutes = {
        let session = core.vault.lock().map_err(|_| ApiError::internal())?;
        if !session.unlocked {
            return Ok(false);
        }
        session.auto_lock_minutes.max(1)
    };
    let timeout = Duration::from_secs((timeout_minutes as u64) * 60);
    let app_idle = {
        let session = core.vault.lock().map_err(|_| ApiError::internal())?;
        session
            .last_activity
            .map(|t| t.elapsed())
            .unwrap_or_else(|| timeout)
    };
    let os_idle = Duration::from_millis(crate::platform::idle_milliseconds());
    if app_idle >= timeout || os_idle >= timeout {
        let _ = core.lock_vault(VaultLockReason::IdleTimeout);
        return Ok(true);
    }
    Ok(false)
}

fn platform_locked() -> bool {
    crate::platform::session_is_locked()
}

pub fn workspace_paths_for_root(root: &Path) -> WorkspacePaths {
    // root is the data dir; workspace lives under root/workspace
    WorkspacePaths::new(root)
}

pub fn next_audit_counter(core: &AppCore) -> usize {
    core.audit_cleanup_counter.fetch_add(1, Ordering::Relaxed)
}

pub fn replace_db_connection(core: &AppCore, new_conn: Connection) -> ApiResult<()> {
    let mut guard = core.db.lock().map_err(|_| ApiError::internal())?;
    *guard = new_conn;
    Ok(())
}

pub fn take_db_connection(core: &AppCore) -> ApiResult<Connection> {
    let mut guard = core.db.lock().map_err(|_| ApiError::internal())?;
    let old = std::mem::replace(&mut *guard, Connection::open_in_memory()?);
    Ok(old)
}

pub fn backup_status_placeholder() -> BackupStatusResponse {
    BackupStatusResponse {
        state: BackupState::Never,
        last_success_at: None,
        last_success_file_name: None,
        last_backup_size_bytes: None,
        last_error_code: None,
        last_error_at: None,
        backup_dir: String::new(),
        schedule_enabled: false,
        retention_count: 30,
        needs_unlock: false,
    }
}
