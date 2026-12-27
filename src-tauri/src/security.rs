use crate::error::{ApiError, ApiResult};
use crate::platform;
use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    Key, XChaCha20Poly1305, XNonce,
};
use rand::rngs::OsRng;
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::path::Path;
use zeroize::Zeroizing;

pub const SALT_LEN: usize = 16;
pub const NONCE_LEN: usize = 24;
pub const KEY_LEN: usize = 32;
pub const DEFAULT_KDF_MEMORY_KIB: u32 = 65_536;
pub const DEFAULT_KDF_ITERATIONS: u32 = 3;
pub const DEFAULT_KDF_PARALLELISM: u32 = 4;

#[derive(Debug, Clone, Copy)]
pub struct KdfParams {
    pub memory_kib: u32,
    pub iterations: u32,
    pub parallelism: u32,
    pub output_len: u32,
}

impl Default for KdfParams {
    fn default() -> Self {
        Self {
            memory_kib: DEFAULT_KDF_MEMORY_KIB,
            iterations: DEFAULT_KDF_ITERATIONS,
            parallelism: DEFAULT_KDF_PARALLELISM,
            output_len: KEY_LEN as u32,
        }
    }
}

impl KdfParams {
    pub fn validate(&self) -> ApiResult<()> {
        if self.output_len != KEY_LEN as u32 {
            return Err(ApiError::from_code("VAULT_INTEGRITY_ERROR"));
        }
        if !(16_384..=262_144).contains(&self.memory_kib)
            || !(2..=10).contains(&self.iterations)
            || !(1..=8).contains(&self.parallelism)
        {
            return Err(ApiError::from_code("VAULT_INTEGRITY_ERROR"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct VaultEnvelopeRow {
    pub vault_id: String,
    pub envelope_version: i64,
    pub kdf_salt: Vec<u8>,
    pub kdf: KdfParams,
    pub wrapped_dek: Vec<u8>,
    pub wrap_nonce: Vec<u8>,
    pub backup_kdf_salt: Vec<u8>,
    pub backup_kdf: KdfParams,
    pub created_at: String,
    pub updated_at: String,
    pub rotated_at: Option<String>,
}

pub fn random_bytes(len: usize) -> Vec<u8> {
    let mut out = vec![0u8; len];
    let mut rng = OsRng;
    rng.fill_bytes(&mut out);
    out
}

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    let result = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&result);
    out
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(sha256_bytes(data))
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn derive_kdf_key(
    password: &str,
    salt: &[u8],
    params: &KdfParams,
) -> ApiResult<Zeroizing<[u8; 32]>> {
    params.validate()?;
    if salt.len() < 8 || salt.len() > 64 {
        return Err(ApiError::from_code("VAULT_INTEGRITY_ERROR"));
    }
    let argon_params = Params::new(
        params.memory_kib,
        params.iterations,
        params.parallelism,
        Some(params.output_len as usize),
    )
    .map_err(|_| ApiError::from_code("VAULT_INTEGRITY_ERROR"))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, argon_params);
    let mut out = Zeroizing::new([0u8; 32]);
    argon2
        .hash_password_into(password.as_bytes(), salt, &mut out[..])
        .map_err(|_| ApiError::from_code("VAULT_INTEGRITY_ERROR"))?;
    Ok(out)
}

pub fn aead_encrypt(
    key: &[u8; 32],
    nonce: &[u8],
    plaintext: &[u8],
    aad: &[u8],
) -> Result<Vec<u8>, ()> {
    if nonce.len() != NONCE_LEN {
        return Err(());
    }
    let cipher = XChaCha20Poly1305::new(Key::from_slice(key));
    let nonce = XNonce::from_slice(nonce);
    cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| ())
}

pub fn aead_decrypt(
    key: &[u8; 32],
    nonce: &[u8],
    ciphertext: &[u8],
    aad: &[u8],
) -> Result<Vec<u8>, ()> {
    if nonce.len() != NONCE_LEN {
        return Err(());
    }
    let cipher = XChaCha20Poly1305::new(Key::from_slice(key));
    let nonce = XNonce::from_slice(nonce);
    cipher
        .decrypt(
            nonce,
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .map_err(|_| ())
}

pub fn wrap_aad(
    vault_id: &str,
    envelope_version: i64,
    kdf: &KdfParams,
    kdf_salt: &[u8],
    backup_kdf: &KdfParams,
    backup_kdf_salt: &[u8],
) -> Vec<u8> {
    format!(
        "pw:v1|vault:{}|env:{}|kdf:argon2id:{}:{}:{}:{}|bkdf:{}:{}:{}:{}",
        vault_id,
        envelope_version,
        kdf.memory_kib,
        kdf.iterations,
        kdf.parallelism,
        hex::encode(kdf_salt),
        backup_kdf.memory_kib,
        backup_kdf.iterations,
        backup_kdf.parallelism,
        hex::encode(backup_kdf_salt)
    )
    .into_bytes()
}

pub fn field_aad(
    vault_id: &str,
    item_id: &str,
    field_key: &str,
    key_version: i64,
) -> Vec<u8> {
    format!(
        "pw:v1|vault:{}|item:{}|field:{}|kv:{}",
        vault_id, item_id, field_key, key_version
    )
    .into_bytes()
}

pub fn wrap_new_dek(
    vault_id: &str,
    envelope_version: i64,
    kdf: &KdfParams,
    kdf_salt: &[u8],
    backup_kdf: &KdfParams,
    backup_kdf_salt: &[u8],
    dek: &[u8; 32],
    kek: &[u8; 32],
) -> ApiResult<(Vec<u8>, Vec<u8>)> {
    let nonce = random_bytes(NONCE_LEN);
    let aad = wrap_aad(
        vault_id,
        envelope_version,
        kdf,
        kdf_salt,
        backup_kdf,
        backup_kdf_salt,
    );
    let wrapped = aead_encrypt(kek, &nonce, dek, &aad)
        .map_err(|_| ApiError::from_code("VAULT_INTEGRITY_ERROR"))?;
    Ok((wrapped, nonce))
}

pub fn unwrap_dek(
    envelope: &VaultEnvelopeRow,
    kek: &[u8; 32],
) -> ApiResult<Zeroizing<[u8; 32]>> {
    let aad = wrap_aad(
        &envelope.vault_id,
        envelope.envelope_version,
        &envelope.kdf,
        &envelope.kdf_salt,
        &envelope.backup_kdf,
        &envelope.backup_kdf_salt,
    );
    let plain = aead_decrypt(kek, &envelope.wrap_nonce, &envelope.wrapped_dek, &aad)
        .map_err(|_| ApiError::from_code("VAULT_INTEGRITY_ERROR"))?;
    if plain.len() != KEY_LEN {
        return Err(ApiError::from_code("VAULT_INTEGRITY_ERROR"));
    }
    let mut dek = [0u8; 32];
    dek.copy_from_slice(&plain);
    Ok(Zeroizing::new(dek))
}

pub fn generate_password(
    length: usize,
    uppercase: bool,
    lowercase: bool,
    digits: bool,
    symbols: bool,
    exclude_ambiguous: bool,
) -> ApiResult<String> {
    if !(8..=128).contains(&length) {
        return Err(ApiError::validation("密码长度必须在 8 到 128 之间"));
    }
    if !(uppercase || lowercase || digits || symbols) {
        return Err(ApiError::validation("至少选择一个字符集"));
    }
    let filter = |chars: &str| -> Vec<char> {
        chars
            .chars()
            .filter(|c| {
                if exclude_ambiguous {
                    !matches!(c, '0' | 'O' | '1' | 'l' | 'I')
                } else {
                    true
                }
            })
            .collect()
    };
    let mut groups: Vec<Vec<char>> = Vec::new();
    if uppercase {
        groups.push(filter("ABCDEFGHIJKLMNOPQRSTUVWXYZ"));
    }
    if lowercase {
        groups.push(filter("abcdefghijklmnopqrstuvwxyz"));
    }
    if digits {
        groups.push(filter("0123456789"));
    }
    if symbols {
        groups.push(filter("!@#$%^&*()-_=+[]{};:,.?/"));
    }
    if groups.iter().any(|g| g.is_empty()) {
        return Err(ApiError::validation("字符集在排除易混淆字符后为空"));
    }
    let all: Vec<char> = groups.iter().flatten().copied().collect();
    let mut out: Vec<char> = Vec::with_capacity(length);
    for group in &groups {
        let idx = random_below(group.len());
        out.push(group[idx]);
    }
    while out.len() < length {
        let idx = random_below(all.len());
        out.push(all[idx]);
    }
    // Fisher-Yates shuffle with OsRng
    for i in (1..out.len()).rev() {
        let j = random_below(i + 1);
        out.swap(i, j);
    }
    Ok(out.into_iter().collect())
}

pub fn random_u32() -> u32 {
    let mut bytes = [0u8; 4];
    let mut rng = OsRng;
    rng.fill_bytes(&mut bytes);
    u32::from_le_bytes(bytes)
}

pub fn random_below(upper: usize) -> usize {
    if upper <= 1 {
        return 0;
    }
    let upper_u32 = upper as u32;
    let zone = (u32::MAX / upper_u32) * upper_u32;
    loop {
        let value = random_u32();
        if value < zone {
            return (value % upper_u32) as usize;
        }
    }
}

pub fn secret_store_path(secrets_dir: &Path) -> std::path::PathBuf {
    secrets_dir.join("ai_provider.bin")
}

fn provider_secret_store_path(secrets_dir: &Path, provider_id: &str) -> ApiResult<std::path::PathBuf> {
    if provider_id.is_empty()
        || provider_id.len() > 64
        || !provider_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(ApiError::validation("提供方标识不合法"));
    }
    Ok(secrets_dir.join(format!("ai_provider_{}.bin", provider_id)))
}

pub struct StoredAiKey {
    /// API origin (scheme + host + port) the key was stored for. `None` only
    /// for legacy key files written before host binding existed.
    pub origin: Option<String>,
    pub key: Zeroizing<String>,
}

impl std::fmt::Debug for StoredAiKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StoredAiKey")
            .field("origin", &self.origin)
            .field("key", &"<redacted>")
            .finish()
    }
}

#[derive(serde::Serialize)]
struct AiKeyEnvelope<'a> {
    origin: &'a str,
    #[serde(rename = "apiKey")]
    api_key: &'a str,
}

pub fn save_ai_key(secrets_dir: &Path, origin: &str, api_key: &str) -> ApiResult<()> {
    if api_key.is_empty() {
        return Err(ApiError::from_code("AI_API_KEY_STORE_FAILED"));
    }
    std::fs::create_dir_all(secrets_dir).map_err(|_| ApiError::from_code("AI_API_KEY_STORE_FAILED"))?;
    // The host binding lives inside the DPAPI-protected blob so a key stored
    // for one API host can never be presented to a different host.
    let payload = Zeroizing::new(
        serde_json::to_vec(&AiKeyEnvelope { origin, api_key })
            .map_err(|_| ApiError::from_code("AI_API_KEY_STORE_FAILED"))?,
    );
    let protected = platform::dpapi_protect(payload.as_slice())
        .map_err(|_| ApiError::from_code("AI_API_KEY_STORE_FAILED"))?;
    let target = secret_store_path(secrets_dir);
    let tmp = secrets_dir.join(format!(".ai-key-{}.tmp", crate::domain::new_id()));
    std::fs::write(&tmp, &protected).map_err(|_| ApiError::from_code("AI_API_KEY_STORE_FAILED"))?;
    std::fs::rename(&tmp, &target).map_err(|_| {
        let _ = std::fs::remove_file(&tmp);
        ApiError::from_code("AI_API_KEY_STORE_FAILED")
    })?;
    Ok(())
}

pub fn load_ai_key(secrets_dir: &Path) -> Option<StoredAiKey> {
    let target = secret_store_path(secrets_dir);
    let data = std::fs::read(target).ok()?;
    let plain = Zeroizing::new(platform::dpapi_unprotect(&data).ok()?);
    let text = Zeroizing::new(std::str::from_utf8(plain.as_slice()).ok()?.to_string());
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
        if let Some(api_key) = value.get("apiKey").and_then(|v| v.as_str()) {
            let origin = value
                .get("origin")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            return Some(StoredAiKey {
                origin,
                key: Zeroizing::new(api_key.to_string()),
            });
        }
    }
    // Legacy key file (raw DPAPI-protected key, no host binding).
    Some(StoredAiKey {
        origin: None,
        key: Zeroizing::new(text.to_string()),
    })
}

pub fn delete_ai_key(secrets_dir: &Path) -> ApiResult<()> {
    let target = secret_store_path(secrets_dir);
    match std::fs::remove_file(target) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(ApiError::from_code("AI_API_KEY_STORE_FAILED")),
    }
}

pub fn save_ai_provider_key(
    secrets_dir: &Path,
    provider_id: &str,
    origin: &str,
    api_key: &str,
) -> ApiResult<()> {
    if api_key.is_empty() {
        return Err(ApiError::from_code("AI_API_KEY_STORE_FAILED"));
    }
    let target = provider_secret_store_path(secrets_dir, provider_id)?;
    std::fs::create_dir_all(secrets_dir).map_err(|_| ApiError::from_code("AI_API_KEY_STORE_FAILED"))?;
    let payload = Zeroizing::new(
        serde_json::to_vec(&AiKeyEnvelope { origin, api_key })
            .map_err(|_| ApiError::from_code("AI_API_KEY_STORE_FAILED"))?,
    );
    let protected = platform::dpapi_protect(payload.as_slice())
        .map_err(|_| ApiError::from_code("AI_API_KEY_STORE_FAILED"))?;
    let tmp = secrets_dir.join(format!(".ai-pkey-{}.tmp", crate::domain::new_id()));
    std::fs::write(&tmp, &protected).map_err(|_| ApiError::from_code("AI_API_KEY_STORE_FAILED"))?;
    std::fs::rename(&tmp, &target).map_err(|_| {
        let _ = std::fs::remove_file(&tmp);
        ApiError::from_code("AI_API_KEY_STORE_FAILED")
    })?;
    Ok(())
}

pub fn load_ai_provider_key(secrets_dir: &Path, provider_id: &str) -> Option<StoredAiKey> {
    let target = provider_secret_store_path(secrets_dir, provider_id).ok()?;
    let data = std::fs::read(target).ok()?;
    let plain = Zeroizing::new(platform::dpapi_unprotect(&data).ok()?);
    let text = Zeroizing::new(std::str::from_utf8(plain.as_slice()).ok()?.to_string());
    let value = serde_json::from_str::<serde_json::Value>(&text).ok()?;
    let api_key = value.get("apiKey").and_then(|v| v.as_str())?;
    let origin = value
        .get("origin")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    Some(StoredAiKey {
        origin,
        key: Zeroizing::new(api_key.to_string()),
    })
}

pub fn delete_ai_provider_key(secrets_dir: &Path, provider_id: &str) -> ApiResult<()> {
    let target = provider_secret_store_path(secrets_dir, provider_id)?;
    match std::fs::remove_file(target) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(ApiError::from_code("AI_API_KEY_STORE_FAILED")),
    }
}

pub fn clipboard_set(text: &str) -> ApiResult<()> {
    let mut clipboard = arboard::Clipboard::new().map_err(|_| ApiError::from_code("CLIPBOARD_UNAVAILABLE"))?;
    clipboard
        .set_text(text.to_string())
        .map_err(|_| ApiError::from_code("CLIPBOARD_UNAVAILABLE"))
}

pub fn clipboard_get() -> Option<String> {
    let mut clipboard = arboard::Clipboard::new().ok()?;
    clipboard.get_text().ok()
}

pub fn clipboard_clear_if_matches(expected: &str) -> bool {
    if clipboard_should_clear(clipboard_get().as_deref(), expected) {
        if let Ok(mut clipboard) = arboard::Clipboard::new() {
            let _ = clipboard.set_text(String::new());
        }
        return true;
    }
    false
}

/// Only clear when the clipboard still contains the exact value this app wrote.
/// If the user copied something else in the meantime, preserve it.
pub fn clipboard_should_clear(current: Option<&str>, expected: &str) -> bool {
    match current {
        Some(text) => constant_time_eq(text.as_bytes(), expected.as_bytes()),
        None => false,
    }
}

/// Timer for one copy generation may clear only if it is still the latest
/// generation and the clipboard still contains that generation's exact value.
pub fn clipboard_timer_should_clear(
    timer_generation: u64,
    current_generation: u64,
    current_clipboard: Option<&str>,
    expected: &str,
) -> bool {
    timer_generation == current_generation
        && clipboard_should_clear(current_clipboard, expected)
}

pub fn clipboard_clear_now() {
    if let Ok(mut clipboard) = arboard::Clipboard::new() {
        let _ = clipboard.set_text(String::new());
    }
}
