use crate::error::ApiError;
use crate::mcp::protocol::{tool_error, RpcRequest, RpcResponse};
use crate::state::AppCore;
use serde_json::json;
use std::sync::Arc;

fn dispatch_rpc(core: &AppCore, req: RpcRequest) -> RpcResponse {
    match req.method.as_str() {
        "initialize" => crate::service::mcp::handle_initialize(core, req.token.as_deref()),
        "tools/list" => crate::service::mcp::handle_tools_list(core, req.token.as_deref()),
        "tools/call" => {
            let name = req
                .params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if name.is_empty() {
                return RpcResponse::ok(tool_error("invalid_input"));
            }
            let arguments = req
                .params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let result =
                crate::service::mcp::handle_tool_call(core, req.token.as_deref(), name, arguments);
            RpcResponse::ok(result)
        }
        "ping" => RpcResponse::ok(json!({})),
        _ => RpcResponse::err(ApiError::new("INVALID_REQUEST", "不支持的方法", false)),
    }
}

#[cfg(windows)]
pub async fn serve(core: Arc<AppCore>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::windows::named_pipe::ServerOptions;

    let pipe_name = crate::mcp::pipe_name();
    loop {
        let mut server = match ServerOptions::new().create(&pipe_name) {
            Ok(s) => s,
            Err(_) => {
                tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                continue;
            }
        };
        if server.connect().await.is_err() {
            continue;
        }
        let core_for_task = core.clone();
        tokio::spawn(async move {
            let mut len_buf = [0u8; 4];
            if server.read_exact(&mut len_buf).await.is_err() {
                return;
            }
            let len = u32::from_be_bytes(len_buf) as usize;
            if len == 0 || len > 1024 * 1024 {
                return;
            }
            let mut payload = vec![0u8; len];
            if server.read_exact(&mut payload).await.is_err() {
                return;
            }
            let response = match serde_json::from_slice::<RpcRequest>(&payload) {
                Ok(req) => {
                    let core_for_blocking = core_for_task.clone();
                    tokio::task::spawn_blocking(move || dispatch_rpc(&core_for_blocking, req))
                        .await
                        .unwrap_or_else(|_| RpcResponse::err(ApiError::internal()))
                }
                Err(_) => RpcResponse::err(ApiError::invalid_request()),
            };
            let bytes = match serde_json::to_vec(&response) {
                Ok(b) => b,
                Err(_) => return,
            };
            let out_len = (bytes.len() as u32).to_be_bytes();
            let _ = server.write_all(&out_len).await;
            let _ = server.write_all(&bytes).await;
            let _ = server.flush().await;
        });
    }
}

#[cfg(not(windows))]
pub async fn serve(_core: Arc<AppCore>) {
    eprintln!("[mcp] named pipe server is only supported on Windows");
}
