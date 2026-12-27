#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(|s| s == "mcp-stdio").unwrap_or(false) {
        let code = personal_workspace_lib::mcp::bridge::run_stdio_bridge();
        std::process::exit(code);
    }
    personal_workspace_lib::run();
}
