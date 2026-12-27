use crate::db::{WorkspacePaths, CURRENT_SCHEMA_VERSION};
use crate::domain::*;
use crate::dto::*;
use crate::error::{ApiError, ApiResult};
use crate::repo;
use crate::security::{
    aead_decrypt, aead_encrypt, derive_kdf_key, random_bytes, sha256_bytes, sha256_hex, KdfParams,
    KEY_LEN, NONCE_LEN,
};
use crate::state::{AppCore, RestorePreviewEntry};
use base64::Engine as _;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, ErrorKind, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

const MAGIC: &[u8; 8] = b"PWBACKUP";
const BACKUP_FORMAT_VERSION: u32 = 1;
const CHUNK_SIZE: usize = 1024 * 1024;
const MAX_HEADER_LEN: u32 = 64 * 1024;
const MAX_MANIFEST_LEN: u32 = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KdfHeader {
    algorithm: String,
    salt_b64: String,
    memory_kib: u32,
    iterations: u32,
    parallelism: u32,
    output_len: u32,
}

impl KdfHeader {
    fn from_params(salt: &[u8], params: &KdfParams) -> Self {
        Self {
            algorithm: "argon2id".to_string(),
            salt_b64: base64::engine::general_purpose::STANDARD.encode(salt),
            memory_kib: params.memory_kib,
            iterations: params.iterations,
            parallelism: params.parallelism,
            output_len: params.output_len,
        }
    }

    fn to_params_and_salt(&self) -> ApiResult<(KdfParams, Vec<u8>)> {
        if self.algorithm != "argon2id" {
            return Err(ApiError::from_code("BACKUP_UNSUPPORTED_VERSION"));
        }
        let salt = base64::engine::general_purpose::STANDARD
            .decode(self.salt_b64.as_bytes())
            .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
        let params = KdfParams {
            memory_kib: self.memory_kib,
            iterations: self.iterations,
            parallelism: self.parallelism,
            output_len: self.output_len,
        };
        params
            .validate()
            .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
        if salt.len() < 8 || salt.len() > 64 {
            return Err(ApiError::from_code("BACKUP_CORRUPTED"));
        }
        Ok((params, salt))
    }

    fn binding_string(&self) -> String {
        format!(
            "{}:{}:{}:{}:{}:{}",
            self.algorithm,
            self.salt_b64,
            self.memory_kib,
            self.iterations,
            self.parallelism,
            self.output_len
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupHeader {
    format_version: u32,
    created_at: String,
    schema_version: i64,
    app_version: String,
    vault_id: String,
    envelope_version: i64,
    kdf: KdfHeader,
    backup_key_kdf: KdfHeader,
    wrap_nonce_b64: String,
    wrapped_backup_key_b64: String,
    base_nonce_b64: String,
    chunk_size: u32,
    manifest_sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestFile {
    path: String,
    size: i64,
    sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestCounts {
    notes: i64,
    software: i64,
    credentials: i64,
    attachments: i64,
    versions: i64,
    tags: i64,
    folders: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupManifest {
    format_version: u32,
    created_at: String,
    schema_version: i64,
    app_version: String,
    counts: ManifestCounts,
    files: Vec<ManifestFile>,
}

fn backup_wrap_aad(
    format_version: u32,
    vault_id: &str,
    envelope_version: i64,
    backup_key_kdf: &KdfHeader,
) -> Vec<u8> {
    format!(
        "PWBACKUP|wrap|v{}|{}|{}|{}",
        format_version,
        vault_id,
        envelope_version,
        backup_key_kdf.binding_string()
    )
    .into_bytes()
}

fn chunk_nonce(base_nonce: &[u8], index: u64) -> ApiResult<[u8; NONCE_LEN]> {
    if base_nonce.len() != NONCE_LEN {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let mut nonce = [0u8; NONCE_LEN];
    nonce[..16].copy_from_slice(&base_nonce[..16]);
    nonce[16..24].copy_from_slice(&index.to_be_bytes());
    Ok(nonce)
}

fn chunk_aad(header_hash: &[u8; 32], index: u64, final_flag: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(41);
    out.extend_from_slice(header_hash);
    out.extend_from_slice(&index.to_be_bytes());
    out.push(if final_flag { 1 } else { 0 });
    out
}

const BACKUP_PROBE_PREFIX: &str = ".write-probe-";
const BACKUP_PROBE_ATTEMPTS: usize = 8;

struct ProbeFileGuard {
    path: PathBuf,
    armed: bool,
}

impl ProbeFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn cleanup(&mut self) -> std::io::Result<()> {
        match std::fs::remove_file(&self.path) {
            Ok(()) => {
                self.armed = false;
                Ok(())
            }
            Err(err) if err.kind() == ErrorKind::NotFound => {
                self.armed = false;
                Ok(())
            }
            Err(err) => Err(err),
        }
    }
}

impl Drop for ProbeFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

fn write_probe_with_name<F: FnMut() -> String>(
    dir: &Path,
    mut make_name: F,
) -> std::io::Result<()> {
    let mut last_collision = None;
    for _ in 0..BACKUP_PROBE_ATTEMPTS {
        let name = make_name();
        if name.is_empty() || name.contains(['/', '\\']) {
            return Err(std::io::Error::new(
                ErrorKind::InvalidInput,
                "invalid backup write probe file name",
            ));
        }
        let probe_path = dir.join(&name);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&probe_path)
        {
            Ok(mut file) => {
                let mut guard = ProbeFileGuard::new(probe_path);
                let write_result = file.write_all(b"probe").and_then(|_| file.flush());
                drop(file);
                let cleanup_result = guard.cleanup();
                write_result?;
                cleanup_result?;
                return Ok(());
            }
            Err(err) if err.kind() == ErrorKind::AlreadyExists => {
                last_collision = Some(err);
            }
            Err(err) => return Err(err),
        }
    }
    Err(last_collision.unwrap_or_else(|| {
        std::io::Error::new(
            ErrorKind::AlreadyExists,
            "unable to create a unique backup write probe file",
        )
    }))
}

fn probe_dir_writable(dir: &Path) -> std::io::Result<()> {
    write_probe_with_name(dir, || format!("{}{}", BACKUP_PROBE_PREFIX, new_id()))
}

fn backup_path_is_canonically_forbidden(path: &Path) -> bool {
    match std::fs::canonicalize(path) {
        Ok(canonical) => {
            let text = canonical.to_string_lossy();
            let normalized = if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
                format!(r"\\{rest}")
            } else if let Some(rest) = text.strip_prefix(r"\\?\") {
                rest.to_string()
            } else {
                text.to_string()
            };
            path_is_forbidden_for_write(Path::new(&normalized))
        }
        Err(_) => false,
    }
}

fn check_existing_backup_dir(
    path: &Path,
    invalid_code: &str,
    unavailable_code: &str,
) -> ApiResult<()> {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_dir() => Ok(()),
        Ok(_) => Err(ApiError::from_code(invalid_code)),
        Err(err) if err.kind() == ErrorKind::NotFound => {
            Err(ApiError::from_code(invalid_code))
        }
        Err(_) => Err(ApiError::from_code(unavailable_code)),
    }
}

fn validate_backup_dir_setting_with_probe<F: FnMut() -> String>(
    dir: &str,
    make_probe: F,
) -> ApiResult<String> {
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return Err(ApiError::from_code("INVALID_PATH"));
    }
    let path = PathBuf::from(trimmed);
    if path_is_forbidden_for_write(&path) {
        return Err(ApiError::from_code("INVALID_PATH"));
    }
    check_existing_backup_dir(&path, "INVALID_PATH", "BACKUP_DIR_UNAVAILABLE")?;
    if backup_path_is_canonically_forbidden(&path) {
        return Err(ApiError::from_code("INVALID_PATH"));
    }
    write_probe_with_name(&path, make_probe)
        .map_err(|_| ApiError::from_code("BACKUP_DIR_UNAVAILABLE"))?;
    Ok(trimmed.to_string())
}

/// Validates a user-selected backup directory before it is persisted.
///
/// The directory must already exist, be an absolute non-system directory, and
/// pass a non-destructive write probe (a uniquely named probe file is created
/// with `create_new` and removed afterwards). `INVALID_PATH` covers missing,
/// non-directory, relative, or forbidden paths; `BACKUP_DIR_UNAVAILABLE` covers
/// write-probe or probe-cleanup failures.
pub(crate) fn validate_backup_dir_setting(dir: &str) -> ApiResult<String> {
    validate_backup_dir_setting_with_probe(dir, || {
        format!("{}{}", BACKUP_PROBE_PREFIX, new_id())
    })
}

fn resolve_configured_backup_dir(dir: &str) -> ApiResult<PathBuf> {
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return Err(ApiError::from_code("BACKUP_DIR_UNAVAILABLE"));
    }
    let path = PathBuf::from(trimmed);
    if path_is_forbidden_for_write(&path) {
        return Err(ApiError::from_code("BACKUP_DIR_UNAVAILABLE"));
    }
    check_existing_backup_dir(&path, "BACKUP_DIR_UNAVAILABLE", "BACKUP_DIR_UNAVAILABLE")?;
    if backup_path_is_canonically_forbidden(&path) {
        return Err(ApiError::from_code("BACKUP_DIR_UNAVAILABLE"));
    }
    probe_dir_writable(&path).map_err(|_| ApiError::from_code("BACKUP_DIR_UNAVAILABLE"))?;
    Ok(path)
}

fn resolve_default_backup_dir(core: &AppCore) -> ApiResult<PathBuf> {
    let dir = core.paths.backups_dir.clone();
    std::fs::create_dir_all(&dir).map_err(|_| ApiError::from_code("BACKUP_DIR_UNAVAILABLE"))?;
    check_existing_backup_dir(&dir, "BACKUP_DIR_UNAVAILABLE", "BACKUP_DIR_UNAVAILABLE")?;
    probe_dir_writable(&dir).map_err(|_| ApiError::from_code("BACKUP_DIR_UNAVAILABLE"))?;
    Ok(dir)
}

fn resolve_backup_dir(core: &AppCore) -> ApiResult<PathBuf> {
    let configured = core.with_conn(|conn| Ok(repo::get_setting_opt_string(conn, "backup_dir")))?;
    match configured {
        Some(dir) => resolve_configured_backup_dir(&dir),
        None => resolve_default_backup_dir(core),
    }
}

pub fn backup_status(core: &AppCore) -> ApiResult<BackupStatusResponse> {
    let configured = core.with_conn(|conn| Ok(repo::get_setting_opt_string(conn, "backup_dir")))?;
    let display_dir = configured
        .clone()
        .unwrap_or_else(|| core.paths.backups_dir.to_string_lossy().to_string());
    let dir_error = match &configured {
        Some(dir) => resolve_configured_backup_dir(dir).err(),
        None => resolve_default_backup_dir(core).err(),
    };
    let (schedule_enabled, retention_count) = core.with_conn(|conn| {
        Ok((
            repo::get_setting_bool(conn, "backup_schedule_enabled", true),
            repo::get_setting_i64(conn, "backup_retention_count", 30),
        ))
    })?;
    let (latest_success, latest_failure) = core.with_conn(|conn| {
        Ok((
            repo::latest_backup_row(conn, "succeeded")?,
            repo::latest_backup_row(conn, "failed")?,
        ))
    })?;
    let runtime = core
        .backup_runtime
        .lock()
        .map_err(|_| ApiError::internal())?
        .clone();
    let state = if runtime.running {
        BackupState::Running
    } else if dir_error.is_some() {
        BackupState::Failed
    } else if runtime.needs_unlock {
        BackupState::NeedsUnlock
    } else {
        match (&latest_success, &latest_failure) {
            (Some((s_at, _, _, _)), Some((f_at, _, _, _))) => {
                if f_at > s_at {
                    BackupState::Failed
                } else {
                    BackupState::Succeeded
                }
            }
            (Some(_), None) => BackupState::Succeeded,
            (None, Some(_)) => BackupState::Failed,
            (None, None) => BackupState::Never,
        }
    };
    let last_error_code = if let Some(err) = &dir_error {
        Some(err.code.clone())
    } else {
        latest_failure.as_ref().and_then(|r| r.3.clone())
    };
    Ok(BackupStatusResponse {
        state,
        last_success_at: latest_success.as_ref().map(|r| r.0.clone()),
        last_success_file_name: latest_success.as_ref().map(|r| r.1.clone()),
        last_backup_size_bytes: latest_success.as_ref().map(|r| r.2),
        last_error_code,
        last_error_at: latest_failure.as_ref().map(|r| r.0.clone()),
        backup_dir: display_dir,
        schedule_enabled,
        retention_count,
        needs_unlock: runtime.needs_unlock,
    })
}

pub fn backup_list(core: &AppCore, req: BackupListRequest) -> ApiResult<BackupListResponse> {
    let (limit, offset) = validate_limit_offset(req.limit, req.offset)?;
    core.with_conn(|conn| {
        let (backups, total) = repo::list_backup_records(conn, limit, offset)?;
        Ok(BackupListResponse {
            backups,
            total,
            limit,
            offset,
        })
    })
}

pub fn backup_settings_update(
    core: &AppCore,
    req: BackupSettingsUpdateRequest,
) -> ApiResult<BackupStatusResponse> {
    let validated_backup_dir = match &req.backup_dir {
        Some(Some(dir)) => Some(validate_backup_dir_setting(dir)?),
        _ => None,
    };
    if let Some(count) = req.retention_count {
        if !(1..=30).contains(&count) {
            return Err(ApiError::validation("备份保留数量必须在 1 到 30 之间"));
        }
    }
    core.with_tx(|conn| {
        if let Some(value) = &validated_backup_dir {
            repo::set_setting_raw(conn, "backup_dir", &serde_json::json!(value))?;
        } else if req.backup_dir.as_ref().map(|dir| dir.is_none()).unwrap_or(false) {
            conn.execute("DELETE FROM settings WHERE key = 'backup_dir'", [])?;
        }
        if let Some(enabled) = req.schedule_enabled {
            repo::set_setting_raw(conn, "backup_schedule_enabled", &serde_json::json!(enabled))?;
        }
        if let Some(count) = req.retention_count {
            repo::set_setting_raw(conn, "backup_retention_count", &serde_json::json!(count))?;
        }
        Ok(())
    })?;
    backup_status(core)
}

enum InnerItem {
    Bytes(Vec<u8>),
    File { path: PathBuf, len: u64 },
}

struct InnerSource {
    items: Vec<InnerItem>,
    next_item: usize,
    bytes_offset: usize,
    current_file: Option<File>,
    current_remaining: u64,
}

impl InnerSource {
    fn new(items: Vec<InnerItem>) -> Self {
        Self {
            items,
            next_item: 0,
            bytes_offset: 0,
            current_file: None,
            current_remaining: 0,
        }
    }

    fn read_some(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        loop {
            if self.next_item >= self.items.len() {
                return Ok(0);
            }
            match &mut self.items[self.next_item] {
                InnerItem::Bytes(data) => {
                    if self.bytes_offset >= data.len() {
                        self.next_item += 1;
                        self.bytes_offset = 0;
                        continue;
                    }
                    let available = data.len() - self.bytes_offset;
                    let n = available.min(buf.len());
                    buf[..n].copy_from_slice(&data[self.bytes_offset..self.bytes_offset + n]);
                    self.bytes_offset += n;
                    if self.bytes_offset >= data.len() {
                        self.next_item += 1;
                        self.bytes_offset = 0;
                    }
                    return Ok(n);
                }
                InnerItem::File { path, len } => {
                    if self.current_file.is_none() {
                        self.current_file = Some(File::open(path)?);
                        self.current_remaining = *len;
                    }
                    if self.current_remaining == 0 {
                        self.current_file = None;
                        self.next_item += 1;
                        continue;
                    }
                    let max = (self.current_remaining as usize).min(buf.len());
                    let n = self
                        .current_file
                        .as_mut()
                        .unwrap()
                        .read(&mut buf[..max])?;
                    if n == 0 {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::UnexpectedEof,
                            "file truncated",
                        ));
                    }
                    self.current_remaining -= n as u64;
                    if self.current_remaining == 0 {
                        self.current_file = None;
                        self.next_item += 1;
                    }
                    return Ok(n);
                }
            }
        }
    }
}

fn hash_file(path: &Path) -> ApiResult<(String, u64)> {
    let mut file = File::open(path)?;
    let mut hasher = sha2::Sha256::new();
    use sha2::Digest;
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        hasher.update(&buf[..n]);
    }
    Ok((hex::encode(hasher.finalize()), total))
}

struct SnapshotInfo {
    snap_path: PathBuf,
    snap_size: u64,
    manifest: BackupManifest,
    manifest_json: String,
    settings_bytes: Vec<u8>,
    attachments: Vec<(String, PathBuf, u64)>,
}

fn build_snapshot(core: &AppCore, tmp_dir: &Path) -> ApiResult<SnapshotInfo> {
    std::fs::create_dir_all(tmp_dir)?;
    let snap_path = tmp_dir.join("workspace.db");
    if snap_path.exists() {
        std::fs::remove_file(&snap_path)?;
    }
    let snap_str = snap_path
        .to_str()
        .ok_or_else(|| ApiError::from_code("BACKUP_SNAPSHOT_FAILED"))?
        .to_string();
    // VACUUM INTO creates a transactionally consistent database image that
    // includes all committed WAL pages, without ignoring a busy checkpoint.
    // Also compare live counts while holding the same DB lock so any missing
    // committed data is detected before the backup is sealed.
    let live_counts = core.with_conn(|conn| {
        conn.execute("VACUUM INTO ?1", params![snap_str])
            .map_err(|_| ApiError::from_code("BACKUP_SNAPSHOT_FAILED"))?;
        Ok(ManifestCounts {
            notes: repo::count_items_by_type(conn, ItemType::Note, true),
            software: repo::count_items_by_type(conn, ItemType::Software, true),
            credentials: repo::count_items_by_type(conn, ItemType::Credential, true),
            attachments: repo::count_table_rows(conn, "attachments"),
            versions: repo::count_table_rows(conn, "note_versions"),
            tags: repo::count_table_rows(conn, "tags"),
            folders: repo::count_table_rows(conn, "folders"),
        })
    })?;
    if !snap_path.is_file() {
        return Err(ApiError::from_code("BACKUP_SNAPSHOT_FAILED"));
    }
    let snap_conn = Connection::open(&snap_path)?;
    snap_conn.execute_batch(
        "DELETE FROM agent_connections;
         DELETE FROM mcp_idempotency;
         DELETE FROM audit_log;
         DELETE FROM ai_request_log;
         PRAGMA journal_mode=DELETE;",
    )?;
    let integrity: String = snap_conn.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    if integrity != "ok" {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let fk_violations: i64 = {
        let mut stmt = snap_conn.prepare("PRAGMA foreign_key_check")?;
        let mut rows = stmt.query([])?;
        let mut count = 0i64;
        while rows.next()?.is_some() {
            count += 1;
        }
        count
    };
    if fk_violations > 0 {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let schema_version = crate::db::read_meta_int(&snap_conn)?;
    let counts = ManifestCounts {
        notes: repo::count_items_by_type(&snap_conn, ItemType::Note, true),
        software: repo::count_items_by_type(&snap_conn, ItemType::Software, true),
        credentials: repo::count_items_by_type(&snap_conn, ItemType::Credential, true),
        attachments: repo::count_table_rows(&snap_conn, "attachments"),
        versions: repo::count_table_rows(&snap_conn, "note_versions"),
        tags: repo::count_table_rows(&snap_conn, "tags"),
        folders: repo::count_table_rows(&snap_conn, "folders"),
    };
    if counts.notes != live_counts.notes
        || counts.software != live_counts.software
        || counts.credentials != live_counts.credentials
        || counts.attachments != live_counts.attachments
        || counts.versions != live_counts.versions
        || counts.tags != live_counts.tags
        || counts.folders != live_counts.folders
    {
        return Err(ApiError::from_code("BACKUP_SNAPSHOT_FAILED"));
    }
    let mut settings_map = serde_json::Map::new();
    {
        let mut stmt = snap_conn.prepare("SELECT key, value_json FROM settings ORDER BY key")?;
        let rows =
            stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
        for row in rows {
            let (k, v) = row?;
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&v) {
                settings_map.insert(k, parsed);
            }
        }
    }
    let settings_bytes =
        serde_json::to_vec_pretty(&serde_json::Value::Object(settings_map)).unwrap_or_default();
    let attachment_shas: Vec<(String, i64)> = {
        let mut stmt = snap_conn.prepare(
            "SELECT sha256, MAX(size_bytes) FROM attachments GROUP BY sha256 ORDER BY sha256",
        )?;
        let rows =
            stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        out
    };
    drop(snap_conn);
    let (snap_sha, snap_size) = hash_file(&snap_path)?;
    let created_at = now_iso();
    let mut files = vec![
        ManifestFile {
            path: "workspace.db".to_string(),
            size: snap_size as i64,
            sha256: snap_sha,
        },
        ManifestFile {
            path: "settings.json".to_string(),
            size: settings_bytes.len() as i64,
            sha256: sha256_hex(&settings_bytes),
        },
    ];
    let mut attachments = Vec::new();
    for (sha, _db_size) in &attachment_shas {
        if sha.len() < 2 {
            return Err(ApiError::from_code("ATTACHMENT_INTEGRITY_FAILED"));
        }
        let path = core.paths.attachments_dir.join(&sha[..2]).join(sha);
        if !path.exists() {
            return Err(ApiError::from_code("ATTACHMENT_INTEGRITY_FAILED"));
        }
        let (actual_sha, actual_size) = hash_file(&path)?;
        if actual_sha != *sha {
            return Err(ApiError::from_code("ATTACHMENT_INTEGRITY_FAILED"));
        }
        let rel = format!("attachments/{}/{}", &sha[..2], sha);
        files.push(ManifestFile {
            path: rel.clone(),
            size: actual_size as i64,
            sha256: sha.clone(),
        });
        attachments.push((rel, path, actual_size));
    }
    let manifest = BackupManifest {
        format_version: BACKUP_FORMAT_VERSION,
        created_at,
        schema_version,
        app_version: core.app_version.clone(),
        counts,
        files,
    };
    let manifest_json = serde_json::to_string(&manifest)?;
    Ok(SnapshotInfo {
        snap_path,
        snap_size,
        manifest,
        manifest_json,
        settings_bytes,
        attachments,
    })
}

fn parse_header_from_file(path: &Path) -> ApiResult<(BackupHeader, [u8; 32])> {
    let mut file = File::open(path)?;
    let mut magic = [0u8; 8];
    file.read_exact(&mut magic)
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    if &magic != MAGIC {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let mut version_buf = [0u8; 4];
    file.read_exact(&mut version_buf)
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    let format_version = u32::from_le_bytes(version_buf);
    if format_version != BACKUP_FORMAT_VERSION {
        return Err(ApiError::from_code("BACKUP_UNSUPPORTED_VERSION"));
    }
    let mut len_buf = [0u8; 4];
    file.read_exact(&mut len_buf)
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    let header_len = u32::from_le_bytes(len_buf);
    if header_len == 0 || header_len > MAX_HEADER_LEN {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let mut header_json = vec![0u8; header_len as usize];
    file.read_exact(&mut header_json)
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    let header: BackupHeader = serde_json::from_slice(&header_json)
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    if header.format_version != format_version || header.chunk_size as usize != CHUNK_SIZE {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let header_hash = sha256_bytes(&header_json);
    Ok((header, header_hash))
}

fn derive_backup_key_for_header(password: &str, header: &BackupHeader) -> ApiResult<Zeroizing<[u8; 32]>> {
    let (params, salt) = header.backup_key_kdf.to_params_and_salt()?;
    derive_kdf_key(password, &salt, &params)
}

fn unwrap_backup_key(header: &BackupHeader, backup_key: &[u8; 32]) -> ApiResult<Zeroizing<[u8; 32]>> {
    let wrap_nonce = base64::engine::general_purpose::STANDARD
        .decode(header.wrap_nonce_b64.as_bytes())
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    let wrapped = base64::engine::general_purpose::STANDARD
        .decode(header.wrapped_backup_key_b64.as_bytes())
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    let aad = backup_wrap_aad(
        header.format_version,
        &header.vault_id,
        header.envelope_version,
        &header.backup_key_kdf,
    );
    let plain = aead_decrypt(backup_key, &wrap_nonce, &wrapped, &aad)
        .map_err(|_| ApiError::from_code("BACKUP_PASSWORD_INCORRECT"))?;
    if plain.len() != KEY_LEN {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let mut key = [0u8; KEY_LEN];
    key.copy_from_slice(&plain);
    Ok(Zeroizing::new(key))
}

fn read_u32<R: Read>(reader: &mut R) -> ApiResult<u32> {
    let mut buf = [0u8; 4];
    reader
        .read_exact(&mut buf)
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    Ok(u32::from_le_bytes(buf))
}

fn decrypt_payload_to_writer(
    path: &Path,
    header: &BackupHeader,
    header_hash: &[u8; 32],
    backup_key: &[u8; 32],
    out: &mut dyn Write,
) -> ApiResult<(Vec<u8>, u64)> {
    let base_nonce = base64::engine::general_purpose::STANDARD
        .decode(header.base_nonce_b64.as_bytes())
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    let mut file = File::open(path)?;
    let mut magic = [0u8; 8];
    file.read_exact(&mut magic)
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    let mut version_buf = [0u8; 4];
    file.read_exact(&mut version_buf)
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    let header_len = read_u32(&mut file)?;
    file.seek(SeekFrom::Current(header_len as i64))
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    let mut reader = BufReader::new(file);
    let mut prefix: Vec<u8> = Vec::new();
    let mut total: u64 = 0;
    let mut chunk_index: u64 = 0;
    let mut pending_len = read_u32(&mut reader)?;
    if pending_len == 0 {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    loop {
        let max_cipher = (CHUNK_SIZE + 16 + 4) as u32;
        if pending_len > max_cipher {
            return Err(ApiError::from_code("BACKUP_CORRUPTED"));
        }
        let mut ciphertext = vec![0u8; pending_len as usize];
        reader
            .read_exact(&mut ciphertext)
            .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
        let next_len = read_u32(&mut reader)?;
        let is_final = next_len == 0;
        let nonce = chunk_nonce(&base_nonce, chunk_index)?;
        let aad = chunk_aad(header_hash, chunk_index, is_final);
        let plain = aead_decrypt(backup_key, &nonce, &ciphertext, &aad)
            .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
        if plain.len() > CHUNK_SIZE {
            return Err(ApiError::from_code("BACKUP_CORRUPTED"));
        }
        out.write_all(&plain).map_err(|_| ApiError::from_code("IO_ERROR"))?;
        total += plain.len() as u64;
        if prefix.len() < 4 + MAX_MANIFEST_LEN as usize {
            let target_len = if prefix.len() + plain.len() >= 4 {
                let mut len_bytes = [0u8; 4];
                let have = prefix.len().min(4);
                len_bytes[..have].copy_from_slice(&prefix[..have]);
                if prefix.len() < 4 {
                    let need = 4 - prefix.len();
                    len_bytes[prefix.len()..4].copy_from_slice(&plain[..need.min(plain.len())]);
                }
                let manifest_len = u32::from_le_bytes(len_bytes);
                if manifest_len > MAX_MANIFEST_LEN {
                    return Err(ApiError::from_code("BACKUP_CORRUPTED"));
                }
                4usize.saturating_add(manifest_len as usize)
            } else {
                4usize
            };
            let take = target_len
                .saturating_sub(prefix.len())
                .min(plain.len());
            prefix.extend_from_slice(&plain[..take]);
        }
        chunk_index += 1;
        if is_final {
            let mut extra = [0u8; 1];
            if reader.read(&mut extra).unwrap_or(0) != 0 {
                return Err(ApiError::from_code("BACKUP_CORRUPTED"));
            }
            break;
        }
        pending_len = next_len;
    }
    Ok((prefix, total))
}

fn parse_manifest_from_prefix(prefix: &[u8], header: &BackupHeader, total_plaintext: u64) -> ApiResult<BackupManifest> {
    if prefix.len() < 4 {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let manifest_len = u32::from_le_bytes([prefix[0], prefix[1], prefix[2], prefix[3]]);
    if manifest_len == 0 || manifest_len > MAX_MANIFEST_LEN {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let end = 4usize + manifest_len as usize;
    if prefix.len() < end {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let manifest_bytes = &prefix[4..end];
    if sha256_hex(manifest_bytes) != header.manifest_sha256 {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let manifest: BackupManifest = serde_json::from_slice(manifest_bytes)
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    if manifest.format_version != BACKUP_FORMAT_VERSION {
        return Err(ApiError::from_code("BACKUP_UNSUPPORTED_VERSION"));
    }
    let mut expected_total = 4u64 + manifest_len as u64;
    for file in &manifest.files {
        validate_manifest_path(&file.path)?;
        if file.size < 0 {
            return Err(ApiError::from_code("BACKUP_CORRUPTED"));
        }
        expected_total = expected_total.saturating_add(file.size as u64);
    }
    if expected_total != total_plaintext {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    Ok(manifest)
}

fn validate_manifest_path(path: &str) -> ApiResult<()> {
    if path == "workspace.db" || path == "settings.json" {
        return Ok(());
    }
    let parts: Vec<&str> = path.split('/').collect();
    if parts.len() != 3 || parts[0] != "attachments" {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let prefix = parts[1];
    let name = parts[2];
    if prefix.len() != 2
        || name.len() != 64
        || !prefix.chars().all(|c| c.is_ascii_hexdigit())
        || !name.chars().all(|c| c.is_ascii_hexdigit())
        || !name.starts_with(prefix)
    {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    Ok(())
}

fn verify_backup_with_key(path: &Path, backup_key: &[u8; 32]) -> ApiResult<()> {
    let (header, header_hash) = parse_header_from_file(path)?;
    let bk = unwrap_backup_key(&header, backup_key)
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    let mut sink = std::io::sink();
    let (prefix, total) = decrypt_payload_to_writer(path, &header, &header_hash, &bk, &mut sink)?;
    let _manifest = parse_manifest_from_prefix(&prefix, &header, total)?;
    Ok(())
}

fn record_backup_failure(
    core: &AppCore,
    backup_id: &str,
    created_at: &str,
    kind: BackupKind,
    schema_version: i64,
    file_name: &str,
    file_path: &str,
    error_code: &str,
) {
    let _ = core.with_tx(|conn| {
        repo::insert_backup_record(
            conn,
            backup_id,
            created_at,
            kind,
            BackupRecordStatus::Failed,
            schema_version,
            file_name,
            file_path,
            0,
            "",
            None,
            Some(error_code),
        )
    });
}

fn prune_backups(core: &AppCore) {
    let retention = core
        .with_conn(|conn| Ok(repo::get_setting_i64(conn, "backup_retention_count", 30)))
        .unwrap_or(30);
    let old: Vec<(String, String)> = core
        .with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, file_path FROM backups
                 WHERE status = 'succeeded' AND kind IN ('scheduled', 'manual', 'post_password_change')
                 ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?1",
            )?;
            let rows = stmt.query_map(params![retention], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
        .unwrap_or_default();
    for (id, file_path) in old {
        if !file_path.is_empty() && file_path != "(none)" {
            let _ = std::fs::remove_file(&file_path);
        }
        let _ = core.with_tx(|conn| {
            conn.execute("DELETE FROM backups WHERE id = ?1", params![id])?;
            Ok(())
        });
    }
}

pub fn create_backup(core: &AppCore, kind: BackupKind) -> ApiResult<BackupCreateResponse> {
    let backup_key = {
        let session = core.vault.lock().map_err(|_| ApiError::internal())?;
        if session.backup_key.is_none() || !session.unlocked {
            drop(session);
            if let Ok(mut runtime) = core.backup_runtime.lock() {
                runtime.needs_unlock = true;
                runtime.running = false;
            }
            core.emit_backup_status();
            return Err(ApiError::vault_locked());
        }
        Zeroizing::new(*session.backup_key_ref()?)
    };
    let backup_id = new_id();
    let created_at = now_iso();
    {
        let mut runtime = core.backup_runtime.lock().map_err(|_| ApiError::internal())?;
        runtime.running = true;
        runtime.needs_unlock = false;
    }
    core.emit_backup_status();

    let tmp_dir = core.paths.root.join("backups").join(".tmp").join(&backup_id);
    let tmp_dir_for_result = tmp_dir.clone();
    let mut resolved_backup_dir: Option<PathBuf> = None;
    let mut run = || -> ApiResult<BackupCreateResponse> {
        let envelope = core
            .with_conn(|conn| repo::get_vault_envelope_optional(conn))?
            .ok_or_else(ApiError::vault_not_initialized)?;
        let schema_version = core.with_conn(|conn| crate::db::read_meta_int(conn))?;
        let backup_dir = resolve_backup_dir(core)?;
        resolved_backup_dir = Some(backup_dir.clone());
        let snapshot = build_snapshot(core, &tmp_dir)?;
        let bk = random_bytes(KEY_LEN);
        let mut bk_arr = [0u8; 32];
        bk_arr.copy_from_slice(&bk);
        let wrap_nonce = random_bytes(NONCE_LEN);
        let base_nonce = random_bytes(NONCE_LEN);
        let kdf_header = KdfHeader::from_params(&envelope.kdf_salt, &envelope.kdf);
        let backup_kdf_header = KdfHeader::from_params(&envelope.backup_kdf_salt, &envelope.backup_kdf);
        let wrap_aad = backup_wrap_aad(
            BACKUP_FORMAT_VERSION,
            &envelope.vault_id,
            envelope.envelope_version,
            &backup_kdf_header,
        );
        let wrapped_bk = aead_encrypt(&backup_key, &wrap_nonce, &bk_arr, &wrap_aad)
            .map_err(|_| ApiError::internal())?;
        let manifest_sha256 = sha256_hex(snapshot.manifest_json.as_bytes());
        let header = BackupHeader {
            format_version: BACKUP_FORMAT_VERSION,
            created_at: created_at.clone(),
            schema_version,
            app_version: core.app_version.clone(),
            vault_id: envelope.vault_id.clone(),
            envelope_version: envelope.envelope_version,
            kdf: kdf_header,
            backup_key_kdf: backup_kdf_header,
            wrap_nonce_b64: base64::engine::general_purpose::STANDARD.encode(&wrap_nonce),
            wrapped_backup_key_b64: base64::engine::general_purpose::STANDARD.encode(&wrapped_bk),
            base_nonce_b64: base64::engine::general_purpose::STANDARD.encode(&base_nonce),
            chunk_size: CHUNK_SIZE as u32,
            manifest_sha256,
        };
        let header_json = serde_json::to_vec(&header)?;
        let header_hash = sha256_bytes(&header_json);
        let manifest_len = (snapshot.manifest_json.len() as u32).to_le_bytes().to_vec();
        let mut manifest_prefix = Vec::with_capacity(4 + snapshot.manifest_json.len());
        manifest_prefix.extend_from_slice(&manifest_len);
        manifest_prefix.extend_from_slice(snapshot.manifest_json.as_bytes());

        let mut total_inner: u64 = manifest_prefix.len() as u64;
        total_inner = total_inner.saturating_add(snapshot.snap_size);
        total_inner = total_inner.saturating_add(snapshot.settings_bytes.len() as u64);
        for (_, _, len) in &snapshot.attachments {
            total_inner = total_inner.saturating_add(*len);
        }
        let chunk_count = if total_inner == 0 {
            1u64
        } else {
            (total_inner + CHUNK_SIZE as u64 - 1) / CHUNK_SIZE as u64
        };
        let mut inner_items: Vec<InnerItem> = vec![
            InnerItem::Bytes(manifest_prefix),
            InnerItem::File {
                path: snapshot.snap_path.clone(),
                len: snapshot.snap_size,
            },
            InnerItem::Bytes(snapshot.settings_bytes.clone()),
        ];
        for (_, path, len) in &snapshot.attachments {
            inner_items.push(InnerItem::File {
                path: path.clone(),
                len: *len,
            });
        }
        let mut source = InnerSource::new(inner_items);
        let temp_path = backup_dir.join(format!(".tmp-{}.pwbak", backup_id));
        {
            let mut out = File::create(&temp_path)?;
            out.write_all(MAGIC)?;
            out.write_all(&BACKUP_FORMAT_VERSION.to_le_bytes())?;
            out.write_all(&(header_json.len() as u32).to_le_bytes())?;
            out.write_all(&header_json)?;
            let mut buffer = vec![0u8; CHUNK_SIZE];
            for index in 0..chunk_count {
                let mut filled = 0usize;
                while filled < CHUNK_SIZE {
                    let n = source.read_some(&mut buffer[filled..])?;
                    if n == 0 {
                        break;
                    }
                    filled += n;
                }
                if index + 1 < chunk_count && filled == 0 {
                    return Err(ApiError::from_code("BACKUP_CORRUPTED"));
                }
                let is_final = index + 1 == chunk_count;
                let nonce = chunk_nonce(&base_nonce, index)?;
                let aad = chunk_aad(&header_hash, index, is_final);
                let ciphertext = aead_encrypt(&bk_arr, &nonce, &buffer[..filled], &aad)
                    .map_err(|_| ApiError::internal())?;
                out.write_all(&(ciphertext.len() as u32).to_le_bytes())?;
                out.write_all(&ciphertext)?;
            }
            out.write_all(&0u32.to_le_bytes())?;
            out.flush()?;
            out.sync_all()?;
        }
        verify_backup_with_key(&temp_path, &backup_key)?;
        let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
        let short_id = &backup_id[..8.min(backup_id.len())];
        let file_name = format!("backup-{}-{}.pwbak", stamp, short_id);
        let final_path = backup_dir.join(&file_name);
        if final_path.exists() {
            let _ = std::fs::remove_file(&final_path);
        }
        std::fs::rename(&temp_path, &final_path)?;
        let (sha256, size_bytes) = hash_file(&final_path)?;
        core.with_tx(|conn| {
            repo::insert_backup_record(
                conn,
                &backup_id,
                &created_at,
                kind,
                BackupRecordStatus::Succeeded,
                schema_version,
                &file_name,
                &final_path.to_string_lossy(),
                size_bytes as i64,
                &sha256,
                Some("ok"),
                None,
            )
        })?;
        prune_backups(core);
        let _ = &snapshot.manifest;
        let _ = snapshot.manifest.counts.notes;
        Ok(BackupCreateResponse {
            backup_id: backup_id.clone(),
            created_at: created_at.clone(),
            kind,
            file_name,
            file_path: final_path.to_string_lossy().to_string(),
            size_bytes: size_bytes as i64,
            sha256,
            verified: true,
        })
    };
    let result = run();
    drop(run);
    let _ = std::fs::remove_dir_all(&tmp_dir_for_result);
    match result {
        Ok(response) => {
            if let Ok(mut runtime) = core.backup_runtime.lock() {
                runtime.running = false;
                runtime.needs_unlock = false;
                runtime.last_state = BackupState::Succeeded;
            }
            core.emit_backup_status();
            Ok(response)
        }
        Err(err) => {
            let tmp_backup_name = format!(".tmp-{}.pwbak", backup_id);
            if let Some(dir) = &resolved_backup_dir {
                let _ = std::fs::remove_file(dir.join(&tmp_backup_name));
            }
            let _ = std::fs::remove_file(core.paths.backups_dir.join(&tmp_backup_name));
            let schema_version = core
                .with_conn(|conn| crate::db::read_meta_int(conn))
                .unwrap_or(0);
            record_backup_failure(
                core,
                &backup_id,
                &created_at,
                kind,
                schema_version,
                "(none)",
                "(none)",
                &err.code,
            );
            if let Ok(mut runtime) = core.backup_runtime.lock() {
                runtime.running = false;
                if err.code == "VAULT_LOCKED" {
                    runtime.needs_unlock = true;
                }
                runtime.last_state = BackupState::Failed;
            }
            core.emit_backup_status();
            Err(err)
        }
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> ApiResult<()> {
    std::fs::create_dir_all(dst)?;
    if !src.exists() {
        return Ok(());
    }
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let path = entry.path();
        let target = dst.join(entry.file_name());
        if path.is_dir() {
            copy_dir_recursive(&path, &target)?;
        } else {
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::copy(&path, &target)?;
        }
    }
    Ok(())
}

const RESTORE_JOURNAL_FILE: &str = ".restore-journal.json";
const APPLY_PREFIX: &str = ".restore-apply-";
const ROLLBACK_PREFIX: &str = ".restore-rollback-";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestoreJournal {
    state: String, // applying | old_moved | committed
    run_id: String,
    rollback_dir_name: String,
    apply_dir_name: String,
    staging_name: String,
    had_old_db: bool,
    had_old_wal: bool,
    had_old_shm: bool,
    had_old_attachments: bool,
}

struct ValidatedWorkspace {
    schema_version: i64,
    counts: ManifestCounts,
    vault_present: bool,
    links_count: i64,
}

fn restore_journal_path(root: &Path) -> PathBuf {
    root.join(RESTORE_JOURNAL_FILE)
}

fn write_restore_journal(root: &Path, journal: &RestoreJournal) -> ApiResult<()> {
    let tmp = root.join(format!("{}.tmp", RESTORE_JOURNAL_FILE));
    let bytes = serde_json::to_vec(journal).map_err(|_| ApiError::internal())?;
    {
        let mut file = File::create(&tmp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    std::fs::rename(&tmp, restore_journal_path(root))?;
    Ok(())
}

fn remove_restore_journal(root: &Path) {
    let _ = std::fs::remove_file(restore_journal_path(root));
    let _ = std::fs::remove_file(root.join(format!("{}.tmp", RESTORE_JOURNAL_FILE)));
}

fn read_restore_journal(root: &Path) -> ApiResult<Option<RestoreJournal>> {
    match std::fs::read(restore_journal_path(root)) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
        Ok(bytes) => serde_json::from_slice::<RestoreJournal>(&bytes)
            .map(Some)
            .map_err(|_| ApiError::from_code("BACKUP_RECOVERY_FAILED")),
    }
}

fn valid_restore_dir_name(name: &str, prefix: &str) -> bool {
    !name.is_empty()
        && name.starts_with(prefix)
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && name.len() <= 128
}

fn valid_staging_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && name.len() <= 128
}

fn db_sidecar_path(db_path: &Path, suffix: &str) -> PathBuf {
    let mut os = db_path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

fn restore_swap_entries(paths: &WorkspacePaths) -> Vec<(&'static str, PathBuf)> {
    vec![
        ("workspace.db", paths.db_path.clone()),
        (
            "workspace.db-wal",
            db_sidecar_path(&paths.db_path, "-wal"),
        ),
        (
            "workspace.db-shm",
            db_sidecar_path(&paths.db_path, "-shm"),
        ),
        ("attachments", paths.attachments_dir.clone()),
    ]
}

fn journal_entry_existed(name: &str, journal: &RestoreJournal) -> bool {
    match name {
        "workspace.db" => journal.had_old_db,
        "workspace.db-wal" => journal.had_old_wal,
        "workspace.db-shm" => journal.had_old_shm,
        "attachments" => journal.had_old_attachments,
        _ => false,
    }
}

fn remove_path_any(path: &Path) -> ApiResult<()> {
    if !path.exists() {
        return Ok(());
    }
    if path.is_dir() {
        std::fs::remove_dir_all(path)?;
    } else {
        std::fs::remove_file(path)?;
    }
    Ok(())
}

fn validate_workspace_payload(
    db_path: &Path,
    attachments_dir: &Path,
    expected: Option<&ManifestCounts>,
) -> ApiResult<ValidatedWorkspace> {
    if !db_path.is_file() {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let conn = Connection::open(db_path).map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    if integrity != "ok" {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    {
        let mut stmt = conn
            .prepare("PRAGMA foreign_key_check")
            .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
        let mut rows = stmt
            .query([])
            .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
        if rows
            .next()
            .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?
            .is_some()
        {
            return Err(ApiError::from_code("BACKUP_CORRUPTED"));
        }
    }
    let schema_version = crate::db::read_meta_int(&conn)?;
    if schema_version > CURRENT_SCHEMA_VERSION {
        return Err(ApiError::from_code("BACKUP_UNSUPPORTED_VERSION"));
    }
    let counts = ManifestCounts {
        notes: repo::count_items_by_type(&conn, ItemType::Note, true),
        software: repo::count_items_by_type(&conn, ItemType::Software, true),
        credentials: repo::count_items_by_type(&conn, ItemType::Credential, true),
        attachments: repo::count_table_rows(&conn, "attachments"),
        versions: repo::count_table_rows(&conn, "note_versions"),
        tags: repo::count_table_rows(&conn, "tags"),
        folders: repo::count_table_rows(&conn, "folders"),
    };
    if let Some(expected) = expected {
        if counts.notes != expected.notes
            || counts.software != expected.software
            || counts.credentials != expected.credentials
            || counts.attachments != expected.attachments
            || counts.versions != expected.versions
            || counts.tags != expected.tags
            || counts.folders != expected.folders
        {
            return Err(ApiError::from_code("BACKUP_CORRUPTED"));
        }
    }
    for (item_type, table) in [
        ("note", "notes"),
        ("software", "software"),
        ("credential", "credentials"),
    ] {
        let orphan: i64 = conn
            .query_row(
                &format!(
                    "SELECT COUNT(*) FROM items i LEFT JOIN {} t ON t.item_id = i.id
                     WHERE i.item_type = ?1 AND t.item_id IS NULL",
                    table
                ),
                params![item_type],
                |row| row.get(0),
            )
            .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
        if orphan != 0 {
            return Err(ApiError::from_code("BACKUP_CORRUPTED"));
        }
    }
    let bad_secret_fields: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM credential_secret_fields
             WHERE length(nonce) <> 24 OR length(ciphertext) < 16 OR key_version < 1",
            [],
            |row| row.get(0),
        )
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    if bad_secret_fields != 0 {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let envelope_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM vault_key_envelopes", [], |row| row.get(0))
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    if envelope_count > 1 || (counts.credentials > 0 && envelope_count == 0) {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    let links_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM links", [], |row| row.get(0))
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    let dangling_links: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM links l
             JOIN items f ON f.id = l.from_item_id
             JOIN items t ON t.id = l.to_item_id
             WHERE f.deleted_at IS NOT NULL OR t.deleted_at IS NOT NULL",
            [],
            |row| row.get(0),
        )
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    if dangling_links != 0 {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    // FTS index integrity relative to its external content tables.
    conn.execute("INSERT INTO search_fts(search_fts) VALUES('integrity-check')", [])
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;

    let attachment_rows: Vec<(String, i64)> = {
        let mut stmt = conn
            .prepare("SELECT sha256, size_bytes FROM attachments")
            .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))
            .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?);
        }
        out
    };
    let mut actual_by_sha: HashMap<String, (String, i64)> = HashMap::new();
    for (sha, _) in &attachment_rows {
        if sha.len() < 2 || !actual_by_sha.contains_key(sha) {
            if sha.len() < 2 {
                return Err(ApiError::from_code("BACKUP_CORRUPTED"));
            }
            let blob = attachments_dir.join(&sha[..2]).join(sha);
            if !blob.is_file() {
                return Err(ApiError::from_code("BACKUP_CORRUPTED"));
            }
            let (actual_sha, actual_size) = hash_file(&blob)?;
            let actual_size = actual_size as i64;
            if actual_sha != *sha {
                return Err(ApiError::from_code("BACKUP_CORRUPTED"));
            }
            actual_by_sha.insert(sha.clone(), (actual_sha, actual_size));
        }
    }
    for (sha, size) in &attachment_rows {
        match actual_by_sha.get(sha) {
            Some((_, actual_size)) if actual_size == size => {}
            _ => return Err(ApiError::from_code("BACKUP_CORRUPTED")),
        }
    }
    let credential_attachments: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM attachments a JOIN items i ON i.id = a.item_id
             WHERE i.item_type = 'credential'",
            [],
            |row| row.get(0),
        )
        .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
    if credential_attachments != 0 {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    Ok(ValidatedWorkspace {
        schema_version,
        counts,
        vault_present: envelope_count > 0,
        links_count,
    })
}

pub fn cleanup_stale_restore_paths(paths: &WorkspacePaths) {
    if let Ok(entries) = std::fs::read_dir(&paths.root) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with(APPLY_PREFIX) || name.starts_with(ROLLBACK_PREFIX) {
                let path = entry.path();
                if path.is_dir() {
                    let _ = std::fs::remove_dir_all(path);
                } else {
                    let _ = std::fs::remove_file(path);
                }
            }
        }
    }
    if let Ok(entries) = std::fs::read_dir(&paths.restore_staging_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                let _ = std::fs::remove_dir_all(path);
            } else {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    let _ = std::fs::remove_file(paths.root.join(format!("{}.tmp", RESTORE_JOURNAL_FILE)));
}

pub fn recover_interrupted_restore_paths(paths: &WorkspacePaths) -> ApiResult<()> {
    let Some(journal) = read_restore_journal(&paths.root)? else {
        cleanup_stale_restore_paths(paths);
        return Ok(());
    };
    if !valid_restore_dir_name(&journal.rollback_dir_name, ROLLBACK_PREFIX)
        || !valid_restore_dir_name(&journal.apply_dir_name, APPLY_PREFIX)
        || !valid_staging_name(&journal.staging_name)
        || !matches!(journal.state.as_str(), "applying" | "old_moved" | "committed")
    {
        return Err(ApiError::from_code("BACKUP_RECOVERY_FAILED"));
    }
    let rollback_dir = paths.root.join(&journal.rollback_dir_name);
    let apply_dir = paths.root.join(&journal.apply_dir_name);
    let staging_dir = paths.restore_staging_dir.join(&journal.staging_name);
    if journal.state == "committed" {
        let _ = remove_path_any(&rollback_dir);
        let _ = remove_path_any(&apply_dir);
        let _ = remove_path_any(&staging_dir);
        remove_restore_journal(&paths.root);
        cleanup_stale_restore_paths(paths);
        return Ok(());
    }
    // Crash happened during replacement. Keep the journal on failure so a
    // later start can retry.
    if rollback_dir.is_dir() {
        if journal.state == "old_moved" {
            for (name, target) in restore_swap_entries(paths) {
                let source = rollback_dir.join(name);
                if source.exists() {
                    remove_path_any(&target)
                        .map_err(|_| ApiError::from_code("BACKUP_RECOVERY_FAILED"))?;
                    std::fs::rename(&source, &target)
                        .map_err(|_| ApiError::from_code("BACKUP_RECOVERY_FAILED"))?;
                } else if !journal_entry_existed(name, &journal) {
                    remove_path_any(&target)
                        .map_err(|_| ApiError::from_code("BACKUP_RECOVERY_FAILED"))?;
                }
            }
        } else {
            // "applying": old entries may be partially moved. Only restore
            // entries actually present in rollback; leave any untouched
            // target entries alone (they are still the original workspace).
            for (name, target) in restore_swap_entries(paths) {
                let source = rollback_dir.join(name);
                if source.exists() {
                    remove_path_any(&target)
                        .map_err(|_| ApiError::from_code("BACKUP_RECOVERY_FAILED"))?;
                    std::fs::rename(&source, &target)
                        .map_err(|_| ApiError::from_code("BACKUP_RECOVERY_FAILED"))?;
                }
            }
        }
    }
    let _ = remove_path_any(&apply_dir);
    let _ = remove_path_any(&rollback_dir);
    let _ = remove_path_any(&staging_dir);
    remove_restore_journal(&paths.root);
    cleanup_stale_restore_paths(paths);
    Ok(())
}

fn is_fresh_empty_workspace(conn: &Connection) -> ApiResult<bool> {
    for table in [
        "items",
        "notes",
        "software",
        "credentials",
        "credential_secret_fields",
        "vault_key_envelopes",
        "attachments",
        "links",
        "note_versions",
        "tags",
        "folders",
        "agent_connections",
        "mcp_idempotency",
        "audit_log",
        "ai_request_log",
        "backups",
        "capture_drafts",
    ] {
        let count: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM {}", table),
            [],
            |row| row.get(0),
        )?;
        if count != 0 {
            return Ok(false);
        }
    }
    Ok(true)
}

fn rollback_swap(paths: &WorkspacePaths, journal: &RestoreJournal, rollback_dir: &Path) -> bool {
    let mut ok = true;
    for (name, target) in restore_swap_entries(paths) {
        let source = rollback_dir.join(name);
        if source.exists() {
            if remove_path_any(&target).is_err() {
                ok = false;
            }
            if std::fs::rename(&source, &target).is_err() {
                ok = false;
            }
        } else if journal.state == "old_moved" && !journal_entry_existed(name, journal) {
            if remove_path_any(&target).is_err() {
                ok = false;
            }
        }
    }
    ok
}

pub fn backup_restore_preview(
    core: &AppCore,
    req: BackupRestorePreviewRequest,
) -> ApiResult<RestorePreviewResponse> {
    let backup_path = PathBuf::from(&req.backup_path);
    if !backup_path.is_absolute() || !backup_path.is_file() {
        return Err(ApiError::from_code("INVALID_PATH"));
    }
    let password = Zeroizing::new(req.master_password);
    let (header, header_hash) = parse_header_from_file(&backup_path)?;
    let derived = derive_backup_key_for_header(password.as_str(), &header)?;
    let bk = unwrap_backup_key(&header, &derived)?;

    let preview_id = new_id();
    let staging_dir = core.paths.restore_staging_dir.join(&preview_id);
    std::fs::create_dir_all(&staging_dir)?;
    let cleanup = |dir: &Path| {
        let _ = std::fs::remove_dir_all(dir);
    };
    let outcome = (|| -> ApiResult<RestorePreviewResponse> {
        let payload_path = staging_dir.join("payload.bin");
        let (prefix, total_plaintext) = {
            let mut payload_file = File::create(&payload_path)?;
            let result = decrypt_payload_to_writer(
                &backup_path,
                &header,
                &header_hash,
                &bk,
                &mut payload_file,
            );
            payload_file.flush()?;
            let result = result.map_err(|e| {
                if e.code == "IO_ERROR" {
                    e
                } else {
                    ApiError::from_code("BACKUP_CORRUPTED")
                }
            })?;
            result
        };
        let manifest = parse_manifest_from_prefix(&prefix, &header, total_plaintext)?;
        let manifest_len = u32::from_le_bytes([prefix[0], prefix[1], prefix[2], prefix[3]]);
        let mut payload_reader = File::open(&payload_path)?;
        payload_reader.seek(SeekFrom::Start(4 + manifest_len as u64))?;
        let mut total_bytes: i64 = 0;
        let mut buf = [0u8; 64 * 1024];
        for entry in &manifest.files {
            validate_manifest_path(&entry.path)?;
            let target = staging_dir.join(&entry.path);
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let mut out = File::create(&target)?;
            let mut remaining = entry.size;
            let mut hasher = sha2::Sha256::new();
            use sha2::Digest;
            while remaining > 0 {
                let want = (remaining as usize).min(buf.len());
                let n = payload_reader
                    .read(&mut buf[..want])
                    .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
                if n == 0 {
                    return Err(ApiError::from_code("BACKUP_CORRUPTED"));
                }
                hasher.update(&buf[..n]);
                out.write_all(&buf[..n])?;
                remaining -= n as i64;
                total_bytes += n as i64;
            }
            out.flush()?;
            let digest = hex::encode(hasher.finalize());
            if digest != entry.sha256 {
                return Err(ApiError::from_code("BACKUP_CORRUPTED"));
            }
        }
        let mut extra = [0u8; 1];
        if payload_reader.read(&mut extra).unwrap_or(0) != 0 {
            return Err(ApiError::from_code("BACKUP_CORRUPTED"));
        }
        drop(payload_reader);
        let _ = std::fs::remove_file(&payload_path);

        let db_path = staging_dir.join("workspace.db");
        if !db_path.exists() {
            return Err(ApiError::from_code("BACKUP_CORRUPTED"));
        }
        let validated = validate_workspace_payload(
            &db_path,
            &staging_dir.join("attachments"),
            Some(&manifest.counts),
        )?;
        let schema_version = validated.schema_version;
        if schema_version > CURRENT_SCHEMA_VERSION {
            return Err(ApiError::from_code("BACKUP_UNSUPPORTED_VERSION"));
        }
        let counts = validated.counts;
        let vault_present = validated.vault_present;
        let mut warnings = Vec::new();
        if schema_version < CURRENT_SCHEMA_VERSION {
            warnings.push("备份来自较旧的数据库结构，恢复落地时会自动执行迁移".to_string());
        }
        let response = RestorePreviewResponse {
            preview_id: preview_id.clone(),
            created_at: header.created_at.clone(),
            schema_version,
            app_version: Some(header.app_version.clone()),
            counts: RestoreCountsDto {
                notes: counts.notes,
                software: counts.software,
                credentials: counts.credentials,
                attachments: counts.attachments,
                versions: counts.versions,
                tags: counts.tags,
                folders: counts.folders,
            },
            attachments_verified: true,
            vault_present,
            total_bytes,
            warnings,
        };
        let entry = RestorePreviewEntry {
            id: preview_id.clone(),
            staging_dir: staging_dir.clone(),
            created_at: std::time::Instant::now(),
            summary: response.clone(),
        };
        core.restore_previews
            .lock()
            .map_err(|_| ApiError::internal())?
            .insert(preview_id.clone(), entry);
        Ok(response)
    })();
    if outcome.is_err() {
        cleanup(&staging_dir);
    }
    outcome
}

pub fn backup_restore_cancel(
    core: &AppCore,
    req: BackupRestoreCancelRequest,
) -> ApiResult<RestoreCancelResponse> {
    let entry = core
        .restore_previews
        .lock()
        .map_err(|_| ApiError::internal())?
        .remove(&req.preview_id)
        .ok_or_else(|| ApiError::from_code("BACKUP_PREVIEW_NOT_FOUND"))?;
    let _ = std::fs::remove_dir_all(&entry.staging_dir);
    Ok(RestoreCancelResponse {
        preview_id: req.preview_id,
        cancelled: true,
    })
}

fn finalize_staged_restore(
    core: &AppCore,
    staging_dir: &Path,
    preview_id: &str,
    expected: &ManifestCounts,
) -> ApiResult<()> {
    let root = core.paths.root.clone();
    if restore_journal_path(&root).exists() {
        return Err(ApiError::from_code("BACKUP_RECOVERY_FAILED"));
    }
    let fresh = core.with_conn(|conn| is_fresh_empty_workspace(conn))?;
    if !fresh {
        return Err(ApiError::from_code("BACKUP_TARGET_NOT_EMPTY"));
    }
    let staged_db = staging_dir.join("workspace.db");
    if !staged_db.is_file() {
        return Err(ApiError::from_code("BACKUP_CORRUPTED"));
    }
    // 1. Re-validate the isolated staging area before touching the target.
    let staged = validate_workspace_payload(
        &staged_db,
        &staging_dir.join("attachments"),
        Some(expected),
    )?;

    // 2. Prepare a complete same-volume apply directory (DB + attachments) and
    //    migrate/validate the copy while the current workspace is still intact.
    let run_id = new_id();
    let apply_name = format!("{}{}", APPLY_PREFIX, run_id);
    let rollback_name = format!("{}{}", ROLLBACK_PREFIX, run_id);
    let apply_dir = root.join(&apply_name);
    let rollback_dir = root.join(&rollback_name);
    let prep: ApiResult<()> = (|| {
        std::fs::create_dir_all(&apply_dir)?;
        let apply_db = apply_dir.join("workspace.db");
        std::fs::copy(&staged_db, &apply_db)?;
        {
            let file = File::open(&apply_db)?;
            let _ = file.sync_all();
        }
        copy_dir_recursive(
            &staging_dir.join("attachments"),
            &apply_dir.join("attachments"),
        )?;
        std::fs::create_dir_all(apply_dir.join("attachments"))?;
        if staged.schema_version < CURRENT_SCHEMA_VERSION {
            let apply_paths = WorkspacePaths {
                root: apply_dir.clone(),
                db_path: apply_dir.join("workspace.db"),
                attachments_dir: apply_dir.join("attachments"),
                attachments_tmp_dir: apply_dir.join("attachments").join(".tmp"),
                backups_dir: apply_dir.join("backups"),
                pre_migration_dir: apply_dir.join("backups").join("pre-migration"),
                restore_staging_dir: apply_dir.join("restore-staging"),
                secrets_dir: apply_dir.join("secrets"),
            };
            let (mig_conn, _) = crate::db::open_and_migrate(&apply_paths)?;
            drop(mig_conn);
        }
        let applied = validate_workspace_payload(
            &apply_db,
            &apply_dir.join("attachments"),
            None,
        )?;
        if applied.schema_version != CURRENT_SCHEMA_VERSION {
            return Err(ApiError::from_code("MIGRATION_FAILED"));
        }
        if applied.counts.notes != staged.counts.notes
            || applied.counts.software != staged.counts.software
            || applied.counts.credentials != staged.counts.credentials
            || applied.counts.attachments != staged.counts.attachments
            || applied.counts.versions != staged.counts.versions
            || applied.counts.tags != staged.counts.tags
            || applied.counts.folders != staged.counts.folders
            || applied.links_count != staged.links_count
        {
            return Err(ApiError::from_code("BACKUP_CORRUPTED"));
        }
        Ok(())
    })();
    if let Err(err) = prep {
        let _ = remove_path_any(&apply_dir);
        return Err(err);
    }

    // 3. Journal + swap with rollback. Keep DB mutex held so no command can
    //    observe or write a partially swapped workspace.
    let journal = RestoreJournal {
        state: "applying".to_string(),
        run_id: run_id.clone(),
        rollback_dir_name: rollback_name.clone(),
        apply_dir_name: apply_name.clone(),
        staging_name: preview_id.to_string(),
        had_old_db: core.paths.db_path.exists(),
        had_old_wal: db_sidecar_path(&core.paths.db_path, "-wal").exists(),
        had_old_shm: db_sidecar_path(&core.paths.db_path, "-shm").exists(),
        had_old_attachments: core.paths.attachments_dir.exists(),
    };
    if let Err(err) = write_restore_journal(&root, &journal) {
        let _ = remove_path_any(&apply_dir);
        return Err(err);
    }
    let mut guard = match core.db.lock() {
        Ok(g) => g,
        Err(_) => {
            let _ = remove_path_any(&apply_dir);
            remove_restore_journal(&root);
            return Err(ApiError::internal());
        }
    };
    let placeholder = match Connection::open_in_memory() {
        Ok(c) => c,
        Err(_) => {
            let _ = remove_path_any(&apply_dir);
            remove_restore_journal(&root);
            return Err(ApiError::internal());
        }
    };
    let old_conn = std::mem::replace(&mut *guard, placeholder);
    drop(old_conn);
    let mut rollback_journal = journal.clone();

    let swap_result: ApiResult<(Connection, crate::db::MigrationInfo)> = (|| {
        std::fs::create_dir_all(&rollback_dir)?;
        let mut moved_db = false;
        let mut moved_wal = false;
        let mut moved_shm = false;
        let mut moved_attachments = false;
        for (name, target) in restore_swap_entries(&core.paths) {
            let existed = target.exists();
            if existed {
                std::fs::rename(&target, rollback_dir.join(name))?;
            }
            match name {
                "workspace.db" => moved_db = existed,
                "workspace.db-wal" => moved_wal = existed,
                "workspace.db-shm" => moved_shm = existed,
                "attachments" => moved_attachments = existed,
                _ => {}
            }
        }
        // Old files are now fully in rollback. Only after this journal update
        // may new files be installed, so recovery knows it can safely remove
        // target entries that did not exist in the original workspace.
        let mut old_moved = journal.clone();
        old_moved.state = "old_moved".to_string();
        old_moved.had_old_db = moved_db;
        old_moved.had_old_wal = moved_wal;
        old_moved.had_old_shm = moved_shm;
        old_moved.had_old_attachments = moved_attachments;
        write_restore_journal(&root, &old_moved)?;
        rollback_journal = old_moved;
        std::fs::rename(apply_dir.join("workspace.db"), &core.paths.db_path)?;
        let new_attachments = apply_dir.join("attachments");
        if new_attachments.exists() {
            std::fs::rename(&new_attachments, &core.paths.attachments_dir)?;
        } else {
            std::fs::create_dir_all(&core.paths.attachments_dir)?;
        }
        std::fs::create_dir_all(&core.paths.attachments_tmp_dir)?;
        let (new_conn, migration) = crate::db::open_and_migrate(&core.paths)?;
        let integrity: String = new_conn
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
        if integrity != "ok" {
            return Err(ApiError::from_code("BACKUP_CORRUPTED"));
        }
        {
            let mut stmt = new_conn
                .prepare("PRAGMA foreign_key_check")
                .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
            let mut rows = stmt
                .query([])
                .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?;
            if rows
                .next()
                .map_err(|_| ApiError::from_code("BACKUP_CORRUPTED"))?
                .is_some()
            {
                return Err(ApiError::from_code("BACKUP_CORRUPTED"));
            }
        }
        let mut committed = journal.clone();
        committed.state = "committed".to_string();
        write_restore_journal(&root, &committed)?;
        Ok((new_conn, migration))
    })();

    match swap_result {
        Ok((new_conn, migration)) => {
            *guard = new_conn;
            if let Ok(mut m) = core.migration.lock() {
                *m = migration;
            }
            drop(guard);
            let _ = remove_path_any(&rollback_dir);
            let _ = remove_path_any(&apply_dir);
            remove_restore_journal(&root);
        }
        Err(err) => {
            let rollback_ok = rollback_swap(&core.paths, &rollback_journal, &rollback_dir);
            match crate::db::open_and_migrate(&core.paths) {
                Ok((old_conn, old_migration)) => {
                    *guard = old_conn;
                    if let Ok(mut m) = core.migration.lock() {
                        *m = old_migration;
                    }
                }
                Err(_) => {
                    // Keep the journal so the next startup recovery can retry.
                }
            }
            drop(guard);
            if rollback_ok {
                let _ = remove_path_any(&rollback_dir);
                let _ = remove_path_any(&apply_dir);
                remove_restore_journal(&root);
            }
            return Err(err);
        }
    }

    crate::service::system::reset_session_after_restore(core)?;
    if let Ok(mut previews) = core.previews.lock() {
        previews.clear();
    }
    if let Ok(mut suggestions) = core.suggestions.lock() {
        suggestions.clear();
    }
    if let Ok(mut plans) = core.export_plans.lock() {
        plans.clear();
    }
    if let Ok(mut runtime) = core.backup_runtime.lock() {
        runtime.needs_unlock = false;
        runtime.running = false;
    }
    Ok(())
}

pub fn backup_restore_finalize(
    core: &AppCore,
    req: BackupRestoreFinalizeRequest,
) -> ApiResult<RestoreFinalizeResponse> {
    let entry = core
        .restore_previews
        .lock()
        .map_err(|_| ApiError::internal())?
        .remove(&req.preview_id)
        .ok_or_else(|| ApiError::from_code("BACKUP_PREVIEW_NOT_FOUND"))?;
    let staging_dir = entry.staging_dir.clone();
    let expected = ManifestCounts {
        notes: entry.summary.counts.notes,
        software: entry.summary.counts.software,
        credentials: entry.summary.counts.credentials,
        attachments: entry.summary.counts.attachments,
        versions: entry.summary.counts.versions,
        tags: entry.summary.counts.tags,
        folders: entry.summary.counts.folders,
    };
    let result = finalize_staged_restore(core, &staging_dir, &req.preview_id, &expected);
    let _ = std::fs::remove_dir_all(&staging_dir);
    result?;
    let status = core.vault_status_snapshot()?;
    core.emit_vault_status();
    Ok(RestoreFinalizeResponse {
        restored: true,
        workspace_path: core.paths.root.to_string_lossy().to_string(),
        vault_state: status.vault_state,
    })
}

pub fn run_scheduled_backup_if_due(core: &AppCore) -> ApiResult<()> {
    let enabled = core.with_conn(|conn| Ok(repo::get_setting_bool(conn, "backup_schedule_enabled", true)))?;
    if !enabled {
        return Ok(());
    }
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let latest = core.with_conn(|conn| repo::latest_backup_row(conn, "succeeded"))?;
    if let Some((at, _, _, _)) = latest {
        if at.starts_with(&today) {
            return Ok(());
        }
    }
    let _ = create_backup(core, BackupKind::Scheduled);
    Ok(())
}

#[cfg(test)]
mod backup_dir_validation_tests {
    use super::*;

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "pw-backup-dir-unit-{tag}-{}",
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self { path }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn setting_validation_probe_failure_preserves_user_files_and_maps_to_unavailable() {
        let tmp = TempDir::new("probe");
        let dir = tmp.path.join("selected");
        std::fs::create_dir_all(&dir).unwrap();
        let user_file = dir.join(".write-probe-user-file");
        std::fs::write(&user_file, b"user-content").unwrap();
        let dir_str = dir.to_string_lossy().to_string();

        // A probe name that already exists must never overwrite or delete the
        // user's file; exhausting unique attempts is reported as unavailable.
        let collision = validate_backup_dir_setting_with_probe(&dir_str, || {
            ".write-probe-user-file".to_string()
        })
        .unwrap_err();
        assert_eq!(collision.code, "BACKUP_DIR_UNAVAILABLE");
        assert_eq!(std::fs::read(&user_file).unwrap(), b"user-content");

        // A deterministic probe-open failure (oversized filename) is mapped to
        // BACKUP_DIR_UNAVAILABLE as well and leaves the existing file intact.
        let too_long = "p".repeat(300);
        let failed = validate_backup_dir_setting_with_probe(&dir_str, || too_long.clone())
            .unwrap_err();
        assert_eq!(failed.code, "BACKUP_DIR_UNAVAILABLE");
        assert_eq!(std::fs::read(&user_file).unwrap(), b"user-content");

        // A successful probe is cleaned up and keeps the existing user file.
        let ok = validate_backup_dir_setting_with_probe(&dir_str, || {
            ".write-probe-success".to_string()
        })
        .unwrap();
        assert_eq!(PathBuf::from(ok), dir);
        let mut names: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        assert_eq!(names, vec![".write-probe-user-file".to_string()]);
        assert_eq!(std::fs::read(&user_file).unwrap(), b"user-content");
    }

    #[test]
    fn setting_validation_rejects_missing_file_and_forbidden_paths_without_side_effects() {
        let tmp = TempDir::new("invalid");
        let missing = tmp.path.join("does-not-exist");
        let missing_err =
            validate_backup_dir_setting(&missing.to_string_lossy()).unwrap_err();
        assert_eq!(missing_err.code, "INVALID_PATH");
        assert!(!missing.exists());

        let regular_file = tmp.path.join("regular.txt");
        std::fs::write(&regular_file, b"not-a-dir").unwrap();
        let file_err =
            validate_backup_dir_setting(&regular_file.to_string_lossy()).unwrap_err();
        assert_eq!(file_err.code, "INVALID_PATH");
        assert_eq!(std::fs::read(&regular_file).unwrap(), b"not-a-dir");

        let relative_err = validate_backup_dir_setting("relative-backup-dir").unwrap_err();
        assert_eq!(relative_err.code, "INVALID_PATH");

        let forbidden_err = validate_backup_dir_setting(r"C:\Windows\System32").unwrap_err();
        assert_eq!(forbidden_err.code, "INVALID_PATH");

        let blank_err = validate_backup_dir_setting("   ").unwrap_err();
        assert_eq!(blank_err.code, "INVALID_PATH");
    }
}
