use crate::mcp::protocol::{tool_error, RpcRequest, RpcResponse};
use serde_json::{json, Value};
use std::io::{BufRead, Read, Write};

enum BridgeCallError {
    Unavailable,
    Unauthorized,
    Other,
}

fn rpc_call(token: &str, method: &str, params: Value) -> Result<Value, BridgeCallError> {
    use std::fs::OpenOptions;
    let pipe_name = crate::mcp::pipe_name();
    let mut pipe = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&pipe_name)
        .map_err(|_| BridgeCallError::Unavailable)?;
    let request = RpcRequest {
        token: Some(token.to_string()),
        method: method.to_string(),
        params,
    };
    let payload = serde_json::to_vec(&request).map_err(|_| BridgeCallError::Other)?;
    let len = (payload.len() as u32).to_be_bytes();
    pipe.write_all(&len).map_err(|_| BridgeCallError::Unavailable)?;
    pipe.write_all(&payload).map_err(|_| BridgeCallError::Unavailable)?;
    pipe.flush().map_err(|_| BridgeCallError::Unavailable)?;
    let mut len_buf = [0u8; 4];
    pipe.read_exact(&mut len_buf)
        .map_err(|_| BridgeCallError::Unavailable)?;
    let resp_len = u32::from_be_bytes(len_buf) as usize;
    if resp_len == 0 || resp_len > 1024 * 1024 {
        return Err(BridgeCallError::Other);
    }
    let mut resp_bytes = vec![0u8; resp_len];
    pipe.read_exact(&mut resp_bytes)
        .map_err(|_| BridgeCallError::Unavailable)?;
    let response: RpcResponse =
        serde_json::from_slice(&resp_bytes).map_err(|_| BridgeCallError::Other)?;
    if response.ok {
        Ok(response.result.unwrap_or(Value::Null))
    } else {
        let code = response
            .error
            .map(|e| e.code)
            .unwrap_or_else(|| "INTERNAL_ERROR".to_string());
        if code == "MCP_UNAUTHORIZED" {
            Err(BridgeCallError::Unauthorized)
        } else {
            Err(BridgeCallError::Other)
        }
    }
}

fn write_json_line(value: &Value) {
    let stdout = std::io::stdout();
    let mut lock = stdout.lock();
    if let Ok(text) = serde_json::to_string(value) {
        let _ = writeln!(lock, "{}", text);
        let _ = lock.flush();
    }
}

fn jsonrpc_result(id: &Value, result: Value) {
    write_json_line(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
}

fn jsonrpc_error(id: &Value, code: i64, message: &str) {
    write_json_line(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message }
    }));
}

pub fn run_stdio_bridge() -> i32 {
    let token = std::env::var("PW_MCP_TOKEN").unwrap_or_default();
    let stdin = std::io::stdin();
    let reader = stdin.lock();
    for line in reader.lines() {
        let Ok(line) = line else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let message: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(_) => {
                jsonrpc_error(&Value::Null, -32700, "Parse error");
                continue;
            }
        };
        let id = message.get("id").cloned();
        let Some(method) = message.get("method").and_then(|v| v.as_str()) else {
            if let Some(id) = &id {
                jsonrpc_error(id, -32600, "Invalid Request");
            }
            continue;
        };
        // Notifications (no id) never receive a response.
        if id.is_none() {
            continue;
        }
        let id = id.unwrap_or(Value::Null);
        let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
        match method {
            "initialize" => match rpc_call(&token, "initialize", params) {
                Ok(result) => jsonrpc_result(&id, result),
                Err(BridgeCallError::Unavailable) => {
                    jsonrpc_error(&id, -32000, "工作台不可用，请打开并解锁工作台")
                }
                Err(BridgeCallError::Unauthorized) => {
                    jsonrpc_error(&id, -32001, "MCP 连接未授权或已失效")
                }
                Err(BridgeCallError::Other) => jsonrpc_error(&id, -32000, "工作台请求失败"),
            },
            "ping" => jsonrpc_result(&id, json!({})),
            "tools/list" => match rpc_call(&token, "tools/list", json!({})) {
                Ok(result) => jsonrpc_result(&id, result),
                Err(BridgeCallError::Unavailable) => {
                    jsonrpc_error(&id, -32000, "工作台不可用，请打开并解锁工作台")
                }
                Err(BridgeCallError::Unauthorized) => {
                    jsonrpc_error(&id, -32001, "MCP 连接未授权或已失效")
                }
                Err(BridgeCallError::Other) => jsonrpc_error(&id, -32000, "工作台请求失败"),
            },
            "tools/call" => {
                let name = params.get("name").and_then(|v| v.as_str());
                let Some(name) = name else {
                    jsonrpc_error(&id, -32602, "Invalid params");
                    continue;
                };
                let arguments = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let call_params = json!({ "name": name, "arguments": arguments });
                let result = match rpc_call(&token, "tools/call", call_params) {
                    Ok(value) => value,
                    Err(BridgeCallError::Unavailable) => tool_error("app_unavailable"),
                    Err(BridgeCallError::Unauthorized) => tool_error("forbidden"),
                    Err(BridgeCallError::Other) => tool_error("app_unavailable"),
                };
                jsonrpc_result(&id, result);
            }
            _ => jsonrpc_error(&id, -32601, "Method not found"),
        }
    }
    0
}
