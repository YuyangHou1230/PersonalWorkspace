mod common;

use common::{scan_dir_for_bytes, TestCore};
use personal_workspace_lib::db::WorkspacePaths;
use personal_workspace_lib::domain::*;
use personal_workspace_lib::dto::*;
use personal_workspace_lib::error::ApiError;
use personal_workspace_lib::events::NoopEventSink;
use personal_workspace_lib::security;
use personal_workspace_lib::service::{ai, backup, export, notes};
use personal_workspace_lib::state::AppCore;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const TEST_AI_KEY: &str = "PRD_SECRET_TEST_DO_NOT_USE_AI_KEY_0e9c";
const TEST_AI_KEY_B: &str = "PRD_SECRET_TEST_DO_NOT_USE_AI_KEY_SECOND_71b4";
const TEST_PROVIDER_BODY_MARKER: &str = "PRD_SECRET_TEST_DO_NOT_USE_PROVIDER_BODY_5a7d";

fn configure_ai(tc: &TestCore) {
    let res = ai::ai_config_set(
        &tc.core(),
        AiConfigSetRequest {
            provider_name: "mock-provider".to_string(),
            base_url: "http://127.0.0.1:9".to_string(),
            model: "mock-model".to_string(),
            api_key: Some(TEST_AI_KEY.to_string()),
            clear_api_key: None,
        },
    )
    .unwrap();
    assert!(res.configured);
    assert!(res.api_key_present);
    assert!(!serde_json::to_string(&res).unwrap().contains(TEST_AI_KEY));
}

fn preview_note(tc: &TestCore, note_id: &str, purpose: AiPurpose, allow_private: Option<bool>) -> AiPreviewResponse {
    ai::ai_preview_create(
        &tc.core(),
        AiPreviewCreateRequest {
            purpose,
            item_id: Some(note_id.to_string()),
            selected_fields: vec![AiSelectedFieldDto {
                source: AiFieldSource::NoteBody,
                field_name: None,
                text: None,
                label: "笔记正文".to_string(),
            }],
            allow_private,
        },
    )
    .unwrap()
}

#[test]
fn ai_preview_cancel_sends_nothing() {
    let tc = TestCore::new();
    configure_ai(&tc);
    let note = tc.create_note("AI 预览测试", "这是只应在本机预览的正文");
    let preview = preview_note(&tc, &note.id, AiPurpose::NoteSummary, None);
    assert_eq!(tc.ai.call_count(), 0);
    assert!(preview.messages.iter().any(|m| m.content.contains("这是只应在本机预览的正文")));
    let preview_json = serde_json::to_string(&preview).unwrap();
    assert!(!preview_json.contains(TEST_AI_KEY));
    assert!(!preview_json.contains("Authorization"));
    assert!(!preview_json.contains("Bearer"));
    ai::ai_preview_cancel(
        &tc.core(),
        AiPreviewCancelRequest {
            preview_id: preview.preview_id.clone(),
        },
    )
    .unwrap();
    let err = ai::ai_send_confirmed(
        &tc.core(),
        AiSendConfirmedRequest {
            preview_id: preview.preview_id,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "AI_PREVIEW_CANCELLED");
    assert_eq!(tc.ai.call_count(), 0, "cancel must never trigger a network call");
}

#[test]
fn ai_preview_snapshot_is_bound_and_stale_preview_requires_repreview() {
    let tc = TestCore::new();
    configure_ai(&tc);
    let note = tc.create_note("快照绑定测试", "预览时的正文");
    let preview = preview_note(&tc, &note.id, AiPurpose::NoteSummary, None);
    let saved = notes::note_save(
        &tc.core(),
        NoteSaveRequest {
            item_id: note.id.clone(),
            title: None,
            markdown_body: "笔记在预览后被修改".to_string(),
            base_version: note.version,
            cause: NoteSaveCause::Manual,
        },
    )
    .unwrap();
    let err = ai::ai_send_confirmed(
        &tc.core(),
        AiSendConfirmedRequest {
            preview_id: preview.preview_id,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "AI_PREVIEW_STALE");
    assert_eq!(tc.ai.call_count(), 0, "stale preview must not send");
    let preview2 = preview_note(&tc, &note.id, AiPurpose::NoteSummary, None);
    assert!(preview2
        .messages
        .iter()
        .any(|m| m.content.contains("笔记在预览后被修改")));
    let sent = ai::ai_send_confirmed(
        &tc.core(),
        AiSendConfirmedRequest {
            preview_id: preview2.preview_id,
        },
    )
    .unwrap();
    assert!(!sent.content.is_empty());
    assert_eq!(tc.ai.call_count(), 1);
    let after = notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: note.id,
        },
    )
    .unwrap();
    assert_eq!(after.version, saved.version);
}

#[test]
fn ai_send_requires_confirm_once_and_apply_creates_new_version() {
    let tc = TestCore::new();
    configure_ai(&tc);
    let note = tc.create_note("AI 应用测试", "原始正文");
    tc.ai.set_ok("{\"summary\":\"这是 AI 摘要内容\"}");
    let preview = preview_note(&tc, &note.id, AiPurpose::NoteSummary, None);
    let suggestion = ai::ai_send_confirmed(
        &tc.core(),
        AiSendConfirmedRequest {
            preview_id: preview.preview_id.clone(),
        },
    )
    .unwrap();
    assert_eq!(tc.ai.call_count(), 1);
    let captured = tc.ai.last_call().unwrap();
    assert_eq!(captured.purpose, "note_summary");
    assert!(captured.had_api_key);
    assert!(!serde_json::to_string(&captured.messages).unwrap().contains(TEST_AI_KEY));
    let second = ai::ai_send_confirmed(
        &tc.core(),
        AiSendConfirmedRequest {
            preview_id: preview.preview_id,
        },
    )
    .unwrap_err();
    assert_eq!(second.code, "AI_PREVIEW_ALREADY_USED");
    assert_eq!(tc.ai.call_count(), 1);

    let applied = ai::ai_apply_suggestion(
        &tc.core(),
        AiApplySuggestionRequest {
            suggestion_id: suggestion.suggestion_id.clone(),
            item_id: Some(note.id.clone()),
            base_version: Some(note.version),
            title: Some("AI 建议标题".to_string()),
            append_summary: Some("这是 AI 摘要正文".to_string()),
            append_todos: Some(vec!["核对摘要".to_string()]),
            add_tags: Some(vec!["AI标签".to_string()]),
            software_fields: None,
        },
    )
    .unwrap();
    assert_eq!(applied.item_type, ItemType::Note);
    let updated = applied.note.unwrap();
    assert_eq!(updated.version, note.version + 1);
    assert_eq!(updated.title, "AI 建议标题");
    assert!(updated.ai_modified);
    assert!(updated.markdown_body.contains("## AI 摘要"));
    assert!(updated.markdown_body.contains("这是 AI 摘要正文"));
    assert!(updated.markdown_body.contains("## AI 待办"));
    assert!(updated.tags.iter().any(|t| t.name == "AI标签"));
    let versions = notes::note_version_list(
        &tc.core(),
        NoteVersionListRequest {
            item_id: note.id.clone(),
            limit: Some(50),
            offset: Some(0),
        },
    )
    .unwrap();
    assert!(versions.versions.iter().any(|v| v.cause == NoteVersionCause::AiApplied));
    let old_version = notes::note_version_get(
        &tc.core(),
        NoteVersionGetRequest {
            item_id: note.id.clone(),
            version_no: 1,
        },
    )
    .unwrap();
    assert_eq!(old_version.markdown_body, "原始正文");
    let dup = ai::ai_apply_suggestion(
        &tc.core(),
        AiApplySuggestionRequest {
            suggestion_id: suggestion.suggestion_id,
            item_id: Some(note.id),
            base_version: Some(updated.version),
            title: Some("再次应用".to_string()),
            append_summary: None,
            append_todos: None,
            add_tags: None,
            software_fields: None,
        },
    )
    .unwrap_err();
    assert_eq!(dup.code, "AI_SUGGESTION_ALREADY_APPLIED");
    let _ = ApiError::from_code("AI_SUGGESTION_ALREADY_APPLIED");
}

#[test]
fn ai_secret_field_blocked_before_preview_and_private_requires_consent() {
    let tc = TestCore::new();
    configure_ai(&tc);
    tc.setup_vault();
    let credential = tc.create_credential("站点", "password", common::TEST_CREDENTIAL_SECRET);
    let err = ai::ai_preview_create(
        &tc.core(),
        AiPreviewCreateRequest {
            purpose: AiPurpose::NoteSummary,
            item_id: Some(credential.item_id.clone()),
            selected_fields: vec![AiSelectedFieldDto {
                source: AiFieldSource::NoteBody,
                field_name: None,
                text: None,
                label: "正文".to_string(),
            }],
            allow_private: Some(true),
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "AI_SECRET_FORBIDDEN");
    assert_eq!(tc.ai.call_count(), 0);

    let note = tc.create_note("秘密等级笔记", "正文");
    tc.core()
        .with_tx(|conn| {
            conn.execute(
                "UPDATE items SET sensitivity = 'secret' WHERE id = ?1",
                rusqlite::params![note.id],
            )?;
            Ok(())
        })
        .unwrap();
    let err = ai::ai_preview_create(
        &tc.core(),
        AiPreviewCreateRequest {
            purpose: AiPurpose::NoteSummary,
            item_id: Some(note.id.clone()),
            selected_fields: vec![AiSelectedFieldDto {
                source: AiFieldSource::NoteBody,
                field_name: None,
                text: None,
                label: "正文".to_string(),
            }],
            allow_private: Some(true),
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "AI_SECRET_FORBIDDEN");

    let private_folder = tc.create_folder("私人", FolderScope::Workspace, Sensitivity::Private);
    let private_note = notes::note_create(
        &tc.core(),
        NoteCreateRequest {
            title: "私人笔记".to_string(),
            markdown_body: "私人正文".to_string(),
            folder_id: Some(private_folder.id.clone()),
            tag_ids: Vec::new(),
            sensitivity: None,
            favorite: None,
            pinned: None,
        },
    )
    .unwrap();
    let err = ai::ai_preview_create(
        &tc.core(),
        AiPreviewCreateRequest {
            purpose: AiPurpose::NoteSummary,
            item_id: Some(private_note.id.clone()),
            selected_fields: vec![AiSelectedFieldDto {
                source: AiFieldSource::NoteBody,
                field_name: None,
                text: None,
                label: "正文".to_string(),
            }],
            allow_private: Some(false),
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "AI_PRIVATE_CONSENT_REQUIRED");
    assert_eq!(tc.ai.call_count(), 0);
    assert!(
        tc.core().previews.lock().unwrap().is_empty(),
        "private preview must not be created before explicit consent"
    );
    let preview = preview_note(&tc, &private_note.id, AiPurpose::NoteSummary, Some(true));
    assert!(preview.warnings.iter().any(|w| w.contains("私人等级")));
    ai::ai_preview_cancel(
        &tc.core(),
        AiPreviewCancelRequest {
            preview_id: preview.preview_id,
        },
    )
    .unwrap();
}

#[test]
fn ai_apply_conflict_preserves_original_and_requires_user_resolution() {
    let tc = TestCore::new();
    configure_ai(&tc);
    let note = tc.create_note("AI 应用冲突测试", "AI 应用前正文");
    tc.ai.set_ok("{\"summary\":\"AI 摘要\"}");
    let preview = preview_note(&tc, &note.id, AiPurpose::NoteSummary, None);
    let suggestion = ai::ai_send_confirmed(
        &tc.core(),
        AiSendConfirmedRequest {
            preview_id: preview.preview_id,
        },
    )
    .unwrap();
    let saved = notes::note_save(
        &tc.core(),
        NoteSaveRequest {
            item_id: note.id.clone(),
            title: None,
            markdown_body: "用户先编辑的正文".to_string(),
            base_version: note.version,
            cause: NoteSaveCause::Manual,
        },
    )
    .unwrap();
    let err = ai::ai_apply_suggestion(
        &tc.core(),
        AiApplySuggestionRequest {
            suggestion_id: suggestion.suggestion_id.clone(),
            item_id: Some(note.id.clone()),
            base_version: Some(note.version),
            title: Some("不应写入的标题".to_string()),
            append_summary: Some("不应追加的摘要".to_string()),
            append_todos: Some(vec!["不应写入的待办".to_string()]),
            add_tags: Some(vec!["不应添加的标签".to_string()]),
            software_fields: None,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "AI_APPLY_CONFLICT");
    let after = notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: note.id,
        },
    )
    .unwrap();
    assert_eq!(after.markdown_body, "用户先编辑的正文");
    assert_eq!(after.version, saved.version);
    assert!(!after.title.contains("不应写入"));
    assert!(!after.markdown_body.contains("不应追加"));
    assert!(!after.tags.iter().any(|t| t.name == "不应添加的标签"));
}

#[test]
fn ai_timeout_keeps_original_and_logs_no_body() {
    let tc = TestCore::new();
    configure_ai(&tc);
    let sentinel = "PRD_SECRET_TEST_DO_NOT_USE_AI_BODY_SENTINEL";
    let note = tc.create_note("超时测试", sentinel);
    tc.ai.set_err(ApiError::from_code("AI_TIMEOUT"));
    let preview = preview_note(&tc, &note.id, AiPurpose::NoteSummary, None);
    let err = ai::ai_send_confirmed(
        &tc.core(),
        AiSendConfirmedRequest {
            preview_id: preview.preview_id,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "AI_TIMEOUT");
    let after = notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: note.id.clone(),
        },
    )
    .unwrap();
    assert_eq!(after.markdown_body, sentinel);
    assert_eq!(after.version, note.version);
    let logs = ai::ai_log_list(
        &tc.core(),
        AiLogListRequest {
            limit: Some(50),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(logs.entries.len(), 1);
    assert_eq!(logs.entries[0].result_class, "timeout");
    assert_eq!(logs.entries[0].field_names, vec!["noteBody".to_string()]);
    let serialized = serde_json::to_string(&logs).unwrap();
    assert!(!serialized.contains(sentinel));
    let log_rows: Vec<String> = tc
        .core()
        .with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT at || provider || model || purpose || field_names_json || result_class
                 FROM ai_request_log",
            )?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
        .unwrap();
    assert!(log_rows.iter().all(|r| !r.contains(sentinel)));
    let cleared = ai::ai_log_clear(&tc.core()).unwrap();
    assert_eq!(cleared.cleared, 1);
}

#[test]
fn ai_test_connection_logs_metadata_only() {
    let tc = TestCore::new();
    configure_ai(&tc);
    let res = ai::ai_test(&tc.core()).unwrap();
    assert!(res.ok);
    assert!(res.latency_ms >= 0);
    assert_eq!(tc.ai.call_count(), 1);
    assert_eq!(tc.ai.last_call().unwrap().purpose, "connection_test");
    let logs = ai::ai_log_list(
        &tc.core(),
        AiLogListRequest {
            limit: Some(10),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(logs.entries[0].purpose, "connection_test");
    assert!(logs.entries[0].field_names.is_empty());
    let cleared = ai::ai_config_set(
        &tc.core(),
        AiConfigSetRequest {
            provider_name: "mock-provider".to_string(),
            base_url: "http://127.0.0.1:9".to_string(),
            model: "mock-model".to_string(),
            api_key: None,
            clear_api_key: Some(true),
        },
    )
    .unwrap();
    assert!(!cleared.api_key_present);
}

// ---------------------------------------------------------------------------
// G2: OpenAI-compatible base URL normalization, real HTTP transport and
// API Key host isolation (isolated loopback mock HTTP server, no external net).
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct CapturedHttpRequest {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl CapturedHttpRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    fn json(&self) -> serde_json::Value {
        serde_json::from_slice(&self.body).unwrap_or(serde_json::Value::Null)
    }

    fn contains_bytes(&self, needle: &[u8]) -> bool {
        self.body.windows(needle.len()).any(|window| window == needle)
    }
}

#[derive(Clone)]
struct MockResponse {
    status_line: &'static str,
    body: String,
    headers: Vec<(String, String)>,
    delay_before_headers_ms: u64,
    delay_before_body_ms: u64,
    close_without_response: bool,
}

impl MockResponse {
    fn json(status_line: &'static str, body: impl Into<String>) -> Self {
        Self {
            status_line,
            body: body.into(),
            headers: Vec::new(),
            delay_before_headers_ms: 0,
            delay_before_body_ms: 0,
            close_without_response: false,
        }
    }

    fn with_header(mut self, name: &str, value: impl Into<String>) -> Self {
        self.headers.push((name.to_string(), value.into()));
        self
    }

    fn with_header_delay(mut self, ms: u64) -> Self {
        self.delay_before_headers_ms = ms;
        self
    }

    fn close_without_response() -> Self {
        Self {
            status_line: "200 OK",
            body: String::new(),
            headers: Vec::new(),
            delay_before_headers_ms: 0,
            delay_before_body_ms: 0,
            close_without_response: true,
        }
    }
}

struct MockHttpServer {
    base_url: String,
    requests: Arc<Mutex<Vec<CapturedHttpRequest>>>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl MockHttpServer {
    fn start(responses: Vec<MockResponse>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let requests_thread = requests.clone();
        let stop_thread = stop.clone();
        let handle = std::thread::spawn(move || {
            let mut queue: VecDeque<MockResponse> = responses.into();
            while !stop_thread.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let request = read_http_request(&mut stream);
                        requests_thread.lock().unwrap().push(request);
                        let response = queue.pop_front().unwrap_or_else(|| {
                            MockResponse::json("500 Internal Server Error", "{}")
                        });
                        if response.close_without_response {
                            drop(stream);
                            continue;
                        }
                        if !sleep_interruptible(&stop_thread, response.delay_before_headers_ms) {
                            break;
                        }
                        let mut head = format!(
                            "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
                            response.status_line,
                            response.body.len()
                        );
                        for (name, value) in &response.headers {
                            head.push_str(&format!("{}: {}\r\n", name, value));
                        }
                        head.push_str("\r\n");
                        if stream.write_all(head.as_bytes()).is_err() {
                            continue;
                        }
                        let _ = stream.flush();
                        if !sleep_interruptible(&stop_thread, response.delay_before_body_ms) {
                            break;
                        }
                        let _ = stream.write_all(response.body.as_bytes());
                        let _ = stream.flush();
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            base_url: format!("http://127.0.0.1:{}", addr.port()),
            requests,
            stop,
            handle: Some(handle),
        }
    }

    fn base_url(&self) -> &str {
        &self.base_url
    }

    fn requests(&self) -> Vec<CapturedHttpRequest> {
        self.requests.lock().unwrap().clone()
    }
}

impl Drop for MockHttpServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

fn sleep_interruptible(stop: &AtomicBool, ms: u64) -> bool {
    let mut remaining = ms;
    while remaining > 0 {
        if stop.load(Ordering::SeqCst) {
            return false;
        }
        let chunk = remaining.min(10);
        std::thread::sleep(Duration::from_millis(chunk));
        remaining -= chunk;
    }
    !stop.load(Ordering::SeqCst)
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

fn read_http_request(stream: &mut TcpStream) -> CapturedHttpRequest {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf: Vec<u8> = Vec::new();
    let mut tmp = [0u8; 4096];
    let header_end = loop {
        if let Some(pos) = find_subslice(&buf, b"\r\n\r\n") {
            break pos + 4;
        }
        match stream.read(&mut tmp) {
            Ok(0) | Err(_) => break buf.len(),
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
        }
    };
    let header_len = header_end.saturating_sub(4).min(buf.len());
    let header_text = String::from_utf8_lossy(&buf[..header_len]).to_string();
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts.next().unwrap_or("").to_string();
    let mut headers = Vec::new();
    let mut content_length = 0usize;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            let name = name.trim().to_string();
            let value = value.trim().to_string();
            if name.eq_ignore_ascii_case("content-length") {
                content_length = value.parse().unwrap_or(0);
            }
            headers.push((name, value));
        }
    }
    let mut body = buf[header_end.min(buf.len())..].to_vec();
    while body.len() < content_length {
        match stream.read(&mut tmp) {
            Ok(0) | Err(_) => break,
            Ok(n) => body.extend_from_slice(&tmp[..n]),
        }
    }
    if body.len() > content_length {
        body.truncate(content_length);
    }
    CapturedHttpRequest {
        method,
        path,
        headers,
        body,
    }
}

struct HttpTestCore {
    data_dir: PathBuf,
    core_cell: RefCell<Option<Arc<AppCore>>>,
}

impl HttpTestCore {
    fn new() -> Self {
        let data_dir =
            std::env::temp_dir().join(format!("pw-ai-http-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&data_dir).unwrap();
        let core = AppCore::open(
            WorkspacePaths::new(&data_dir),
            Arc::new(NoopEventSink),
            Arc::new(ai::HttpAiTransport::new()),
            "0.1.0-test".to_string(),
        )
        .unwrap();
        Self {
            data_dir,
            core_cell: RefCell::new(Some(Arc::new(core))),
        }
    }

    fn core(&self) -> Arc<AppCore> {
        self.core_cell.borrow().as_ref().unwrap().clone()
    }
}

impl Drop for HttpTestCore {
    fn drop(&mut self) {
        let _ = self.core_cell.borrow_mut().take();
        let _ = std::fs::remove_dir_all(&self.data_dir);
    }
}

fn configure_http_ai(
    tc: &HttpTestCore,
    base_url: &str,
    model: &str,
    key: &str,
) -> AiConfigResponse {
    ai::ai_config_set(
        &tc.core(),
        AiConfigSetRequest {
            provider_name: "openai-compatible".to_string(),
            base_url: base_url.to_string(),
            model: model.to_string(),
            api_key: Some(key.to_string()),
            clear_api_key: None,
        },
    )
    .unwrap()
}

fn create_http_note(tc: &HttpTestCore, title: &str, body: &str) -> NoteDetailDto {
    notes::note_create(
        &tc.core(),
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

fn preview_http_note(tc: &HttpTestCore, note_id: &str) -> AiPreviewResponse {
    ai::ai_preview_create(
        &tc.core(),
        AiPreviewCreateRequest {
            purpose: AiPurpose::NoteSummary,
            item_id: Some(note_id.to_string()),
            selected_fields: vec![AiSelectedFieldDto {
                source: AiFieldSource::NoteBody,
                field_name: None,
                text: None,
                label: "笔记正文".to_string(),
            }],
            allow_private: None,
        },
    )
    .unwrap()
}

fn ai_log_rows(tc: &TestCore) -> Vec<String> {
    tc.core()
        .with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT at || provider || model || purpose || field_names_json || result_class || COALESCE(item_id, '')
                 FROM ai_request_log",
            )?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
        .unwrap()
}

fn ai_log_rows_http(tc: &HttpTestCore) -> Vec<String> {
    tc.core()
        .with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT at || provider || model || purpose || field_names_json || result_class || COALESCE(item_id, '')
                 FROM ai_request_log",
            )?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
        .unwrap()
}

#[test]
fn ai_config_normalizes_full_endpoint_and_clears_old_key_on_host_change() {
    let tc = TestCore::new();
    let first = ai::ai_config_set(
        &tc.core(),
        AiConfigSetRequest {
            provider_name: "openai-compatible".to_string(),
            base_url: " http://127.0.0.1:18080/custom/v1/chat/completions/ ".to_string(),
            model: "gpt-4o-mini".to_string(),
            api_key: Some(TEST_AI_KEY.to_string()),
            clear_api_key: None,
        },
    )
    .unwrap();
    assert_eq!(
        first.base_url.as_deref(),
        Some("http://127.0.0.1:18080/custom/v1")
    );
    assert!(first.configured);
    assert!(first.api_key_present);
    assert!(!serde_json::to_string(&first).unwrap().contains(TEST_AI_KEY));

    // Same origin: a trailing slash, a different path or a pasted full endpoint
    // keeps the stored key.
    for same_host_url in [
        "http://127.0.0.1:18080/custom/v1/",
        "http://127.0.0.1:18080/custom/v1/chat/completions",
        "http://127.0.0.1:18080/other/chat/completions",
    ] {
        let saved = ai::ai_config_set(
            &tc.core(),
            AiConfigSetRequest {
                provider_name: "openai-compatible".to_string(),
                base_url: same_host_url.to_string(),
                model: "gpt-4o-mini".to_string(),
                api_key: None,
                clear_api_key: None,
            },
        )
        .unwrap();
        assert!(
            saved.api_key_present,
            "same origin must keep key for {same_host_url}"
        );
        assert!(!saved.base_url.as_deref().unwrap().contains("/chat/completions"));
        assert!(!saved.base_url.as_deref().unwrap().ends_with('/'));
    }

    // Different port means a different API origin: the old key must be cleared
    // and the user must re-enter it for the new host.
    let new_host = ai::ai_config_set(
        &tc.core(),
        AiConfigSetRequest {
            provider_name: "openai-compatible".to_string(),
            base_url: "http://127.0.0.1:18081/custom/v1".to_string(),
            model: "gpt-4o-mini".to_string(),
            api_key: None,
            clear_api_key: None,
        },
    )
    .unwrap();
    assert_eq!(
        new_host.base_url.as_deref(),
        Some("http://127.0.0.1:18081/custom/v1")
    );
    assert!(!new_host.api_key_present);
    assert!(!new_host.configured);
    assert!(security::load_ai_key(&tc.core().paths.secrets_dir).is_none());

    // A new key is bound to the new origin.
    let new_key = ai::ai_config_set(
        &tc.core(),
        AiConfigSetRequest {
            provider_name: "openai-compatible".to_string(),
            base_url: "http://127.0.0.1:18081/custom/v1".to_string(),
            model: "gpt-4o-mini".to_string(),
            api_key: Some(TEST_AI_KEY_B.to_string()),
            clear_api_key: None,
        },
    )
    .unwrap();
    assert!(new_key.api_key_present);
    let stored = security::load_ai_key(&tc.core().paths.secrets_dir).unwrap();
    assert_eq!(stored.origin.as_deref(), Some("http://127.0.0.1:18081"));
    assert_eq!(stored.key.as_str(), TEST_AI_KEY_B);
    assert!(!format!("{stored:?}").contains(TEST_AI_KEY_B));

    // Official OpenAI base URL and pasted full endpoint normalize to /v1; the
    // host change clears the previously bound key.
    for official in [
        "https://api.openai.com/v1",
        "https://api.openai.com/v1/",
        "https://api.openai.com/v1/chat/completions",
    ] {
        let saved = ai::ai_config_set(
            &tc.core(),
            AiConfigSetRequest {
                provider_name: "openai".to_string(),
                base_url: official.to_string(),
                model: "gpt-4o-mini".to_string(),
                api_key: None,
                clear_api_key: None,
            },
        )
        .unwrap();
        assert_eq!(saved.base_url.as_deref(), Some("https://api.openai.com/v1"));
        assert!(!saved.api_key_present);
    }
}

#[test]
fn ai_config_rejects_invalid_base_urls_without_saving_key() {
    let tc = TestCore::new();
    for bad in [
        "",
        "   ",
        "not-a-url",
        "http://api.openai.com/v1",
        "ftp://api.openai.com/v1",
        "https://user:pass@api.openai.com/v1",
        "https://api.openai.com/v1?api-version=1",
        "https://api.openai.com/v1#fragment",
        "http://localhost.evil.example/v1",
    ] {
        let err = ai::ai_config_set(
            &tc.core(),
            AiConfigSetRequest {
                provider_name: "openai-compatible".to_string(),
                base_url: bad.to_string(),
                model: "gpt-4o-mini".to_string(),
                api_key: Some(TEST_AI_KEY.to_string()),
                clear_api_key: None,
            },
        )
        .unwrap_err();
        assert_eq!(err.code, "VALIDATION_FAILED", "bad url: {bad}");
        assert!(!err.message.contains(TEST_AI_KEY));
    }
    assert!(
        security::load_ai_key(&tc.core().paths.secrets_dir).is_none(),
        "invalid base URL must not persist the key"
    );
    let config = ai::ai_config_get(&tc.core()).unwrap();
    assert!(!config.configured);
    assert!(config.base_url.is_none());
}

#[test]
fn ai_legacy_unbound_key_is_upgraded_on_same_host_and_cleared_on_host_change() {
    let tc = TestCore::new();
    let secrets_dir = tc.core().paths.secrets_dir.clone();
    std::fs::create_dir_all(&secrets_dir).unwrap();
    let legacy_blob =
        personal_workspace_lib::platform::dpapi_protect(TEST_AI_KEY.as_bytes()).unwrap();
    std::fs::write(security::secret_store_path(&secrets_dir), legacy_blob).unwrap();
    tc.core()
        .with_tx(|conn| {
            personal_workspace_lib::repo::set_setting_raw(
                conn,
                "ai_provider",
                &serde_json::json!({
                    "providerName": "legacy",
                    "baseUrl": "http://127.0.0.1:18080/v1",
                    "model": "legacy-model"
                }),
            )
        })
        .unwrap();
    let config = ai::ai_config_get(&tc.core()).unwrap();
    assert!(config.api_key_present);
    assert_eq!(config.base_url.as_deref(), Some("http://127.0.0.1:18080/v1"));

    let saved = ai::ai_config_set(
        &tc.core(),
        AiConfigSetRequest {
            provider_name: "legacy".to_string(),
            base_url: "http://127.0.0.1:18080/v1/chat/completions".to_string(),
            model: "legacy-model".to_string(),
            api_key: None,
            clear_api_key: None,
        },
    )
    .unwrap();
    assert!(saved.api_key_present);
    let stored = security::load_ai_key(&secrets_dir).unwrap();
    assert_eq!(stored.origin.as_deref(), Some("http://127.0.0.1:18080"));
    assert_eq!(stored.key.as_str(), TEST_AI_KEY);

    let changed = ai::ai_config_set(
        &tc.core(),
        AiConfigSetRequest {
            provider_name: "legacy".to_string(),
            base_url: "http://127.0.0.1:18081/v1".to_string(),
            model: "legacy-model".to_string(),
            api_key: None,
            clear_api_key: None,
        },
    )
    .unwrap();
    assert!(!changed.api_key_present);
    assert!(security::load_ai_key(&secrets_dir).is_none());
}

#[test]
fn ai_http_request_targets_single_chat_completions_path_with_bearer_and_model() {
    let server = MockHttpServer::start(vec![MockResponse::json(
        "200 OK",
        r#"{"choices":[{"message":{"role":"assistant","content":"ok"}}]}"#,
    )]);
    let tc = HttpTestCore::new();
    let expected_base = format!("{}/v1", server.base_url());
    let configured = configure_http_ai(
        &tc,
        &format!("{}/v1/chat/completions", server.base_url()),
        "gpt-4o-mini",
        TEST_AI_KEY,
    );
    assert_eq!(configured.base_url.as_deref(), Some(expected_base.as_str()));
    assert!(configured.api_key_present);
    assert!(!serde_json::to_string(&configured).unwrap().contains(TEST_AI_KEY));

    let result = ai::ai_test(&tc.core()).unwrap();
    assert!(result.ok);
    assert_eq!(result.message, "连接成功");
    assert!(result.error_code.is_none());
    assert!(!serde_json::to_string(&result).unwrap().contains(TEST_AI_KEY));

    let requests = server.requests();
    assert_eq!(requests.len(), 1);
    let req = &requests[0];
    assert_eq!(req.method, "POST");
    assert_eq!(req.path, "/v1/chat/completions");
    assert!(!req.path.contains("/v1/v1"));
    assert_eq!(req.path.matches("chat/completions").count(), 1);
    let expected_auth = format!("Bearer {}", TEST_AI_KEY);
    assert_eq!(
        req.header("authorization").unwrap(),
        expected_auth
    );
    assert!(req
        .header("content-type")
        .unwrap()
        .contains("application/json"));
    for (name, value) in &req.headers {
        if !name.eq_ignore_ascii_case("authorization") {
            assert!(
                !value.contains(TEST_AI_KEY),
                "key leaked in header {name}: {value}"
            );
        }
    }
    assert!(!req.contains_bytes(TEST_AI_KEY.as_bytes()));
    let body = req.json();
    assert_eq!(body["model"], "gpt-4o-mini");
    assert_eq!(body["stream"], false);
    assert_eq!(
        body["messages"],
        serde_json::json!([{ "role": "user", "content": "ping" }])
    );
    println!(
        "MOCK_REQUEST {} {} body={}",
        req.method,
        req.path,
        String::from_utf8_lossy(&req.body)
    );
    println!(
        "MOCK_AUTH_HEADER={}",
        if req.header("authorization") == Some(expected_auth.as_str()) {
            "Bearer <redacted test key>"
        } else {
            "unexpected"
        }
    );
    println!("MOCK_RESPONSE 200 ok={} message={}", result.ok, result.message);

    // Plaintext key must not appear in DB, WAL, secrets blob, logs or backups.
    let plaintext_hits = scan_dir_for_bytes(&tc.data_dir, TEST_AI_KEY.as_bytes());
    assert!(plaintext_hits.is_empty(), "plaintext key found in {plaintext_hits:?}");
    let settings_raw = tc
        .core()
        .with_conn(|conn| {
            conn.query_row(
                "SELECT value_json FROM settings WHERE key = 'ai_provider'",
                [],
                |row| row.get::<_, String>(0),
            )
            .map_err(ApiError::from)
        })
        .unwrap();
    assert!(!settings_raw.contains(TEST_AI_KEY));
    assert!(settings_raw.contains(&expected_base));
    let logs = ai::ai_log_list(
        &tc.core(),
        AiLogListRequest {
            limit: Some(10),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(logs.entries.len(), 1);
    assert_eq!(logs.entries[0].purpose, "connection_test");
    assert_eq!(logs.entries[0].result_class, "success");
    assert!(!serde_json::to_string(&logs).unwrap().contains(TEST_AI_KEY));
    assert!(ai_log_rows_http(&tc)
        .iter()
        .all(|row| !row.contains(TEST_AI_KEY)));
}

#[test]
fn ai_http_custom_base_url_send_confirmed_flow_and_logs_metadata_only() {
    let server = MockHttpServer::start(vec![MockResponse::json(
        "200 OK",
        r#"{"choices":[{"message":{"role":"assistant","content":"{\"summary\":\"自定义地址摘要\"}"}}]}"#,
    )]);
    let tc = HttpTestCore::new();
    let expected_base = format!("{}/custom/openai/v1", server.base_url());
    let configured = configure_http_ai(
        &tc,
        &format!("{}/custom/openai/v1/chat/completions/", server.base_url()),
        "custom-model",
        TEST_AI_KEY,
    );
    assert_eq!(configured.base_url.as_deref(), Some(expected_base.as_str()));
    let note = create_http_note(&tc, "HTTP 集成", "应发送给 mock 的正文");
    let preview = preview_http_note(&tc, &note.id);
    assert_eq!(server.requests().len(), 0, "preview must not send");
    assert!(!serde_json::to_string(&preview).unwrap().contains(TEST_AI_KEY));
    assert!(!serde_json::to_string(&preview)
        .unwrap()
        .contains("Authorization"));

    let sent = ai::ai_send_confirmed(
        &tc.core(),
        AiSendConfirmedRequest {
            preview_id: preview.preview_id,
        },
    )
    .unwrap();
    assert_eq!(sent.content, "{\"summary\":\"自定义地址摘要\"}");
    assert_eq!(sent.model, "custom-model");
    assert!(!serde_json::to_string(&sent).unwrap().contains(TEST_AI_KEY));

    let requests = server.requests();
    assert_eq!(requests.len(), 1);
    let req = &requests[0];
    assert_eq!(req.method, "POST");
    assert_eq!(req.path, "/custom/openai/v1/chat/completions");
    assert_eq!(req.path.matches("chat/completions").count(), 1);
    assert_eq!(
        req.header("authorization").unwrap(),
        format!("Bearer {}", TEST_AI_KEY)
    );
    assert!(!req.contains_bytes(TEST_AI_KEY.as_bytes()));
    let body = req.json();
    assert_eq!(body["model"], "custom-model");
    assert_eq!(body["stream"], false);
    let messages = body["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0]["role"], "system");
    assert_eq!(messages[1]["role"], "user");
    assert!(messages[1]["content"]
        .as_str()
        .unwrap()
        .contains("应发送给 mock 的正文"));
    println!(
        "MOCK_REQUEST {} {} body={}",
        req.method,
        req.path,
        String::from_utf8_lossy(&req.body)
    );

    let logs = ai::ai_log_list(
        &tc.core(),
        AiLogListRequest {
            limit: Some(10),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(logs.entries.len(), 1);
    assert_eq!(logs.entries[0].purpose, "note_summary");
    assert_eq!(logs.entries[0].result_class, "success");
    assert_eq!(logs.entries[0].field_names, vec!["noteBody".to_string()]);
    let logs_json = serde_json::to_string(&logs).unwrap();
    assert!(!logs_json.contains(TEST_AI_KEY));
    assert!(!logs_json.contains("应发送给 mock 的正文"));
    assert!(ai_log_rows_http(&tc)
        .iter()
        .all(|row| !row.contains(TEST_AI_KEY) && !row.contains("应发送给 mock 的正文")));
    assert!(scan_dir_for_bytes(&tc.data_dir, TEST_AI_KEY.as_bytes()).is_empty());
}

#[test]
fn ai_http_maps_auth_model_network_and_invalid_responses_without_leaking() {
    let marker = TEST_PROVIDER_BODY_MARKER;
    let error_body = format!(
        r#"{{"error":{{"message":"{marker}","type":"invalid_request_error","code":"model_not_found"}}}}"#
    );
    let responses = vec![
        MockResponse::json("401 Unauthorized", error_body.clone()),
        MockResponse::json("403 Forbidden", error_body.clone()),
        MockResponse::json("404 Not Found", error_body.clone()),
        MockResponse::json("429 Too Many Requests", error_body.clone()),
        MockResponse::json("500 Internal Server Error", error_body.clone()),
        MockResponse::json("200 OK", format!(r#"{{"unexpected":"{marker}"}}"#)),
        MockResponse::json("200 OK", format!(r#"{{"choices":[],"marker":"{marker}"}}"#)),
        MockResponse::json(
            "200 OK",
            r#"{"choices":[{"message":{"role":"assistant","content":"   "}}]}"#,
        ),
        MockResponse::close_without_response(),
    ];
    let server = MockHttpServer::start(responses);
    let tc = HttpTestCore::new();
    configure_http_ai(
        &tc,
        &format!("{}/v1", server.base_url()),
        "missing-model",
        TEST_AI_KEY,
    );

    let expected_codes = [
        "AI_PROVIDER_ERROR",
        "AI_PROVIDER_ERROR",
        "AI_PROVIDER_ERROR",
        "AI_PROVIDER_ERROR",
        "AI_PROVIDER_ERROR",
        "AI_RESPONSE_INVALID",
        "AI_RESPONSE_INVALID",
        "AI_RESPONSE_INVALID",
        "AI_PROVIDER_ERROR",
    ];
    for (index, expected_code) in expected_codes.iter().enumerate() {
        let res = ai::ai_test(&tc.core()).unwrap();
        assert!(!res.ok, "case {index}");
        assert_eq!(res.error_code.as_deref(), Some(*expected_code), "case {index}");
        let safe = ApiError::from_code(expected_code);
        assert_eq!(res.message, safe.message, "case {index}");
        let json = serde_json::to_string(&res).unwrap();
        assert!(!json.contains(TEST_AI_KEY), "key leaked in case {index}");
        assert!(!json.contains(marker), "provider body leaked in case {index}");
    }
    let requests = server.requests();
    assert_eq!(requests.len(), expected_codes.len());
    for req in &requests {
        assert_eq!(req.method, "POST");
        assert_eq!(req.path, "/v1/chat/completions");
        assert_eq!(
            req.header("authorization").unwrap(),
            format!("Bearer {}", TEST_AI_KEY)
        );
    }
    let logs = ai::ai_log_list(
        &tc.core(),
        AiLogListRequest {
            limit: Some(50),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(logs.entries.len(), expected_codes.len());
    let provider_errors = logs
        .entries
        .iter()
        .filter(|entry| entry.result_class == "provider_error")
        .count();
    let response_invalid = logs
        .entries
        .iter()
        .filter(|entry| entry.result_class == "response_invalid")
        .count();
    assert_eq!(provider_errors, 6);
    assert_eq!(response_invalid, 3);
    let logs_json = serde_json::to_string(&logs).unwrap();
    assert!(!logs_json.contains(TEST_AI_KEY));
    assert!(!logs_json.contains(marker));
    let rows = ai_log_rows_http(&tc);
    assert!(rows
        .iter()
        .all(|row| !row.contains(TEST_AI_KEY) && !row.contains(marker)));
    assert!(scan_dir_for_bytes(&tc.data_dir, TEST_AI_KEY.as_bytes()).is_empty());
    assert!(scan_dir_for_bytes(&tc.data_dir, marker.as_bytes()).is_empty());
}

#[test]
fn ai_http_send_confirmed_provider_error_is_sanitized_and_keeps_note() {
    let marker = TEST_PROVIDER_BODY_MARKER;
    let server = MockHttpServer::start(vec![MockResponse::json(
        "401 Unauthorized",
        format!(r#"{{"error":{{"message":"{marker}","code":"invalid_api_key"}}}}"#),
    )]);
    let tc = HttpTestCore::new();
    configure_http_ai(
        &tc,
        &format!("{}/v1", server.base_url()),
        "gpt-4o-mini",
        TEST_AI_KEY,
    );
    let note = create_http_note(&tc, "错误路径", "错误路径不应修改正文");
    let preview = preview_http_note(&tc, &note.id);
    let err = ai::ai_send_confirmed(
        &tc.core(),
        AiSendConfirmedRequest {
            preview_id: preview.preview_id,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "AI_PROVIDER_ERROR");
    assert_eq!(err.message, "模型服务返回错误，请稍后重试");
    assert!(err.retryable);
    assert!(!err.message.contains(TEST_AI_KEY));
    assert!(!err.message.contains(marker));
    let after = notes::note_get(
        &tc.core(),
        ItemIdRequest {
            item_id: note.id,
        },
    )
    .unwrap();
    assert_eq!(after.markdown_body, "错误路径不应修改正文");
    let logs = ai::ai_log_list(
        &tc.core(),
        AiLogListRequest {
            limit: Some(10),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(logs.entries.len(), 1);
    assert_eq!(logs.entries[0].result_class, "provider_error");
    let logs_json = serde_json::to_string(&logs).unwrap();
    assert!(!logs_json.contains(TEST_AI_KEY));
    assert!(!logs_json.contains(marker));
}

#[test]
fn ai_http_redirect_is_not_followed_and_bearer_not_forwarded() {
    let target = MockHttpServer::start(vec![MockResponse::json(
        "200 OK",
        r#"{"choices":[{"message":{"content":"should not reach"}}]}"#,
    )]);
    let redirect_target = format!("{}/v1/chat/completions", target.base_url());
    let source = MockHttpServer::start(vec![MockResponse::json("307 Temporary Redirect", "{}")
        .with_header("Location", redirect_target)]);
    let tc = HttpTestCore::new();
    configure_http_ai(
        &tc,
        &format!("{}/v1", source.base_url()),
        "gpt-4o-mini",
        TEST_AI_KEY,
    );
    let res = ai::ai_test(&tc.core()).unwrap();
    assert!(!res.ok);
    assert_eq!(res.error_code.as_deref(), Some("AI_PROVIDER_ERROR"));
    assert_eq!(source.requests().len(), 1);
    assert!(
        target.requests().is_empty(),
        "redirect target must not receive the bearer token"
    );
}

#[test]
fn ai_key_bound_to_old_host_is_not_sent_after_config_host_tamper() {
    let old_server = MockHttpServer::start(vec![]);
    let new_server = MockHttpServer::start(vec![MockResponse::json(
        "200 OK",
        r#"{"choices":[{"message":{"content":"unexpected"}}]}"#,
    )]);
    let tc = HttpTestCore::new();
    configure_http_ai(
        &tc,
        &format!("{}/v1", old_server.base_url()),
        "gpt-4o-mini",
        TEST_AI_KEY,
    );
    let new_base = format!("{}/v1", new_server.base_url());
    tc.core()
        .with_tx(|conn| {
            personal_workspace_lib::repo::set_setting_raw(
                conn,
                "ai_provider",
                &serde_json::json!({
                    "providerName": "openai-compatible",
                    "baseUrl": new_base,
                    "model": "gpt-4o-mini"
                }),
            )
        })
        .unwrap();
    let config = ai::ai_config_get(&tc.core()).unwrap();
    assert_eq!(config.base_url.as_deref(), Some(new_base.as_str()));
    assert!(!config.api_key_present);
    assert!(!config.configured);
    let err = ai::ai_test(&tc.core()).unwrap_err();
    assert_eq!(err.code, "AI_NOT_CONFIGURED");
    assert!(
        new_server.requests().is_empty(),
        "old key must not be sent to the new host"
    );
    assert!(old_server.requests().is_empty());
    assert!(security::load_ai_key(&tc.core().paths.secrets_dir).is_none());
}

#[test]
fn ai_key_never_appears_in_logs_errors_plaintext_backups_or_exports() {
    let tc = TestCore::new();
    tc.setup_vault();
    configure_ai(&tc);
    let _note = tc.create_note("导出与备份密钥检查", "普通笔记正文");
    let res = ai::ai_test(&tc.core()).unwrap();
    assert!(res.ok);
    assert!(!serde_json::to_string(&res).unwrap().contains(TEST_AI_KEY));

    let settings_raw = tc
        .core()
        .with_conn(|conn| {
            conn.query_row(
                "SELECT value_json FROM settings WHERE key = 'ai_provider'",
                [],
                |row| row.get::<_, String>(0),
            )
            .map_err(ApiError::from)
        })
        .unwrap();
    assert!(!settings_raw.contains(TEST_AI_KEY));

    let logs = ai::ai_log_list(
        &tc.core(),
        AiLogListRequest {
            limit: Some(20),
            offset: Some(0),
        },
    )
    .unwrap();
    assert!(!serde_json::to_string(&logs).unwrap().contains(TEST_AI_KEY));
    assert!(ai_log_rows(&tc)
        .iter()
        .all(|row| !row.contains(TEST_AI_KEY)));

    let backup = backup::create_backup(&tc.core(), BackupKind::Manual).unwrap();
    let backup_bytes = std::fs::read(&backup.file_path).unwrap();
    assert!(
        !backup_bytes
            .windows(TEST_AI_KEY.len())
            .any(|window| window == TEST_AI_KEY.as_bytes()),
        "plaintext key leaked into backup {}",
        backup.file_path
    );

    let export_target =
        std::env::temp_dir().join(format!("pw-ai-export-check-{}", uuid::Uuid::new_v4()));
    let preview = export::export_preview(
        &tc.core(),
        ExportPreviewRequest {
            scope: ExportScopeInput {
                kind: "allOrdinary".to_string(),
                folder_id: None,
                item_ids: None,
            },
            include_private_item_ids: Vec::new(),
        },
    )
    .unwrap();
    assert_eq!(preview.items.len(), 1);
    let run = export::export_run(
        &tc.core(),
        ExportRunRequest {
            plan_id: preview.plan_id,
            target_dir: export_target.to_string_lossy().to_string(),
        },
    )
    .unwrap();
    assert!(run.written_files > 0);
    let export_hits = scan_dir_for_bytes(&export_target, TEST_AI_KEY.as_bytes());
    let _ = std::fs::remove_dir_all(&export_target);
    assert!(
        export_hits.is_empty(),
        "plaintext key leaked into export: {export_hits:?}"
    );

    let blob_path = security::secret_store_path(&tc.core().paths.secrets_dir);
    let blob = std::fs::read(&blob_path).unwrap();
    assert!(!blob.is_empty());
    assert!(!blob
        .windows(TEST_AI_KEY.len())
        .any(|window| window == TEST_AI_KEY.as_bytes()));
    let plaintext_hits = scan_dir_for_bytes(&tc.data_dir, TEST_AI_KEY.as_bytes());
    assert!(
        plaintext_hits.is_empty(),
        "plaintext key found in app data: {plaintext_hits:?}"
    );
}

#[test]
#[ignore = "waits for the fixed 30s AI timeout; run explicitly with --ignored"]
fn ai_http_fixed_30s_timeout_is_enforced_through_service() {
    let server = MockHttpServer::start(vec![MockResponse::json(
        "200 OK",
        r#"{"choices":[{"message":{"content":"late"}}]}"#,
    )
    .with_header_delay(31_000)]);
    let tc = HttpTestCore::new();
    configure_http_ai(
        &tc,
        &format!("{}/v1", server.base_url()),
        "gpt-4o-mini",
        TEST_AI_KEY,
    );
    let started = Instant::now();
    let res = ai::ai_test(&tc.core()).unwrap();
    let elapsed = started.elapsed();
    assert!(!res.ok);
    assert_eq!(res.error_code.as_deref(), Some("AI_TIMEOUT"));
    assert_eq!(res.message, "模型请求超时，请稍后重试");
    assert!(elapsed >= Duration::from_secs(29), "elapsed {elapsed:?}");
    assert!(elapsed < Duration::from_secs(40), "elapsed {elapsed:?}");
    assert!(!serde_json::to_string(&res).unwrap().contains(TEST_AI_KEY));
    let requests = server.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0].header("authorization").unwrap(),
        format!("Bearer {}", TEST_AI_KEY)
    );
    let logs = ai::ai_log_list(
        &tc.core(),
        AiLogListRequest {
            limit: Some(10),
            offset: Some(0),
        },
    )
    .unwrap();
    assert_eq!(logs.entries[0].result_class, "timeout");
    assert!(!serde_json::to_string(&logs).unwrap().contains(TEST_AI_KEY));
}
