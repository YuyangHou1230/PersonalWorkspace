pub mod commands;
pub mod db;
pub mod domain;
pub mod dto;
pub mod error;
pub mod events;
pub mod mcp;
pub mod platform;
pub mod repo;
pub mod security;
pub mod service;
pub mod shortcut;
pub mod state;

use crate::db::WorkspacePaths;
use crate::events::EventSink;
use crate::state::{AiTransport, AppCore, AppState};
use serde_json::Value;
use std::sync::Arc;
use tauri::{Emitter, Manager, WebviewWindowBuilder};

struct TauriEventSink {
    handle: tauri::AppHandle,
}

impl EventSink for TauriEventSink {
    fn emit(&self, event: &str, payload: Value) {
        let _ = self.handle.emit(event, payload);
    }
}

fn spawn_background(handle: tauri::AppHandle, core: Arc<AppCore>) {
    let _ = &handle;
    // One-shot startup maintenance (orphan attachments, expired trash/audit, scheduled backup).
    {
        let core = core.clone();
        let _ = std::thread::Builder::new()
            .name("startup-maintenance".to_string())
            .spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(300));
                crate::service::attachments::cleanup_orphan_attachments(&core);
                let _ = crate::service::trash::cleanup_expired_trash(&core);
                crate::service::audit::cleanup_expired(&core);
                let _ = crate::service::backup::run_scheduled_backup_if_due(&core);
            });
    }
    // Vault watchdog: session lock and idle timeout.
    {
        let core = core.clone();
        let _ = std::thread::Builder::new()
            .name("vault-watchdog".to_string())
            .spawn(move || {
                let mut ticks = 0u64;
                loop {
                    std::thread::sleep(std::time::Duration::from_secs(1));
                    let _ = crate::state::lock_if_idle(&core);
                    ticks += 1;
                    if ticks % 60 == 0 {
                        crate::service::audit::cleanup_expired(&core);
                        core.emit_app_status();
                    }
                    if ticks % 3600 == 0 {
                        let _ = crate::service::trash::cleanup_expired_trash(&core);
                        crate::service::attachments::cleanup_orphan_attachments(&core);
                        let _ = crate::service::backup::run_scheduled_backup_if_due(&core);
                    }
                }
            });
    }
    // Local MCP named pipe RPC server.
    {
        let core = core.clone();
        let _ = std::thread::Builder::new()
            .name("mcp-pipe-server".to_string())
            .spawn(move || {
                let runtime = match tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    Ok(rt) => rt,
                    Err(_) => return,
                };
                runtime.block_on(crate::mcp::rpc_server::serve(core));
            });
    }
    // Global capture shortcut manager (opens/focuses the single capture window).
    crate::shortcut::start_manager(core, Some(handle));
}

pub fn run() {
    // Defer configured window creation to our setup closure so the WebView2
    // data directory can be chosen after checking whether the default
    // app-local-data directory is writable.
    let mut context = tauri::generate_context!();
    let configured_windows = context.config().app.windows.clone();
    for window in context.config_mut().app.windows.iter_mut() {
        window.create = false;
    }
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let handle = app.handle().clone();
            let identifier = app.config().identifier.clone();
            let default_data = app.path().app_data_dir().ok();
            let default_local = app.path().app_local_data_dir().ok();
            let fallback_candidates = crate::platform::startup_fallback_candidates(&identifier);
            let Some((data_dir, webview_data_dir)) = crate::platform::resolve_startup_dirs(
                default_data.as_deref(),
                default_local.as_deref(),
                &fallback_candidates,
            ) else {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    "unable to resolve a writable application data directory",
                )
                .into());
            };
            for window_config in configured_windows
                .iter()
                .filter(|window| window.create)
            {
                WebviewWindowBuilder::from_config(&handle, window_config)
                    .map_err(|err| Box::new(err) as Box<dyn std::error::Error>)?
                    .data_directory(webview_data_dir.clone())
                    .build()
                    .map_err(|err| Box::new(err) as Box<dyn std::error::Error>)?;
            }
            let paths = WorkspacePaths::new(&data_dir);
            let event_sink: Arc<dyn EventSink> = Arc::new(TauriEventSink {
                handle: handle.clone(),
            });
            let ai_transport: Arc<dyn AiTransport> =
                Arc::new(crate::service::ai::HttpAiTransport::new());
            let core_result = AppCore::open(
                paths,
                event_sink,
                ai_transport,
                env!("CARGO_PKG_VERSION").to_string(),
            )
            .map(Arc::new);
            match core_result {
                Ok(core) => {
                    app.manage(AppState::new(Ok(core.clone())));
                    spawn_background(handle, core);
                }
                Err(err) => {
                    eprintln!("[startup] workspace initialization failed: {}", err.code);
                    app.manage(AppState::new(Err(err)));
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_bootstrap,
            commands::settings_get,
            commands::settings_update,
            commands::vault_setup,
            commands::vault_status,
            commands::vault_unlock,
            commands::vault_lock,
            commands::vault_touch,
            commands::vault_change_master_password,
            commands::vault_update_auto_lock,
            commands::shortcut_get,
            commands::shortcut_update,
            commands::folder_list,
            commands::folder_create,
            commands::folder_update,
            commands::folder_delete,
            commands::tag_list,
            commands::tag_create,
            commands::tag_delete,
            commands::note_list,
            commands::note_get,
            commands::note_create,
            commands::note_save,
            commands::note_update_meta,
            commands::note_delete,
            commands::note_version_list,
            commands::note_version_get,
            commands::note_version_restore,
            commands::software_list,
            commands::software_get,
            commands::software_check_duplicates,
            commands::software_create,
            commands::software_update,
            commands::software_delete,
            commands::software_confirm_draft,
            commands::software_cancel_draft,
            commands::item_link_add,
            commands::item_link_remove,
            commands::item_link_list,
            commands::inbox_list,
            commands::draft_list,
            commands::capture_draft_get,
            commands::capture_draft_save,
            commands::capture_draft_clear,
            commands::search_query,
            commands::trash_list,
            commands::trash_restore,
            commands::trash_purge,
            commands::trash_empty,
            commands::attachment_list,
            commands::attachment_add,
            commands::attachment_remove,
            commands::attachment_read,
            commands::attachment_open,
            commands::credential_list,
            commands::credential_get,
            commands::credential_create,
            commands::credential_update,
            commands::credential_reveal_field,
            commands::credential_copy_field,
            commands::credential_delete,
            commands::credential_complete_draft,
            commands::credential_cancel_draft,
            commands::credential_history,
            commands::password_generate,
            commands::backup_status,
            commands::backup_create,
            commands::backup_list,
            commands::backup_settings_update,
            commands::backup_restore_preview,
            commands::backup_restore_finalize,
            commands::backup_restore_cancel,
            commands::ai_config_get,
            commands::ai_config_set,
            commands::ai_provider_list,
            commands::ai_provider_upsert,
            commands::ai_provider_delete,
            commands::ai_provider_activate,
            commands::ai_models_fetch,
            commands::ai_chat,
            commands::ai_test,
            commands::ai_preview_create,
            commands::ai_send_confirmed,
            commands::ai_preview_cancel,
            commands::ai_apply_suggestion,
            commands::ai_log_list,
            commands::ai_log_clear,
            commands::mcp_connection_list,
            commands::mcp_connection_create,
            commands::mcp_connection_update,
            commands::mcp_connection_revoke,
            commands::mcp_audit_list,
            commands::mcp_audit_clear,
            commands::mcp_audit_settings_update,
            commands::export_preview,
            commands::export_run
        ])
        .build(context)
        .expect("error while building Personal Workspace");
    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<AppState>() {
                if let Ok(core) = state.core() {
                    let _ = core.lock_vault(crate::domain::VaultLockReason::AppExit);
                    crate::shortcut::stop_manager(&core);
                }
            }
        }
    });
}
