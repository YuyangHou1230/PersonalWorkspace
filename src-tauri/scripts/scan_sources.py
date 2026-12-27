#!/usr/bin/env python3
"""Static secret-hygiene scan over the backend sources, migrations and backend docs.

This is a source scan, not a runtime data-flow test; it verifies that no obvious
secret logging, plaintext secret columns or embedded credentials slipped in.
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = os.path.dirname(ROOT)

passed = 0
findings = []


def check(cond, msg):
    global passed
    if cond:
        passed += 1
        print(f"PASS: {msg}")
    else:
        findings.append(msg)
        print(f"FAIL: {msg}")


def collect_files():
    paths = []
    for base, _, files in os.walk(os.path.join(ROOT, "src")):
        for name in files:
            if name.endswith(".rs"):
                paths.append(os.path.join(base, name))
    paths.append(os.path.join(ROOT, "migrations", "0001_init.sql"))
    for name in ("后端详细设计.md", "后端接口契约.md"):
        paths.append(os.path.join(REPO, "docs", name))
    return paths


def main():
    files = collect_files()
    sources = {p: open(p, "r", encoding="utf-8").read() for p in files}

    # 1. No debug println / dbg in backend Rust (bridge protocol writes use writeln!).
    println_hits = []
    for path, text in sources.items():
        if not path.endswith(".rs"):
            continue
        for i, line in enumerate(text.splitlines(), 1):
            if re.search(r"\bprintln!\s*\(", line) or re.search(r"\bdbg!\s*\(", line):
                println_hits.append(f"{os.path.basename(path)}:{i}")
    check(not println_hits, f"no println!/dbg! debug output in Rust sources ({println_hits})")

    # 2. eprintln diagnostics never interpolate request/args/secret variables.
    suspicious_eprintln = []
    for path, text in sources.items():
        if not path.endswith(".rs"):
            continue
        for i, line in enumerate(text.splitlines(), 1):
            if "eprintln!" in line and re.search(
                r"(password|secret|token|value|arguments|messages|content)", line, re.I
            ):
                suspicious_eprintln.append(f"{os.path.basename(path)}:{i}")
    check(not suspicious_eprintln,
          f"eprintln diagnostics do not interpolate secret/request variables ({suspicious_eprintln})")

    # 3. No obvious real credentials or private key material embedded.
    secret_patterns = [
        r"-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----",
        r"\bsk-[A-Za-z0-9]{20,}",
        r"\bAKIA[0-9A-Z]{16}\b",
        r"ghp_[A-Za-z0-9]{20,}",
    ]
    hits = []
    for path, text in sources.items():
        for pattern in secret_patterns:
            if re.search(pattern, text):
                hits.append(os.path.basename(path))
    check(not hits, f"no embedded real-looking credentials/private keys ({hits})")

    # 4. Secret values are never written to logs/audit columns in code paths.
    service_dir = os.path.join(ROOT, "src", "service")
    secret_log_hits = []
    for name in os.listdir(service_dir):
        if not name.endswith(".rs"):
            continue
        text = open(os.path.join(service_dir, name), "r", encoding="utf-8").read()
        for m in re.finditer(r"insert_audit\(|insert_ai_log\(", text):
            pass
        # audit/ai log call sites should not pass field values.
        for m in re.finditer(r"(insert_mcp_audit|insert_ai_log)\s*\(([^;]{0,600})\)", text, re.S):
            call = m.group(2)
            if re.search(r"\b(password|secret_value|plaintext|api_key)\b", call):
                secret_log_hits.append(f"{name}:{call[:60]}")
    check(not secret_log_hits, f"audit/AI log call sites do not pass secret values ({secret_log_hits})")

    # 5. MCP bridge writes only protocol JSON to stdout.
    bridge = sources[os.path.join(ROOT, "src", "mcp", "bridge.rs")]
    check("writeln!(lock" in bridge and "jsonrpc" in bridge,
          "MCP bridge writes JSON-RPC lines to stdout via a single helper")
    check("eprintln!" not in bridge, "MCP bridge does not log request payloads to stderr")

    # 6. SQL migration secret/audit column checks (mirrors verify_migrations but static).
    sql = sources[os.path.join(ROOT, "migrations", "0001_init.sql")]
    secret_table = sql.split("CREATE TABLE credential_secret_fields", 1)[1].split(");", 1)[0]
    for forbidden in (" value ", " plaintext ", " secret ", " password "):
        check(forbidden not in secret_table.lower().replace("\n", " "),
              f"credential_secret_fields DDL has no plaintext column token '{forbidden.strip()}'")
    check("ciphertext BLOB NOT NULL" in secret_table and "nonce BLOB NOT NULL" in secret_table,
          "credential_secret_fields DDL stores ciphertext/nonce blobs only")

    # 7. Backend docs contain no literal real secrets (placeholders only).
    docs_text = sources[os.path.join(REPO, "docs", "后端详细设计.md")] + "\n" + \
        sources[os.path.join(REPO, "docs", "后端接口契约.md")]
    check("sk-" not in docs_text and "BEGIN PRIVATE KEY" not in docs_text,
          "backend docs contain no real secrets or private keys")

    # 8. Third-party dependency baseline recorded.
    cargo = open(os.path.join(ROOT, "Cargo.toml"), "r", encoding="utf-8").read()
    for dep in ("tauri", "rusqlite", "argon2", "chacha20poly1305", "reqwest", "tokio"):
        check(dep in cargo, f"Cargo.toml pins dependency '{dep}'")
    check('features = ["bundled"]' in cargo, "rusqlite uses bundled SQLite")

    if findings:
        print(f"\nSCAN FAILED: {len(findings)} finding(s)")
        return 1
    print(f"\nSUMMARY: {passed} checks passed; no secret-hygiene findings")
    return 0


if __name__ == "__main__":
    sys.exit(main())
