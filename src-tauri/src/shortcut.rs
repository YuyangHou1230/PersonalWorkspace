use crate::domain::*;
use crate::error::{ApiError, ApiResult};
use crate::events::ShortcutPayload;
use crate::repo;
use crate::state::{AppCore, ShortcutCommand, ShortcutState};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Accelerator {
    pub modifiers: u32,
    pub virtual_key: u32,
}

const MOD_ALT: u32 = 0x0001;
const MOD_CONTROL: u32 = 0x0002;
const MOD_SHIFT: u32 = 0x0004;
const MOD_WIN: u32 = 0x0008;
const MOD_NOREPEAT: u32 = 0x4000;

pub fn parse_accelerator(accelerator: &str) -> ApiResult<Accelerator> {
    let trimmed = accelerator.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err(ApiError::validation("快捷键格式不正确"));
    }
    let mut modifiers = 0u32;
    let mut key: Option<u32> = None;
    for raw in trimmed.split('+') {
        let part = raw.trim();
        if part.is_empty() {
            return Err(ApiError::validation("快捷键格式不正确"));
        }
        let lower = part.to_ascii_lowercase();
        match lower.as_str() {
            "ctrl" | "control" => {
                if modifiers & MOD_CONTROL != 0 {
                    return Err(ApiError::validation("快捷键修饰键重复"));
                }
                modifiers |= MOD_CONTROL;
            }
            "alt" => {
                if modifiers & MOD_ALT != 0 {
                    return Err(ApiError::validation("快捷键修饰键重复"));
                }
                modifiers |= MOD_ALT;
            }
            "shift" => {
                if modifiers & MOD_SHIFT != 0 {
                    return Err(ApiError::validation("快捷键修饰键重复"));
                }
                modifiers |= MOD_SHIFT;
            }
            "win" | "meta" | "super" => {
                if modifiers & MOD_WIN != 0 {
                    return Err(ApiError::validation("快捷键修饰键重复"));
                }
                modifiers |= MOD_WIN;
            }
            _ => {
                if key.is_some() {
                    return Err(ApiError::validation("快捷键只能包含一个主键"));
                }
                let vk = if part.len() == 1 {
                    let c = part.chars().next().unwrap().to_ascii_uppercase();
                    if c.is_ascii_alphanumeric() {
                        c as u32
                    } else {
                        return Err(ApiError::validation("不支持的快捷键按键"));
                    }
                } else if lower == "space" {
                    0x20
                } else if lower.starts_with('f') {
                    let digits = &lower[1..];
                    let n: u32 = digits
                        .parse()
                        .map_err(|_| ApiError::validation("不支持的快捷键按键"))?;
                    if !(1..=12).contains(&n) {
                        return Err(ApiError::validation("不支持的快捷键按键"));
                    }
                    0x70 + (n - 1)
                } else {
                    return Err(ApiError::validation("不支持的快捷键按键"));
                };
                key = Some(vk);
            }
        }
    }
    if modifiers == 0 {
        return Err(ApiError::validation("快捷键至少需要一个修饰键"));
    }
    let virtual_key = key.ok_or_else(|| ApiError::validation("快捷键缺少主键"))?;
    Ok(Accelerator {
        modifiers,
        virtual_key,
    })
}

pub fn validate_accelerator(accelerator: &str) -> ApiResult<()> {
    parse_accelerator(accelerator).map(|_| ())
}

fn persist_accelerator(core: &AppCore, accelerator: &str) -> ApiResult<()> {
    core.with_tx(|conn| {
        repo::set_setting_raw(
            conn,
            "capture_shortcut",
            &serde_json::json!(accelerator.trim()),
        )
    })
}

pub fn apply_shortcut(core: &AppCore, accelerator: &str) -> ApiResult<()> {
    parse_accelerator(accelerator)?;
    let manager = core
        .shortcut_tx
        .lock()
        .map_err(|_| ApiError::internal())?
        .clone();
    if let Some(tx) = manager {
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        tx.send(ShortcutCommand::Register {
            accelerator: accelerator.trim().to_string(),
            reply: reply_tx,
        })
        .map_err(|_| ApiError::internal())?;
        match reply_rx.recv_timeout(Duration::from_secs(3)) {
            Ok(Ok(())) => {
                persist_accelerator(core, accelerator)?;
                let mut state = core.shortcut.lock().map_err(|_| ApiError::internal())?;
                state.accelerator = accelerator.trim().to_string();
                state.registered = true;
                state.error_code = None;
                Ok(())
            }
            Ok(Err(err)) => Err(err),
            Err(_) => Err(ApiError::internal()),
        }
    } else {
        // No native shortcut manager (e.g. tests / non-Windows): persist the preference.
        persist_accelerator(core, accelerator)?;
        let mut state = core.shortcut.lock().map_err(|_| ApiError::internal())?;
        state.accelerator = accelerator.trim().to_string();
        state.registered = false;
        state.error_code = None;
        Ok(())
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::ffi::c_void;

    type Bool = i32;
    const HOTKEY_ID: i32 = 1;
    const WM_HOTKEY: u32 = 0x0312;
    const PM_REMOVE: u32 = 0x0001;

    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct Msg {
        hwnd: *mut c_void,
        message: u32,
        w_param: usize,
        l_param: isize,
        time: u32,
        pt: Point,
        l_private: u32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn RegisterHotKey(hwnd: *mut c_void, id: i32, fs_modifiers: u32, vk: u32) -> Bool;
        fn UnregisterHotKey(hwnd: *mut c_void, id: i32) -> Bool;
        fn PeekMessageW(
            lp_msg: *mut Msg,
            hwnd: *mut c_void,
            w_msg_filter_min: u32,
            w_msg_filter_max: u32,
            w_remove_msg: u32,
        ) -> Bool;
    }

    fn register(parsed: Accelerator) -> bool {
        unsafe {
            RegisterHotKey(
                std::ptr::null_mut(),
                HOTKEY_ID,
                parsed.modifiers | MOD_NOREPEAT,
                parsed.virtual_key,
            ) != 0
        }
    }

    fn unregister() {
        unsafe {
            UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID);
        }
    }

    fn capture_webview_data_dir(handle: &tauri::AppHandle) -> Option<std::path::PathBuf> {
        use tauri::Manager;
        let identifier = handle.config().identifier.clone();
        let default_data = handle.path().app_data_dir().ok();
        let default_local = handle.path().app_local_data_dir().ok();
        let fallbacks = crate::platform::startup_fallback_candidates(&identifier);
        crate::platform::resolve_startup_dirs(
            default_data.as_deref(),
            default_local.as_deref(),
            &fallbacks,
        )
        .map(|(_, webview_data_dir)| webview_data_dir)
    }

    fn open_capture_window(handle: tauri::AppHandle) {
        use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
        let handle_for_window = handle.clone();
        let webview_data_dir = capture_webview_data_dir(&handle);
        let _ = handle.run_on_main_thread(move || {
            if let Some(window) = handle_for_window.get_webview_window("capture") {
                let _ = window.show();
                let _ = window.set_focus();
                return;
            }
            let url = WebviewUrl::App(std::path::PathBuf::from("index.html#/capture"));
            let mut builder = WebviewWindowBuilder::new(&handle_for_window, "capture", url)
                .title("快速捕获")
                .inner_size(560.0, 360.0)
                .resizable(false)
                .always_on_top(true);
            if let Some(dir) = webview_data_dir {
                builder = builder.data_directory(dir);
            }
            let _ = builder.build();
        });
    }

    pub fn spawn_manager(core: Arc<AppCore>, app: Option<tauri::AppHandle>) {
        let (tx, rx) = mpsc::channel::<ShortcutCommand>();
        if let Ok(mut slot) = core.shortcut_tx.lock() {
            *slot = Some(tx);
        }
        let initial = core
            .shortcut
            .lock()
            .map(|s| s.accelerator.clone())
            .unwrap_or_else(|_| "Ctrl+Alt+Space".to_string());
        std::thread::Builder::new()
            .name("shortcut-manager".to_string())
            .spawn(move || {
                let mut current: Option<(String, Accelerator)> = None;
                if let Ok(parsed) = parse_accelerator(&initial) {
                    if register(parsed) {
                        current = Some((initial.clone(), parsed));
                        if let Ok(mut state) = core.shortcut.lock() {
                            state.registered = true;
                            state.error_code = None;
                        }
                    } else {
                        if let Ok(mut state) = core.shortcut.lock() {
                            state.registered = false;
                            state.error_code = Some("SHORTCUT_CONFLICT".to_string());
                        }
                        let _ = core.emit(
                            "shortcut_conflict",
                            serde_json::to_value(ShortcutPayload {
                                accelerator: initial.clone(),
                            })
                            .unwrap_or_default(),
                        );
                    }
                }
                loop {
                    while let Ok(command) = rx.try_recv() {
                        match command {
                            ShortcutCommand::Register { accelerator, reply } => {
                                let parsed = match parse_accelerator(&accelerator) {
                                    Ok(p) => p,
                                    Err(e) => {
                                        let _ = reply.send(Err(e));
                                        continue;
                                    }
                                };
                                if let Some((_, old)) = current.take() {
                                    let _ = old;
                                    unregister();
                                }
                                if register(parsed) {
                                    current = Some((accelerator.clone(), parsed));
                                    if let Ok(mut state) = core.shortcut.lock() {
                                        state.accelerator = accelerator;
                                        state.registered = true;
                                        state.error_code = None;
                                    }
                                    let _ = reply.send(Ok(()));
                                } else {
                                    if let Ok(mut state) = core.shortcut.lock() {
                                        state.registered = false;
                                        state.error_code = Some("SHORTCUT_CONFLICT".to_string());
                                    }
                                    let _ = core.emit(
                                        "shortcut_conflict",
                                        serde_json::to_value(ShortcutPayload {
                                            accelerator: accelerator.clone(),
                                        })
                                        .unwrap_or_default(),
                                    );
                                    let _ = reply.send(Err(ApiError::from_code("SHORTCUT_CONFLICT")));
                                }
                            }
                            ShortcutCommand::Shutdown => {
                                if current.take().is_some() {
                                    unregister();
                                }
                                return;
                            }
                        }
                    }
                    unsafe {
                        let mut msg = Msg {
                            hwnd: std::ptr::null_mut(),
                            message: 0,
                            w_param: 0,
                            l_param: 0,
                            time: 0,
                            pt: Point { x: 0, y: 0 },
                            l_private: 0,
                        };
                        while PeekMessageW(
                            &mut msg,
                            std::ptr::null_mut(),
                            0,
                            0,
                            PM_REMOVE,
                        ) != 0
                        {
                            if msg.message == WM_HOTKEY && msg.w_param == HOTKEY_ID as usize {
                                if let Some((name, _)) = &current {
                                    let _ = core.emit(
                                        "shortcut_triggered",
                                        serde_json::to_value(ShortcutPayload {
                                            accelerator: name.clone(),
                                        })
                                        .unwrap_or_default(),
                                    );
                                }
                                if let Some(app_handle) = app.as_ref() {
                                    open_capture_window(app_handle.clone());
                                }
                            }
                        }
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
            })
            .ok();
    }
}

pub fn start_manager(core: Arc<AppCore>, app: Option<tauri::AppHandle>) {
    #[cfg(windows)]
    {
        native::spawn_manager(core, app);
    }
    #[cfg(not(windows))]
    {
        let _ = (core, app);
    }
}

pub fn stop_manager(core: &AppCore) {
    if let Ok(mut slot) = core.shortcut_tx.lock() {
        if let Some(tx) = slot.take() {
            let _ = tx.send(ShortcutCommand::Shutdown);
        }
    }
}

pub fn initial_state(accelerator: String) -> Arc<Mutex<ShortcutState>> {
    Arc::new(Mutex::new(ShortcutState {
        accelerator,
        registered: false,
        error_code: None,
    }))
}

pub fn _unused_atomic() -> AtomicBool {
    AtomicBool::new(false)
}
