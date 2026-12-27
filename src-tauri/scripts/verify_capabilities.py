#!/usr/bin/env python3
"""Static capability checks for main/capture isolation and revealItemInDir.

Reads only repository files (no Tauri runtime). It verifies:
- main capability has minimal dialog/URL opener/reveal permission and keeps
  the existing restricted open-path scope unexpanded;
- capture capability has exactly core:default and no dialog/opener/file/shell;
- Rust plugins are declared/initialized and current frontend uses the JS
  plugin APIs (`revealItemInDir`, `openUrl`, dialog `open`) rather than raw
  plugin invoke names;
- contract section 9.8 reflects the current frontend APIs.
"""
import json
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


def identifiers(permissions):
    out = []
    for item in permissions:
        if isinstance(item, str):
            out.append(item)
        elif isinstance(item, dict) and isinstance(item.get("identifier"), str):
            out.append(item["identifier"])
    return out


def main():
    main_cap = json.loads(read(os.path.join(ROOT, "capabilities", "default.json")))
    capture_cap = json.loads(read(os.path.join(ROOT, "capabilities", "capture.json")))
    main_ids = identifiers(main_cap.get("permissions", []))
    capture_ids = identifiers(capture_cap.get("permissions", []))

    check(main_cap.get("windows") == ["main"], "main capability targets only the main window")
    for required in [
        "core:default",
        "dialog:allow-open",
        "opener:allow-open-url",
        "opener:allow-reveal-item-in-dir",
    ]:
        check(required in main_ids, f"main capability grants {required}")
    check("opener:default" not in main_ids,
          "main capability does not grant broad opener:default")
    check("opener:allow-reveal-item-in-dir" in main_cap["permissions"],
          "reveal-item-in-dir is command-only (no path scope in main capability)")

    open_url = next(
        (p for p in main_cap["permissions"]
         if isinstance(p, dict) and p.get("identifier") == "opener:allow-open-url"),
        None,
    )
    check(open_url is not None and isinstance(open_url.get("allow"), list)
          and len(open_url["allow"]) > 0,
          "open-url permission is explicitly scoped")
    urls = [entry.get("url", "") for entry in open_url.get("allow", [])]
    check(all(u.startswith("https://") or u.startswith("http://") for u in urls)
          and any(u.startswith("https://") for u in urls)
          and any(u.startswith("http://") for u in urls),
          "open-url scope allows only http/https URL patterns")

    # Existing path-open scope may remain, but must not be expanded beyond the
    # restricted user-directory allowlist and must not become a bare wildcard.
    open_path = next(
        (p for p in main_cap["permissions"]
         if isinstance(p, dict) and p.get("identifier") == "opener:allow-open-path"),
        None,
    )
    if open_path is not None:
        allowed_prefixes = ("$HOME/", "$DESKTOP/", "$DOCUMENT/", "$DOWNLOAD/", "$APPDATA/", "$TEMP/")
        paths = [entry.get("path", "") for entry in open_path.get("allow", [])]
        check(len(paths) > 0 and all(p.startswith(allowed_prefixes) for p in paths),
              "existing open-path scope stays restricted to user-directory patterns")
        check(all(p not in ("*", "**", "/**") and "\\" not in p for p in paths),
              "open-path scope is not widened to bare/absolute wildcard paths")
    forbidden_main = [
        p for p in main_ids
        if p.startswith(("fs:", "shell:", "process:", "http:")) or p == "opener:default"
    ]
    check(not forbidden_main,
          f"main capability has no broad fs/shell/process/http or opener:default ({forbidden_main})")

    check(capture_cap.get("windows") == ["capture"],
          "capture capability targets only the capture window")
    check(capture_cap.get("permissions") == ["core:default"],
          "capture capability contains exactly core:default")
    capture_permissions_dump = json.dumps(capture_cap.get("permissions", []), ensure_ascii=False)
    check("dialog" not in capture_permissions_dump and "opener" not in capture_permissions_dump
          and "reveal" not in capture_permissions_dump,
          "capture does not inherit dialog/opener/reveal permissions")

    cargo = read(os.path.join(ROOT, "Cargo.toml"))
    lib_rs = read(os.path.join(ROOT, "src", "lib.rs"))
    check('tauri-plugin-dialog = "2"' in cargo and 'tauri-plugin-opener = "2"' in cargo,
          "Cargo.toml declares dialog/opener Rust plugins")
    check("tauri_plugin_dialog::init()" in lib_rs and "tauri_plugin_opener::init()" in lib_rs,
          "lib.rs initializes dialog/opener Rust plugins")

    package = json.loads(read(os.path.join(REPO, "package.json")))
    deps = package.get("dependencies", {})
    check("@tauri-apps/plugin-dialog" in deps and "@tauri-apps/plugin-opener" in deps,
          "frontend package.json declares JS dialog/opener plugins")
    client = read(os.path.join(REPO, "src", "api", "tauriClient.ts"))
    check("import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener'" in client,
          "frontend imports openUrl/revealItemInDir from @tauri-apps/plugin-opener")
    check("await revealItemInDir(request.path)" in client,
          "frontend openFolder actually calls revealItemInDir")
    check("await openUrl(" in client and "openPath(" not in client,
          "frontend uses openUrl for external links and does not call openPath")
    check("plugin:opener|" not in client and "plugin:dialog|" not in client,
          "frontend no longer uses raw plugin invoke names")

    docs_dir = os.path.join(REPO, "docs")
    contract_path = next(
        os.path.join(docs_dir, name) for name in os.listdir(docs_dir)
        if name.endswith(".md")
        and "### 9.8" in read(os.path.join(docs_dir, name))
        and "CredentialListRequest" in read(os.path.join(docs_dir, name))
    )
    contract = read(contract_path)
    section_98 = contract.split("### 9.8", 1)[1].split("## 10.", 1)[0]
    check("revealItemInDir" in section_98 and "openUrl" in section_98,
          "contract 9.8 describes current JS plugin APIs (openUrl/revealItemInDir)")
    check("plugin:opener|" not in section_98 and "plugin:dialog|" not in section_98,
          "contract 9.8 no longer contains stale raw plugin invoke descriptions")
    check("invoke('plugin:dialog|open')" not in contract
          and "invoke('plugin:opener" not in contract,
          "contract no longer describes raw plugin invoke for dialog/opener")
    check("kind" in section_98 and "credential_list" in section_98,
          "contract 9.8 records current credential_list kind frontend wiring state")
    credential_list_block = client.split("async credentialList", 1)[1].split(
        "async credentialGet", 1
    )[0]
    check("if (request.kind) body.kind = request.kind;" in credential_list_block
          and "toBackendCredentialKind" not in credential_list_block
          and "items.filter" not in credential_list_block
          and "res.total" in credential_list_block,
          "frontend credentialList sends backend kind directly and uses backend total (no local filter)")
    check("body.kind" in section_98
          and "toBackendCredentialKind" not in section_98
          and "login/api_key/server/license/secure_note/other" in section_98,
          "contract 9.8 reflects current direct kind pass-through and six backend values")
    check("toBackendCredentialKind" not in section_98
          and "website/app→login" not in section_98
          and "wifi→other" not in section_98
          and "UI `CredentialKind` 映射到后端为多对一" not in section_98,
          "current contract section contains no stale credential kind mapping descriptions")
    frontend_report = read(os.path.join(REPO, "public", "frontend-report.md"))
    current_front = frontend_report.split("### 8.6", 1)[-1]
    check("credentialKinds" in current_front
          and "1:1" in current_front
          and "`login`" in current_front
          and "`other`" in current_front
          and "opener:allow-reveal-item-in-dir" in frontend_report,
          "frontend report records direct enum use and resolved reveal permission")

    print(f"\nSUMMARY: {passed} checks passed")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"FAIL: {exc}")
        sys.exit(1)

