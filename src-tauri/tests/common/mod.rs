#![allow(dead_code)]

use personal_workspace_lib::db::WorkspacePaths;
use personal_workspace_lib::domain::*;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::error::{ApiError, ApiResult};
use personal_workspace_lib::events::EventSink;
use personal_workspace_lib::service::{credentials, notes, software, vault};
use personal_workspace_lib::state::{AiRuntimeConfig, AiTransport, AppCore};
use serde_json::Value;
use std::cell::RefCell;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

pub const TEST_MASTER_PASSWORD: &str =
    "PRD_SECRET_TEST_DO_NOT_USE_MASTER_PASSWORD_7f3a2c91";
pub const TEST_MASTER_PASSWORD_NEW: &str =
    "PRD_SECRET_TEST_DO_NOT_USE_MASTER_PASSWORD_9b4d1e77";
pub const TEST_CREDENTIAL_SECRET: &str =
    "PRD_SECRET_TEST_DO_NOT_USE_CREDENTIAL_SECRET_4c8e";
pub const TEST_CREDENTIAL_SECRET_NEW: &str =
    "PRD_SECRET_TEST_DO_NOT_USE_CREDENTIAL_SECRET_updated_91ab";

#[derive(Debug, Clone)]
pub struct CapturedCall {
    pub provider_name: String,
    pub model: String,
    pub purpose: String,
    pub messages: Vec<AiMessageDto>,
    pub had_api_key: bool,
}

pub struct MockAiTransport {
    pub calls: Mutex<Vec<CapturedCall>>,
    pub response: Mutex<Result<String, ApiError>>,
}

pub struct RecordingEventSink {
    pub events: Mutex<Vec<(String, Value)>>,
}

impl RecordingEventSink {
    pub fn new() -> Self {
        Self {
            events: Mutex::new(Vec::new()),
        }
    }
    pub fn snapshot(&self) -> Vec<(String, Value)> {
        self.events.lock().unwrap().clone()
    }
    pub fn clear(&self) {
        self.events.lock().unwrap().clear();
    }
}

impl EventSink for RecordingEventSink {
    fn emit(&self, event: &str, payload: Value) {
        self.events
            .lock()
            .unwrap()
            .push((event.to_string(), payload));
    }
}

impl MockAiTransport {
    pub fn new() -> Self {
        Self {
            calls: Mutex::new(Vec::new()),
            response: Mutex::new(Ok("{\"summary\":\"demo\"}".to_string())),
        }
    }
    pub fn set_ok(&self, content: &str) {
        *self.response.lock().unwrap() = Ok(content.to_string());
    }
    pub fn set_err(&self, err: ApiError) {
        *self.response.lock().unwrap() = Err(err);
    }
    pub fn call_count(&self) -> usize {
        self.calls.lock().unwrap().len()
    }
    pub fn last_call(&self) -> Option<CapturedCall> {
        self.calls.lock().unwrap().last().cloned()
    }
}

impl AiTransport for MockAiTransport {
    fn chat(
        &self,
        config: &AiRuntimeConfig,
        api_key: &str,
        messages: &[AiMessageDto],
        purpose: &str,
    ) -> ApiResult<String> {
        self.calls.lock().unwrap().push(CapturedCall {
            provider_name: config.provider_name.clone(),
            model: config.model.clone(),
            purpose: purpose.to_string(),
            messages: messages.to_vec(),
            had_api_key: !api_key.is_empty(),
        });
        self.response.lock().unwrap().clone()
    }
}

pub struct TestCore {
    pub data_dir: PathBuf,
    core_cell: RefCell<Option<Arc<AppCore>>>,
    pub ai: Arc<MockAiTransport>,
    pub sink: Arc<RecordingEventSink>,
}

impl TestCore {
    pub fn new() -> Self {
        let data_dir = std::env::temp_dir().join(format!(
            "pw-backend-test-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&data_dir).unwrap();
        Self::at(data_dir)
    }

    pub fn at(data_dir: PathBuf) -> Self {
        let ai = Arc::new(MockAiTransport::new());
        let sink = Arc::new(RecordingEventSink::new());
        let core = AppCore::open(
            WorkspacePaths::new(&data_dir),
            sink.clone() as Arc<dyn EventSink>,
            ai.clone() as Arc<dyn AiTransport>,
            "0.1.0-test".to_string(),
        )
        .unwrap();
        Self {
            data_dir,
            core_cell: RefCell::new(Some(Arc::new(core))),
            ai,
            sink,
        }
    }

    pub fn core(&self) -> Arc<AppCore> {
        self.core_cell.borrow().as_ref().unwrap().clone()
    }

    pub fn reopen(&self) {
        *self.core_cell.borrow_mut() = None;
        let core = AppCore::open(
            WorkspacePaths::new(&self.data_dir),
            self.sink.clone() as Arc<dyn EventSink>,
            self.ai.clone() as Arc<dyn AiTransport>,
            "0.1.0-test".to_string(),
        )
        .unwrap();
        *self.core_cell.borrow_mut() = Some(Arc::new(core));
    }

    pub fn setup_vault(&self) {
        vault::vault_setup(
            &self.core(),
            VaultSetupRequest {
                master_password: TEST_MASTER_PASSWORD.to_string(),
                master_password_confirm: TEST_MASTER_PASSWORD.to_string(),
            },
        )
        .unwrap();
    }

    pub fn unlock(&self) {
        vault::vault_unlock(
            &self.core(),
            VaultUnlockRequest {
                master_password: TEST_MASTER_PASSWORD.to_string(),
            },
        )
        .unwrap();
    }

    pub fn create_folder(
        &self,
        name: &str,
        scope: FolderScope,
        sensitivity: Sensitivity,
    ) -> FolderDto {
        personal_workspace_lib::service::organize::folder_create(
            &self.core(),
            FolderCreateRequest {
                name: name.to_string(),
                parent_id: None,
                scope,
                sensitivity,
            },
        )
        .unwrap()
    }

    pub fn create_note(&self, title: &str, body: &str) -> NoteDetailDto {
        notes::note_create(
            &self.core(),
            NoteCreateRequest {
                title: title.to_string(),
                markdown_body: body.to_string(),
                folder_id: None,
                tag_ids: Vec::new(),
                sensitivity: None,
                favorite: None,
                pinned: None,
            },
        )
        .unwrap()
    }

    pub fn create_credential(
        &self,
        title: &str,
        field_key: &str,
        value: &str,
    ) -> CredentialDetailDto {
        credentials::credential_create(
            &self.core(),
            CredentialCreateRequest {
                title: title.to_string(),
                credential_kind: CredentialKind::Login,
                login_url: Some("https://example.invalid/login".to_string()),
                username: Some("demo-user".to_string()),
                email: None,
                private_notes: None,
                folder_id: None,
                tag_ids: Vec::new(),
                fields: vec![SecretFieldInputDto {
                    field_key: field_key.to_string(),
                    label: "密码".to_string(),
                    field_type: SecretFieldType::Password,
                    value: value.to_string(),
                }],
                favorite: None,
            },
        )
        .unwrap()
    }

    pub fn create_software(&self, name: &str, website: Option<&str>) -> SoftwareDetailDto {
        software::software_create(
            &self.core(),
            SoftwareCreateRequest {
                name: name.to_string(),
                software_kind: SoftwareKind::Desktop,
                website: website.map(|s| s.to_string()),
                download_url: None,
                platforms: vec!["Windows".to_string()],
                category: Some("示例分类".to_string()),
                status: Some(SoftwareStatus::WantToTry),
                rating: None,
                purpose: Some("示例用途".to_string()),
                pros: None,
                cons: None,
                notes: None,
                folder_id: None,
                tag_ids: Vec::new(),
                sensitivity: None,
                favorite: None,
                save_as_draft: None,
            },
        )
        .unwrap()
        .item
    }
}

impl Drop for TestCore {
    fn drop(&mut self) {
        let _ = self.core_cell.borrow_mut().take();
        let _ = std::fs::remove_dir_all(&self.data_dir);
    }
}

pub fn tool_is_error(value: &Value) -> bool {
    value
        .get("isError")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

pub fn tool_payload(value: &Value) -> Option<Value> {
    if let Some(v) = value.get("structuredContent") {
        return Some(v.clone());
    }
    value
        .get("content")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("text"))
        .and_then(|t| t.as_str())
        .and_then(|t| serde_json::from_str::<Value>(t).ok())
}

pub fn tool_error_code(value: &Value) -> Option<String> {
    if !tool_is_error(value) {
        return None;
    }
    value
        .get("content")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("text"))
        .and_then(|t| t.as_str())
        .and_then(|t| serde_json::from_str::<Value>(t).ok())
        .and_then(|v| {
            v.get("errorCode")
                .and_then(|e| e.as_str())
                .map(|s| s.to_string())
        })
}

pub fn scan_dir_for_bytes(dir: &std::path::Path, needle: &[u8]) -> Vec<String> {
    let mut hits = Vec::new();
    fn walk(dir: &std::path::Path, needle: &[u8], hits: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, needle, hits);
            } else if let Ok(bytes) = std::fs::read(&path) {
                if bytes.windows(needle.len()).any(|w| w == needle) {
                    hits.push(path.to_string_lossy().to_string());
                }
            }
        }
    }
    walk(dir, needle, &mut hits);
    hits
}
