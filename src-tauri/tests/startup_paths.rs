use personal_workspace_lib::platform::{
    ensure_writable_dir, resolve_startup_dirs, startup_fallback_candidates,
    startup_fallback_candidates_for,
};
use std::path::{Path, PathBuf};

struct TempWorkspace {
    root: PathBuf,
}

impl TempWorkspace {
    fn new(tag: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "pw-startup-{tag}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&root).unwrap();
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    fn file(&self, name: &str) -> PathBuf {
        let path = self.path(name);
        std::fs::write(&path, b"blocked").unwrap();
        path
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn startup_dirs_prefer_writable_defaults() {
    let ws = TempWorkspace::new("default");
    let data = ws.path("data");
    let local = ws.path("local");
    let fallback = ws.path("fallback");
    let (chosen_data, chosen_local) =
        resolve_startup_dirs(Some(&data), Some(&local), std::slice::from_ref(&fallback)).unwrap();
    assert_eq!(chosen_data, data);
    assert_eq!(chosen_local, local);
    assert!(data.is_dir());
    assert!(local.is_dir());
    assert!(!fallback.exists());
}

#[test]
fn startup_dirs_fall_back_when_default_dirs_are_unwritable() {
    let ws = TempWorkspace::new("fallback");
    let blocked_data = ws.file("blocked-data");
    let blocked_local = ws.file("blocked-local");
    let fallback = ws.path("fallback");
    let second = ws.path("second-fallback");
    let (chosen_data, chosen_webview) = resolve_startup_dirs(
        Some(&blocked_data),
        Some(&blocked_local),
        &[fallback.clone(), second.clone()],
    )
    .unwrap();
    assert_eq!(chosen_data, fallback);
    assert_eq!(chosen_webview, fallback.join("webview2"));
    assert!(ensure_writable_dir(&chosen_data).is_ok());
    assert!(ensure_writable_dir(&chosen_webview).is_ok());
    assert!(!second.exists());
}

#[test]
fn startup_dirs_fall_back_webview_only_when_local_data_is_unwritable() {
    let ws = TempWorkspace::new("local-fallback");
    let data = ws.path("data");
    std::fs::create_dir_all(&data).unwrap();
    let blocked_local = ws.file("blocked-local");
    let fallback = ws.path("fallback");
    let (chosen_data, chosen_webview) =
        resolve_startup_dirs(Some(&data), Some(&blocked_local), &[fallback.clone()]).unwrap();
    assert_eq!(chosen_data, data);
    assert_eq!(chosen_webview, data.join("webview2"));
    assert!(ensure_writable_dir(&chosen_webview).is_ok());
    assert!(!fallback.exists());
}

#[test]
fn startup_dirs_return_none_when_no_candidate_is_writable() {
    let ws = TempWorkspace::new("none");
    let blocked_data = ws.file("blocked-data");
    let blocked_local = ws.file("blocked-local");
    let blocked_fallback = ws.file("blocked-fallback");
    assert!(resolve_startup_dirs(
        Some(&blocked_data),
        Some(&blocked_local),
        &[blocked_fallback]
    )
    .is_none());
}

#[test]
fn ensure_writable_dir_rejects_regular_file_and_fallback_is_dedicated() {
    let ws = TempWorkspace::new("file");
    let file = ws.file("regular-file");
    assert!(ensure_writable_dir(Path::new(&file)).is_err());

    let temp_dir = ws.path("temp");
    let profile_dir = ws.path("profile");
    let exe_dir = ws.path("exe");
    let candidates = startup_fallback_candidates_for(
        "com.personalworkspace.app",
        &temp_dir,
        Some(&profile_dir),
        Some(&exe_dir),
    );
    assert_eq!(
        candidates,
        vec![
            profile_dir
                .join("AppData")
                .join("LocalLow")
                .join("com.personalworkspace.app"),
            temp_dir.join("com.personalworkspace.app"),
            exe_dir.join("com.personalworkspace.app-data"),
        ]
    );
    let env_candidates = startup_fallback_candidates("com.personalworkspace.app");
    assert!(!env_candidates.is_empty());
    assert!(env_candidates
        .iter()
        .all(|path| path.to_string_lossy().contains("com.personalworkspace.app")));
    assert!(startup_fallback_candidates("   ").is_empty());
}
