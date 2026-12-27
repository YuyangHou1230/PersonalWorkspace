pub mod auth;
pub mod bridge;
pub mod protocol;
pub mod rpc_server;
pub mod schemas;

pub fn pipe_name() -> String {
    let user = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "user".to_string())
        .to_lowercase();
    let hash = crate::security::sha256_hex(user.as_bytes());
    format!(
        r"\\.\pipe\personal-workspace-mcp-v1-{}",
        &hash[..16.min(hash.len())]
    )
}
