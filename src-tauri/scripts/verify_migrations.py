#!/usr/bin/env python3
"""Validate migrations/0001_init.sql on real SQLite (FTS5 trigram, triggers, constraints).

Uses only an isolated temporary directory and synthetic data. Never touches user data.
Exit code 0 = all checks passed.
"""
import os
import shutil
import sqlite3
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MIGRATION = os.path.join(ROOT, "migrations", "0001_init.sql")

passed = 0


def check(condition, message):
    global passed
    if not condition:
        raise AssertionError(message)
    passed += 1
    print(f"PASS: {message}")


def columns(conn, table):
    return [row[1] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()]


def run_checks(conn):
    now = "2026-12-15T08:00:00.000Z"
    expected_tables = {
        "schema_migrations", "settings", "folders", "items", "notes", "note_versions",
        "software", "credentials", "credential_secret_fields", "credential_change_log",
        "vault_key_envelopes", "tags", "item_tags", "links", "attachments",
        "search_index_documents", "search_fts", "agent_connections", "mcp_idempotency",
        "audit_log", "ai_request_log", "backups", "capture_drafts",
    }
    tables = {
        row[0]
        for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
        )
    }
    check(expected_tables.issubset(tables), f"all {len(expected_tables)} expected tables exist")
    check("search_fts" in tables, "FTS5 virtual table search_fts exists")
    fts_sql = conn.execute("SELECT sql FROM sqlite_master WHERE name='search_fts'").fetchone()[0]
    check("fts5" in fts_sql.lower() and "trigram" in fts_sql.lower(),
          "search_fts uses FTS5 trigram tokenizer")
    check("content='search_index_documents'" in fts_sql.replace('"', "'"),
          "search_fts is an external-content FTS5 table")

    secret_cols = set(columns(conn, "credential_secret_fields"))
    for forbidden in ("value", "value_plain", "plaintext", "plain", "secret", "password", "raw"):
        check(forbidden not in secret_cols,
              f"credential_secret_fields has no plaintext column '{forbidden}'")
    check({"ciphertext", "nonce", "key_version"}.issubset(secret_cols),
          "credential_secret_fields stores ciphertext + nonce + key_version")
    audit_cols = set(columns(conn, "audit_log"))
    for forbidden in ("payload", "body", "params", "args", "request", "response", "content"):
        check(forbidden not in audit_cols, f"audit_log has no '{forbidden}' column")
    ai_cols = set(columns(conn, "ai_request_log"))
    for forbidden in ("prompt", "body", "messages", "response", "content", "headers", "api_key"):
        check(forbidden not in ai_cols, f"ai_request_log has no '{forbidden}' column")
    search_cols = set(columns(conn, "search_index_documents"))
    check(search_cols == {"doc_id", "item_id", "title", "body", "extra", "tags", "folder", "updated_at"},
          "search_index_documents only has whitelisted search columns")
    check("private_notes" not in search_cols and "ciphertext" not in search_cols,
          "search index has no secret/private notes columns")

    conn.execute(
        "INSERT INTO folders(id,name,parent_id,scope,sensitivity,sort_order,created_at,updated_at)"
        " VALUES ('f1','工作',NULL,'workspace','normal',1,?,?)", (now, now))
    conn.execute(
        "INSERT INTO folders(id,name,parent_id,scope,sensitivity,sort_order,created_at,updated_at)"
        " VALUES ('f2','生活',NULL,'workspace','normal',2,?,?)", (now, now))
    conn.commit()
    try:
        conn.execute(
            "INSERT INTO folders(id,name,parent_id,scope,sensitivity,sort_order,created_at,updated_at)"
            " VALUES ('f3','工作',NULL,'workspace','normal',3,?,?)", (now, now))
        conn.rollback()
        raise AssertionError("duplicate folder name was accepted")
    except sqlite3.IntegrityError:
        conn.rollback()
        check(True, "folder unique index rejects duplicate name (case-insensitive)")

    body = "今天讨论了世界你好 和 API 接口，Hello World https://example.com/a?b=1"
    conn.execute(
        "INSERT INTO items(id,item_type,title,folder_id,sensitivity,source_kind,created_at,updated_at)"
        " VALUES ('n1','note','会议纪要','f1',NULL,'user',?,?)", (now, now))
    conn.execute("INSERT INTO notes(item_id,markdown_body) VALUES ('n1',?)", (body,))
    conn.execute(
        "INSERT INTO search_index_documents(item_id,title,body,extra,tags,folder,updated_at)"
        " VALUES ('n1','会议纪要',?,'','工作','工作',?)", (body, now))
    conn.execute(
        "INSERT INTO items(id,item_type,title,sensitivity,source_kind,created_at,updated_at)"
        " VALUES ('c1','credential','示例服务','secret','user',?,?)", (now, now))
    conn.execute(
        "INSERT INTO credentials(item_id,status,credential_kind,login_url,username,email,private_notes,created_via,confirmed_at)"
        " VALUES ('c1','confirmed','login','https://example.invalid/login','demo-user','demo@example.invalid','','user',?)",
        (now,))
    # Opaque ciphertext/nonce bytes (not plaintext) for the secret field.
    conn.execute(
        "INSERT INTO credential_secret_fields(id,item_id,field_key,label,field_type,sort_order,ciphertext,nonce,key_version,object_version,created_at,updated_at)"
        " VALUES ('sf1','c1','password','密码','password',0,?,?,1,1,?,?)",
        (bytes(range(64)), bytes(range(24)), now, now))
    conn.execute(
        "INSERT INTO search_index_documents(item_id,title,body,extra,tags,folder,updated_at)"
        " VALUES ('c1','示例服务','','https://example.invalid/login demo-user demo@example.invalid','','',?)",
        (now,))
    conn.commit()

    def fts(q):
        return conn.execute(
            "SELECT d.item_id FROM search_fts JOIN search_index_documents d ON d.doc_id=search_fts.rowid"
            " WHERE search_fts MATCH ?", (q,)).fetchall()

    check([r[0] for r in fts('"世界你"')] == ["n1"], "FTS trigram matches CJK substring length >= 3")
    check(len(fts('"你好"')) == 0, "FTS trigram returns no rows for 2-char query (LIKE fallback expected)")
    check([r[0] for r in fts('"hello"')] == ["n1"], "FTS matches ASCII case-insensitively (hello)")
    check([r[0] for r in fts('"HELLO"')] == ["n1"], "FTS matches ASCII case-insensitively (HELLO)")
    check([r[0] for r in fts('"example.com"')] == ["n1"], "FTS matches URL substring with punctuation")
    check([r[0] for r in fts('"，Hello"')] == ["n1"], "FTS matches mixed punctuation + English")
    like_rows = conn.execute(
        "SELECT item_id FROM search_index_documents WHERE lower(title||' '||body) LIKE ? ESCAPE '\\'",
        ("%你好%",)).fetchall()
    check(like_rows == [("n1",)], "LIKE fallback matches 2-char CJK query")
    check([r[0] for r in fts('"示例服务"')] == ["c1"],
          "FTS indexes non-secret credential metadata service name")
    conn.execute("DELETE FROM search_index_documents WHERE item_id='c1'")
    conn.commit()
    check(len(fts('"示例服务"')) == 0, "FTS delete trigger removes credential metadata row")
    conn.execute("UPDATE search_index_documents SET title='会议纪要更新' WHERE item_id='n1'")
    conn.commit()
    check([r[0] for r in fts('"纪要更新"')] == ["n1"], "FTS update trigger refreshes index row")

    conn.execute(
        "INSERT INTO items(id,item_type,title,source_kind,created_at,updated_at)"
        " VALUES ('s1','software','示例软件','mcp',?,?)", (now, now))
    try:
        conn.execute(
            "INSERT INTO links(id,from_item_id,to_item_id,relation,created_at)"
            " VALUES ('l1','s1','s1','related_note',?)", (now,))
        conn.rollback()
        raise AssertionError("self link accepted")
    except sqlite3.IntegrityError:
        conn.rollback()
        check(True, "links CHECK rejects self-linking")
    try:
        conn.execute(
            "INSERT INTO items(id,item_type,title,source_kind,created_at,updated_at)"
            " VALUES ('bad','unknown','x','user',?,?)", (now, now))
        conn.rollback()
        raise AssertionError("invalid item_type accepted")
    except sqlite3.IntegrityError:
        conn.rollback()
        check(True, "items CHECK rejects unknown item_type")
    try:
        conn.execute(
            "INSERT INTO items(id,item_type,title,source_kind,created_at,updated_at)"
            " VALUES ('bad2','note','x','user',?,?)", (now, now))
        conn.execute("INSERT INTO credentials(item_id,status) VALUES ('bad2','bad_status')")
        conn.rollback()
        raise AssertionError("invalid credential status accepted")
    except sqlite3.IntegrityError:
        conn.rollback()
        check(True, "credentials CHECK rejects invalid status")
    check(conn.execute("PRAGMA foreign_key_check").fetchall() == [], "foreign_key_check is clean")
    check(conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok", "integrity_check is ok")


def main():
    with open(MIGRATION, "r", encoding="utf-8") as f:
        sql = f.read()
    tmp = tempfile.mkdtemp(prefix="pw-migration-check-")
    conn = None
    try:
        db_path = os.path.join(tmp, "workspace.db")
        conn = sqlite3.connect(db_path)
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA trusted_schema=OFF")
        conn.executescript(sql)
        conn.execute("PRAGMA user_version=1")
        conn.commit()
        run_checks(conn)
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"\nSUMMARY: {passed} checks passed")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"FAIL: {exc}")
        sys.exit(1)
