#!/usr/bin/env python3
"""Static consistency checks between Tauri command registry, DTOs and docs contract."""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = os.path.dirname(ROOT)

passed = 0


def check(cond, msg):
    global passed
    if not cond:
        raise AssertionError(msg)
    passed += 1
    print(f"PASS: {msg}")


def read(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def main():
    contract = read(os.path.join(REPO, "docs", "后端接口契约.md"))
    commands_rs = read(os.path.join(ROOT, "src", "commands.rs"))
    lib_rs = read(os.path.join(ROOT, "src", "lib.rs"))
    dto_rs = read(os.path.join(ROOT, "src", "dto.rs"))
    schemas_rs = read(os.path.join(ROOT, "src", "mcp", "schemas.rs"))
    design = read(os.path.join(REPO, "docs", "后端详细设计.md"))

    # 1. Contract command table.
    section = contract.split("## 2. 命令总览", 1)[1].split("## 3.", 1)[0]
    contract_cmds = re.findall(r"^\|\s*\d+\s*\|\s*`([a-z0-9_]+)`\s*\|", section, re.M)
    check(len(contract_cmds) == 90, f"contract lists 90 commands (found {len(contract_cmds)})")
    check(len(set(contract_cmds)) == 90, "contract command names are unique")
    check("共 90 个" in contract, "contract header states 90 commands")

    # 2. Tauri command handlers.
    handler_cmds = re.findall(
        r"#\[tauri::command\]\s+pub async fn ([a-z0-9_]+)\s*\(", commands_rs)
    check(len(handler_cmds) == 90, f"commands.rs defines 90 handlers (found {len(handler_cmds)})")
    check(set(handler_cmds) == set(contract_cmds),
          "commands.rs handler names exactly match contract table")
    check(len(set(handler_cmds)) == len(handler_cmds), "command handlers are unique")

    # 3. generate_handler registry.
    gen_block = lib_rs.split("tauri::generate_handler!", 1)[1].split("])", 1)[0]
    gen_cmds = re.findall(r"commands::([a-z0-9_]+)", gen_block)
    check(len(gen_cmds) == 90, f"generate_handler registers 90 commands (found {len(gen_cmds)})")
    check(set(gen_cmds) == set(contract_cmds),
          "generate_handler list exactly matches contract table")
    check("commands::" in lib_rs and ".invoke_handler(" in lib_rs,
          "lib.rs has a real Tauri invoke_handler registration")

    # 4. Every handler parses `{request: DTO}` from serde_json::Value.
    handlers = re.findall(
        r"#\[tauri::command\]\s*pub async fn ([a-z0-9_]+)\s*\((?:[^()]|\([^()]*\))*?request:\s*Value\s*,?\s*\)",
        commands_rs, re.S)
    check(len(handlers) == 90, "all 90 command handlers accept `request: Value`")
    check("invoke_handler(tauri::generate_handler!" in lib_rs,
          "invoke_handler uses generate_handler")

    # 5. DTO strictness / camelCase.
    request_structs = re.findall(r"pub struct ([A-Za-z0-9_]+Request)\s*\{", dto_rs)
    check(len(request_structs) >= 45, f"request DTO structs found ({len(request_structs)})")
    missing_deny = []
    missing_camel = []
    for m in re.finditer(
        r"(#\[derive\([^\]]*Deserialize[^\]]*\)\]\s*#\[serde\(([^\]]*)\)\]\s*pub struct ([A-Za-z0-9_]+))",
        dto_rs, re.S,
    ):
        serde_attrs = m.group(2)
        name = m.group(3)
        if name in ("AiMessageDto",):
            # Internal chat message DTO (not an IPC request); fields are fixed role/content.
            continue
        if name == "EmptyRequest":
            if "deny_unknown_fields" not in serde_attrs:
                missing_deny.append(name)
            continue
        if "deny_unknown_fields" not in serde_attrs:
            missing_deny.append(name)
        if "camelCase" not in serde_attrs:
            missing_camel.append(name)
    check(not missing_deny, f"all deserialized DTOs deny unknown fields (missing: {missing_deny})")
    check(not missing_camel, f"all deserialized DTOs use camelCase (missing: {missing_camel})")
    check("deny_unknown_fields" in dto_rs, "DTO file uses deny_unknown_fields")
    check('let _req: EmptyRequest = parse(request)?;' not in dto_rs, "sanity")
    # All response DTOs serialize camelCase.
    non_camel_serialize = []
    for m in re.finditer(
        r"#\[derive\([^\]]*Serialize[^\]]*\)\]\s*#\[serde\(([^\]]*)\)\]\s*pub struct ([A-Za-z0-9_]+)",
        dto_rs, re.S,
    ):
        attrs = m.group(1)
        name = m.group(2)
        if "camelCase" not in attrs and name not in ("AiMessageDto",):
            non_camel_serialize.append(name)
    check(not non_camel_serialize,
          f"all serialized DTOs use camelCase (missing: {non_camel_serialize})")

    # 6. Error shape.
    error_rs = read(os.path.join(ROOT, "src", "error.rs"))
    check(
        "pub struct ApiError" in error_rs
        and "pub code: String" in error_rs
        and "pub message: String" in error_rs
        and "pub retryable: bool" in error_rs,
        "ApiError has exactly code/message/retryable fields",
    )
    check("rename_all = \"camelCase\"" in error_rs, "ApiError serializes camelCase keys")

    # 7. Contract error codes vs error.rs table.
    contract_codes = set(re.findall(r"^\|\s*`([A-Z][A-Z0-9_]+)`\s*\|\s*(?:true|false)\s*\|",
                                    contract, re.M))
    error_codes = set(re.findall(r'"([A-Z][A-Z0-9_]+)"\s*=>', error_rs))
    missing_in_error = contract_codes - error_codes
    check(not missing_in_error,
          f"every contract error code has a default message (missing: {sorted(missing_in_error)})")

    # 8. MCP tools/schema whitelist.
    tool_names = re.findall(r'TOOL_[A-Z_]+\s*:\s*&str\s*=\s*"([a-z_]+)"', schemas_rs)
    expected_tools = {"search_items", "note_create", "note_append", "software_create",
                      "credential_create_draft"}
    check(set(tool_names) == expected_tools,
          f"MCP exposes exactly the 5 allowed P0 tools ({sorted(tool_names)})")
    forbidden_tools = ["delete_items", "credential_reveal", "reveal_secret", "totp",
                       "batch_export", "export_items", "delete"]
    for bad in forbidden_tools:
        check(f'"{bad}"' not in schemas_rs, f"MCP schemas do not define forbidden tool '{bad}'")
    allowed_block = schemas_rs.split("fn allowed_keys", 1)[1].split("fn get_string", 1)[0]
    for bad_key in ["password", "secret", "token", "recovery_code", "totp_secret",
                    "api_key", "license_key"]:
        check(f'"{bad_key}"' not in allowed_block,
              f"MCP argument allowlist has no secret field '{bad_key}'")
    check("additionalProperties\": false" in schemas_rs,
          "MCP tool schemas use additionalProperties: false")
    check("parse_tool_arguments" in schemas_rs and "allowed.contains" in schemas_rs,
          "MCP arguments are parsed against a strict allowlist")

    # 9. Design doc references the same command count.
    check("90 个命令" in design and "90 个命令注册" in design,
          "design doc states 90 commands consistently")
    check("docs/后端接口契约.md" in design and "docs/后端自测报告.md" in design,
          "design doc references contract and self-test report")

    # 10. Tauri config conventions.
    conf = read(os.path.join(ROOT, "tauri.conf.json"))
    check('"devUrl": "http://localhost:1420"' in conf, "tauri.conf.json devUrl is 1420")
    check('"frontendDist": "../dist"' in conf, "tauri.conf.json frontendDist is ../dist")
    check('"beforeDevCommand": "npm run dev"' in conf, "beforeDevCommand set")
    caps = read(os.path.join(ROOT, "capabilities", "default.json"))
    caps_capture = read(os.path.join(ROOT, "capabilities", "capture.json"))
    cargo = read(os.path.join(ROOT, "Cargo.toml"))
    check('"core:default"' in caps and '"main"' in caps and '"capture"' not in caps,
          "main capability covers only main window and core:default")
    check("dialog:allow-open" in caps and "opener:allow-open-url" in caps
          and "opener:allow-open-path" in caps
          and '"opener:allow-reveal-item-in-dir"' in caps
          and "opener:default" not in caps,
          "main capability has minimal dialog-open and scoped opener permissions")
    check('"capture"' in caps_capture and '"core:default"' in caps_capture
          and "dialog:" not in caps_capture and "opener:" not in caps_capture,
          "capture capability is minimal and does not inherit dialog/opener")
    check('tauri-plugin-dialog = "2"' in cargo and 'tauri-plugin-opener = "2"' in cargo,
          "Cargo.toml registers dialog and opener plugin dependencies")
    check("tauri_plugin_dialog::init()" in lib_rs and "tauri_plugin_opener::init()" in lib_rs,
          "lib.rs initializes dialog and opener plugins")

    # 11. Coordinator baseline alignment.
    check("secretFields" in contract and "secret_fields" in dto_rs,
          "credential detail uses secretFields:[{field,isSet}]")
    check("hasDrafts" in contract and "has_drafts" in dto_rs,
          "draft_list hasDrafts alignment present")
    check("hasLocked" in contract and "has_locked" in dto_rs,
          "link list locked response hasLocked alignment present")
    check("AI_PREVIEW_STALE" in contract and "AI_PREVIEW_STALE" in error_rs,
          "AI_PREVIEW_STALE error aligned in contract and error table")
    for event_name in ["vault_status", "agent_activity", "item_changed",
                       "backup_status", "shortcut_conflict", "app_status"]:
        check(f"`{event_name}`" in contract, f"contract lists event {event_name}")
        check(f'"{event_name}"' in read(os.path.join(ROOT, "src", "state.rs"))
              or f'"{event_name}"' in read(os.path.join(ROOT, "src", "lib.rs"))
              or f'"{event_name}"' in read(os.path.join(ROOT, "src", "service", "mcp.rs"))
              or f'"{event_name}"' in read(os.path.join(ROOT, "src", "shortcut.rs")),
              f"event {event_name} is emitted in backend code")
    check("index.html#/capture" in read(os.path.join(ROOT, "src", "shortcut.rs")),
          "shortcut manager opens/focuses capture window route /capture")
    check("draft_list" in contract_cmds and "draft_list" in handler_cmds,
          "draft_list command exists in contract and handlers")

    # 12. Review repair alignment (static checks; Rust execution still blocked).
    backup_rs = read(os.path.join(ROOT, "src", "service", "backup.rs"))
    export_rs = read(os.path.join(ROOT, "src", "service", "export.rs"))
    credentials_rs = read(os.path.join(ROOT, "src", "service", "credentials.rs"))
    security_rs = read(os.path.join(ROOT, "src", "security.rs"))
    state_rs = read(os.path.join(ROOT, "src", "state.rs"))
    for name in ["EXPORT_SCOPE_INVALID", "EXPORT_PLAN_STALE",
                 "BACKUP_SNAPSHOT_FAILED", "BACKUP_RECOVERY_FAILED"]:
        check(f"`{name}`" in contract and f'"{name}"' in error_rs,
              f"{name} is present in contract error table and error.rs")
    check("ExportScopeInput" in dto_rs and "allOrdinary" in contract
          and "folderId" in contract and "itemIds" in contract,
          "export_preview scope supports allOrdinary/folder+folderId/items+itemIds")
    check("VACUUM INTO" in backup_rs and "wal_checkpoint(TRUNCATE)" not in backup_rs,
          "backup snapshot uses VACUUM INTO instead of ignored WAL checkpoint")
    check("recover_interrupted_restore_paths" in backup_rs
          and "rollback_swap" in backup_rs
          and "is_fresh_empty_workspace" in backup_rs
          and "RESTORE_JOURNAL_FILE" in backup_rs,
          "restore uses staging validation, fresh-empty target, journal and rollback")
    check("verify_plan_matches_live" in export_rs and "EXPORT_PLAN_STALE" in export_rs
          and "export-tmp" in export_rs,
          "export_run binds plan to live snapshot and writes via temp directory")
    check("clipboard_timer_should_clear" in security_rs
          and "clipboard_generation" in credentials_rs
          and "clipboard_generation" in state_rs,
          "clipboard timers are bound to generation and clipboard changes")
    check(dto_rs.count("pub favorite: Option<bool>") >= 4,
          "credential create/update/complete/list DTOs support favorite")
    tests_all = ""
    for name in sorted(os.listdir(os.path.join(ROOT, "tests"))):
        if name.endswith(".rs"):
            tests_all += read(os.path.join(ROOT, "tests", name))
    for test_name in [
        "backup_snapshot_includes_committed_wal_rows_with_open_reader",
        "backup_restore_corrupted_staging_fails_without_touching_target",
        "interrupted_restore_journal_rolls_back_or_keeps_committed_workspace",
        "export_folder_scope_is_exact_and_never_expands_to_siblings_or_children",
        "export_items_scope_single_note_markdown_with_attachments_and_single_software_json",
        "credential_favorite_create_update_list_and_lock",
        "clipboard_timer_is_bound_to_latest_generation",
        "capture_draft_scope_rejects_vault_folder_vault_tag_secret_fields_and_credential",
        "trash_purge_requires_confirm_deletes_only_trashed_and_respects_vault_lock",
        "ai_apply_conflict_preserves_original_and_requires_user_resolution",
        "credential_list_kind_filter_cross_page_total_empty_page_and_unset_compatibility",
        "credential_list_kind_combines_with_existing_filters_and_preserves_lock_behavior",
        "credential_list_kind_uses_existing_credential_kind_values",
    ]:
        check(f"fn {test_name}(" in tests_all,
              f"regression test exists: {test_name}")

    # 13. Second-round review fixes (credential_list kind + reveal permission).
    check("pub kind: Option<CredentialKind>" in dto_rs
          and "kind?: CredentialKind" in contract,
          "credential_list request has optional kind using existing CredentialKind values")
    check("c.credential_kind = ?" in credentials_rs
          and "credential_kind" in credentials_rs,
          "credential_list backend filters on credential_kind")
    cred_list_fn = credentials_rs.split("pub fn credential_list", 1)[1].split(
        "pub fn credential_get", 1
    )[0]
    check("core.require_unlocked()?;" in cred_list_fn
          and cred_list_fn.find("core.require_unlocked()?;")
          < cred_list_fn.find("with_conn"),
          "credential_list keeps unlock check before any query/filter")
    check("where_sql" in cred_list_fn
          and cred_list_fn.count("where_sql") >= 3
          and "SELECT COUNT(*) FROM items i JOIN credentials c" in cred_list_fn
          and "ORDER BY i.updated_at DESC, i.id DESC LIMIT ? OFFSET ?" in cred_list_fn
          and cred_list_fn.find("ORDER BY i.updated_at")
          > cred_list_fn.find("c.credential_kind = ?"),
          "credential_list uses the same WHERE for COUNT and page, filtering before sort/page")
    check('"opener:allow-reveal-item-in-dir"' in caps
          and "opener:allow-reveal-item-in-dir" not in caps_capture,
          "main gets command-only reveal permission; capture stays isolated")

    print(f"\nSUMMARY: {passed} checks passed")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"FAIL: {exc}")
        sys.exit(1)
