use std::path::{Path, PathBuf};

/// Ensures `path` is a directory and actually writable by the current process.
///
/// `create_dir_all` succeeds when a directory already exists even if it is not
/// writable, so we probe with a uniquely named file and remove it immediately.
pub fn ensure_writable_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)?;
    let probe = path.join(format!(".write-probe-{}", uuid::Uuid::new_v4()));
    let result = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe);
    match result {
        Ok(file) => {
            drop(file);
            let _ = std::fs::remove_file(&probe);
            Ok(())
        }
        Err(err) => {
            let _ = std::fs::remove_file(&probe);
            Err(err)
        }
    }
}

/// Dedicated fallback locations used only when the standard app directories
/// cannot be created or written by the current process.
///
/// `AppData\LocalLow` is writable by low-integrity processes and is preferred
/// for persistent fallback data; the process temp directory and a directory
/// next to the executable are further last-resort candidates.
pub fn startup_fallback_candidates_for(
    identifier: &str,
    temp_dir: &Path,
    profile_dir: Option<&Path>,
    exe_dir: Option<&Path>,
) -> Vec<PathBuf> {
    let safe_name = identifier.trim().replace(['/', '\\', ':'], "_");
    if safe_name.is_empty() {
        return Vec::new();
    }
    let mut candidates = Vec::new();
    if let Some(profile) = profile_dir {
        candidates.push(
            profile
                .join("AppData")
                .join("LocalLow")
                .join(&safe_name),
        );
    }
    candidates.push(temp_dir.join(&safe_name));
    if let Some(exe_dir) = exe_dir {
        candidates.push(exe_dir.join(format!("{safe_name}-data")));
    }
    candidates
}

pub fn startup_fallback_candidates(identifier: &str) -> Vec<PathBuf> {
    let temp_dir = std::env::temp_dir();
    let profile_dir = std::env::var_os("USERPROFILE").map(PathBuf::from);
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    startup_fallback_candidates_for(
        identifier,
        &temp_dir,
        profile_dir.as_deref(),
        exe_dir.as_deref(),
    )
}

/// Chooses a writable workspace data directory and WebView2 data directory.
///
/// Normal writable defaults are always preferred unchanged. If the platform
/// default cannot be written (for example a restricted profile/sandbox), the
/// workspace data falls back to the first writable dedicated candidate, and the
/// WebView2 data directory falls back to a `webview2` subdirectory of the
/// resolved data directory.
pub fn resolve_startup_dirs(
    default_data: Option<&Path>,
    default_local: Option<&Path>,
    fallback_candidates: &[PathBuf],
) -> Option<(PathBuf, PathBuf)> {
    let data_dir = default_data
        .filter(|path| ensure_writable_dir(path).is_ok())
        .map(Path::to_path_buf)
        .or_else(|| {
            fallback_candidates
                .iter()
                .find(|path| ensure_writable_dir(path).is_ok())
                .cloned()
        })?;
    let webview_data_dir = default_local
        .filter(|path| ensure_writable_dir(path).is_ok())
        .map(Path::to_path_buf)
        .or_else(|| {
            let candidate = data_dir.join("webview2");
            if ensure_writable_dir(&candidate).is_ok() {
                Some(candidate)
            } else {
                None
            }
        })?;
    Some((data_dir, webview_data_dir))
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr;

    type Bool = i32;

    #[repr(C)]
    struct LastInputInfo {
        cb_size: u32,
        dw_time: u32,
    }

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    #[link(name = "user32")]
    extern "system" {
        fn OpenInputDesktop(dw_flags: u32, f_inherit: i32, dw_desired_access: u32) -> *mut c_void;
        fn CloseDesktop(h_desk: *mut c_void) -> Bool;
        fn GetLastInputInfo(plii: *mut LastInputInfo) -> Bool;
        fn ShellExecuteW(
            hwnd: *mut c_void,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount64() -> u64;
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const DataBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> Bool;
        fn CryptUnprotectData(
            p_data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> Bool;
    }

    #[link(name = "wininet")]
    extern "system" {
        fn InternetGetConnectedState(lpdw_flags: *mut u32, dw_reserved: u32) -> Bool;
    }

    const DESKTOP_SWITCHDESKTOP: u32 = 0x0001;
    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x01;
    const SW_SHOWNORMAL: i32 = 1;

    fn to_wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn session_is_locked() -> bool {
        unsafe {
            let handle = OpenInputDesktop(0, 0, DESKTOP_SWITCHDESKTOP);
            if !handle.is_null() {
                CloseDesktop(handle);
                return false;
            }
            let mut info = LastInputInfo {
                cb_size: std::mem::size_of::<LastInputInfo>() as u32,
                dw_time: 0,
            };
            if GetLastInputInfo(&mut info) == 0 {
                false
            } else {
                true
            }
        }
    }

    pub fn idle_milliseconds() -> u64 {
        unsafe {
            let mut info = LastInputInfo {
                cb_size: std::mem::size_of::<LastInputInfo>() as u32,
                dw_time: 0,
            };
            if GetLastInputInfo(&mut info) == 0 {
                return 0;
            }
            let now = GetTickCount64() as u32;
            now.wrapping_sub(info.dw_time) as u64
        }
    }

    pub fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
        if plain.is_empty() {
            return Ok(Vec::new());
        }
        unsafe {
            let input = DataBlob {
                cb_data: plain.len() as u32,
                pb_data: plain.as_ptr() as *mut u8,
            };
            let mut output = DataBlob {
                cb_data: 0,
                pb_data: ptr::null_mut(),
            };
            let ok = CryptProtectData(
                &input,
                ptr::null(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            );
            if ok == 0 {
                return Err("dpapi_protect_failed".to_string());
            }
            let result = if output.pb_data.is_null() || output.cb_data == 0 {
                Vec::new()
            } else {
                std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec()
            };
            if !output.pb_data.is_null() {
                LocalFree(output.pb_data as *mut c_void);
            }
            Ok(result)
        }
    }

    pub fn dpapi_unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
        if cipher.is_empty() {
            return Ok(Vec::new());
        }
        unsafe {
            let input = DataBlob {
                cb_data: cipher.len() as u32,
                pb_data: cipher.as_ptr() as *mut u8,
            };
            let mut output = DataBlob {
                cb_data: 0,
                pb_data: ptr::null_mut(),
            };
            let ok = CryptUnprotectData(
                &input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            );
            if ok == 0 {
                return Err("dpapi_unprotect_failed".to_string());
            }
            let result = if output.pb_data.is_null() || output.cb_data == 0 {
                Vec::new()
            } else {
                std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec()
            };
            if !output.pb_data.is_null() {
                LocalFree(output.pb_data as *mut c_void);
            }
            Ok(result)
        }
    }

    pub fn shell_open(path: &Path) -> Result<(), String> {
        let wide_path = to_wide(&path.to_string_lossy());
        let wide_open = to_wide("open");
        unsafe {
            let result = ShellExecuteW(
                ptr::null_mut(),
                wide_open.as_ptr(),
                wide_path.as_ptr(),
                ptr::null(),
                ptr::null(),
                SW_SHOWNORMAL,
            );
            if result > 32 {
                Ok(())
            } else {
                Err("shell_execute_failed".to_string())
            }
        }
    }

    pub fn network_available() -> bool {
        unsafe {
            let mut flags: u32 = 0;
            InternetGetConnectedState(&mut flags, 0) != 0
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use std::path::Path;

    pub fn session_is_locked() -> bool {
        false
    }
    pub fn idle_milliseconds() -> u64 {
        0
    }
    pub fn dpapi_protect(_plain: &[u8]) -> Result<Vec<u8>, String> {
        Err("dpapi_unavailable".to_string())
    }
    pub fn dpapi_unprotect(_cipher: &[u8]) -> Result<Vec<u8>, String> {
        Err("dpapi_unavailable".to_string())
    }
    pub fn shell_open(_path: &Path) -> Result<(), String> {
        Err("shell_open_unavailable".to_string())
    }
    pub fn network_available() -> bool {
        true
    }
}

pub fn session_is_locked() -> bool {
    imp::session_is_locked()
}

pub fn idle_milliseconds() -> u64 {
    imp::idle_milliseconds()
}

pub fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    imp::dpapi_protect(plain)
}

pub fn dpapi_unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
    imp::dpapi_unprotect(cipher)
}

pub fn shell_open(path: &Path) -> Result<(), String> {
    imp::shell_open(path)
}

pub fn network_available() -> bool {
    imp::network_available()
}
