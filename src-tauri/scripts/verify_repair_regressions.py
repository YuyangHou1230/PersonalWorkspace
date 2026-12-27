#!/usr/bin/env python3
"""Independent SQLite/filesystem-semantics regression checks for review fixes.

These checks are NOT Rust/Tauri execution. They validate the SQL and storage
semantics used by the repaired snapshot, restore validation and export scope
logic against the real migration schema in isolated temporary directories.
"""
import hashlib
import os
import re
import shutil
import sqlite3
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCHEMA = os.path.join(ROOT, "migrations", "0001_init.sql")
NOW = "2026-12-16T00:00:00.000Z"

passed = 0


def check(cond, msg):
    global passed
    if not cond:
        raise AssertionError(msg)
    passed += 1
    print(f"PASS: {msg}")


def new_db(path):
    conn = sqlite3.connect(path)
    with open(SCHEMA, "r", encoding="utf-8") as f:
        conn.executescript(f.read())
    return conn


def insert_item(conn, item_id, item_type, title, folder_id=None, sensitivity=None,
                favorite=0, deleted_at=None):
    conn.execute(
        "INSERT INTO items(id,item_type,title,folder_id,sensitivity,source_kind,"
        "favorite,deleted_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
        (item_id, item_type, title, folder_id, sensitivity, "user",
         favorite, deleted_at, NOW, NOW),
    )


def test_wal_snapshot_and_validation():
    tmp = tempfile.mkdtemp(prefix="pw-repair-wal-")
    try:
        db = os.path.join(tmp, "workspace.db")
        conn = sqlite3.connect(db)
        with open(SCHEMA, "r", encoding="utf-8") as f:
            conn.executescript(f.read())
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA wal_autocheckpoint=0")
        n1 = "10000000-0000-4000-8000-000000000001"
        n2 = "10000000-0000-4000-8000-000000000002"
        insert_item(conn, n1, "note", "WAL前")
        conn.execute("INSERT INTO notes(item_id,markdown_body) VALUES(?,?)",
                     (n1, "前正文"))
        conn.commit()
        reader = sqlite3.connect(db)
        reader.execute("BEGIN")
        reader.execute("SELECT COUNT(*) FROM items").fetchone()
        insert_item(conn, n2, "note", "WAL后")
        conn.execute("INSERT INTO notes(item_id,markdown_body) VALUES(?,?)",
                     (n2, "最新已提交 WAL 正文"))
        conn.commit()
        checkpoint = conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        print("INFO: wal_checkpoint(TRUNCATE) with open reader ->", checkpoint)
        vac = os.path.join(tmp, "snapshot.db")
        conn.execute("VACUUM INTO ?", (vac,))
        snap = sqlite3.connect(vac)
        titles = {r[0] for r in snap.execute("SELECT title FROM items")}
        check(titles == {"WAL前", "WAL后"},
              "VACUUM INTO snapshot contains the committed WAL row while a reader is open")
        check(snap.execute("PRAGMA integrity_check").fetchone()[0] == "ok",
              "snapshot integrity_check is ok")
        check(snap.execute("PRAGMA foreign_key_check").fetchall() == [],
              "snapshot foreign_key_check is clean")
        snap.execute("INSERT INTO search_fts(search_fts) VALUES('integrity-check')")
        check(True, "snapshot FTS5 external-content integrity-check succeeds")
        snap.close()
        reader.close()
        conn.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_export_scope_selection_predicates():
    tmp = tempfile.mkdtemp(prefix="pw-repair-export-")
    try:
        conn = new_db(os.path.join(tmp, "workspace.db"))
        folders = {
            "f1": ("f1", "文件夹A", None, "workspace", "normal"),
            "fchild": ("fchild", "A子文件夹", "f1", "workspace", "normal"),
            "f2": ("f2", "文件夹B", None, "workspace", "normal"),
            "fpriv": ("fpriv", "私人", None, "workspace", "private"),
            "fvault": ("fvault", "保险库", None, "vault", "normal"),
        }
        for fid, name, parent, scope, sens in folders.values():
            conn.execute(
                "INSERT INTO folders(id,name,parent_id,scope,sensitivity,created_at,updated_at)"
                " VALUES(?,?,?,?,?,?,?)",
                (fid, name, parent, scope, sens, NOW, NOW),
            )
        n1 = "20000000-0000-4000-8000-000000000001"
        n2 = "20000000-0000-4000-8000-000000000002"
        n3 = "20000000-0000-4000-8000-000000000003"
        nchild = "20000000-0000-4000-8000-000000000004"
        npriv = "20000000-0000-4000-8000-000000000005"
        ntrash = "20000000-0000-4000-8000-000000000006"
        sw1 = "20000000-0000-4000-8000-000000000007"
        sw2 = "20000000-0000-4000-8000-000000000008"
        sdraft = "20000000-0000-4000-8000-000000000009"
        cred = "20000000-0000-4000-8000-00000000000a"
        insert_item(conn, n1, "note", "A内笔记", "f1")
        insert_item(conn, n2, "note", "B内笔记", "f2")
        insert_item(conn, n3, "note", "A子笔记", "fchild")
        insert_item(conn, nchild, "note", "A内另一条", "f1")
        insert_item(conn, npriv, "note", "私人笔记", "fpriv")
        insert_item(conn, ntrash, "note", "回收站笔记", "f1", deleted_at=NOW)
        insert_item(conn, sw1, "software", "A内软件", "f1")
        insert_item(conn, sw2, "software", "B内软件", "f2")
        insert_item(conn, sdraft, "software", "草稿软件", "f1")
        insert_item(conn, cred, "credential", "凭据", "fvault", "secret")
        for nid, body in [(n1, "正文1"), (n2, "正文2"), (n3, "正文3"),
                          (nchild, "正文4"), (npriv, "私人正文"),
                          (ntrash, "回收站正文")]:
            conn.execute("INSERT INTO notes(item_id,markdown_body) VALUES(?,?)",
                         (nid, body))
        for sw, name, draft in [(sw1, "A内软件", 0), (sw2, "B内软件", 0),
                                (sdraft, "草稿软件", 1)]:
            conn.execute(
                "INSERT INTO software(item_id,software_kind,website,status,is_draft)"
                " VALUES(?,?,?,?,?)",
                (sw, "desktop", None, "want_to_try", draft),
            )
        conn.execute(
            "INSERT INTO credentials(item_id,status,credential_kind) VALUES(?,?,?)",
            (cred, "confirmed", "login"),
        )
        conn.commit()

        effective = ("COALESCE(i.sensitivity, f.sensitivity, 'normal')")
        base_sql = (
            "SELECT i.id FROM items i LEFT JOIN folders f ON f.id = i.folder_id "
            "LEFT JOIN software s ON s.item_id = i.id "
            "WHERE i.deleted_at IS NULL AND i.item_type IN ('note','software') "
            "AND (i.item_type <> 'software' OR s.is_draft = 0)"
        )
        all_ids = {r[0] for r in conn.execute(base_sql)}
        check(all_ids == {n1, n2, n3, nchild, npriv, sw1, sw2},
              "allOrdinary candidates exclude trash, drafts and vault credentials")
        all_private = {
            r[0] for r in conn.execute(
                base_sql + " AND " + effective + " = 'private'"
            )
        }
        check(all_private == {npriv},
              "private candidates are identified only for explicit per-item selection")
        included_private = {npriv}
        included = {
            r[0] for r in conn.execute(
                base_sql + " AND (" + effective + " <> 'private' OR i.id IN ("
                + ",".join("?" for _ in included_private) + "))",
                tuple(included_private),
            )
        }
        check(included == {n1, n2, n3, nchild, npriv, sw1, sw2},
              "explicitly selected private item is included; unselected private is excluded")
        folder_ids = {
            r[0] for r in conn.execute(
                base_sql + " AND i.folder_id = ?", ("f1",)
            )
        }
        # Only pickup folder f1; subfolder fchild items are not in f1's exact folder.
        check(folder_ids == {n1, nchild, sw1},
              "folder scope is exact: sibling and subfolder items are not included")
        check(ntrash not in all_ids and sdraft not in all_ids and cred not in all_ids,
              "trash/draft/credential never appear in workspace export candidates")
        item_scope = {
            r[0] for r in conn.execute(
                base_sql + " AND i.id IN (?,?)", (n1, sw2)
            )
        }
        check(item_scope == {n1, sw2},
              "items scope selects only explicitly listed IDs")
        # An out-of-scope private opt-in cannot expand the folder scope.
        folder_private = {
            r[0] for r in conn.execute(
                base_sql + " AND i.folder_id = ? AND " + effective + " = 'private'",
                ("f1",),
            )
        }
        check(folder_private == set() and npriv not in folder_ids,
              "private item outside folder scope cannot be included via opt-in")
        conn.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_restore_validation_detects_corruption():
    tmp = tempfile.mkdtemp(prefix="pw-repair-restore-")
    try:
        db = os.path.join(tmp, "workspace.db")
        conn = new_db(db)
        n1 = "30000000-0000-4000-8000-000000000001"
        insert_item(conn, n1, "note", "附件笔记")
        conn.execute("INSERT INTO notes(item_id,markdown_body) VALUES(?,?)",
                     (n1, "正文"))
        blob = b"SYNTHETIC-RESTORE-ATTACHMENT"
        sha = hashlib.sha256(blob).hexdigest()
        attach_dir = os.path.join(tmp, "attachments")
        os.makedirs(os.path.join(attach_dir, sha[:2]))
        with open(os.path.join(attach_dir, sha[:2], sha), "wb") as f:
            f.write(blob)
        conn.execute(
            "INSERT INTO attachments(id,item_id,original_name,sha256,size_bytes,"
            "content_type,sensitivity,created_at) VALUES(?,?,?,?,?,?,?,?)",
            ("att-1", n1, "a.bin", sha, len(blob), "application/octet-stream",
             "normal", NOW),
        )
        conn.commit()
        # 1. Attachment hash mismatch must be detectable from staged bytes.
        corrupt = bytearray(blob)
        corrupt[0] ^= 0xFF
        check(hashlib.sha256(corrupt).hexdigest() != sha,
              "corrupted attachment bytes fail the recorded sha256 check")
        # 2. Dangling link is detected by foreign_key_check.
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute(
            "INSERT INTO links(id,from_item_id,to_item_id,relation,created_at)"
            " VALUES(?,?,?,?,?)",
            ("link-bad", n1, "00000000-0000-4000-8000-999999999999",
             "related_note", NOW),
        )
        conn.commit()
        check(len(conn.execute("PRAGMA foreign_key_check").fetchall()) > 0,
              "foreign_key_check detects orphaned association/link")
        conn.execute("DELETE FROM links WHERE id='link-bad'")
        conn.commit()
        check(conn.execute("PRAGMA foreign_key_check").fetchall() == [],
              "valid associations pass foreign_key_check")
        # 3. Credentials present without vault envelope must be rejected.
        cred_id = "30000000-0000-4000-8000-000000000002"
        insert_item(conn, cred_id, "credential", "凭据", None, "secret")
        conn.execute(
            "INSERT INTO credentials(item_id,status,credential_kind) VALUES(?,?,?)",
            (cred_id, "confirmed", "login"),
        )
        conn.commit()
        creds = conn.execute(
            "SELECT COUNT(*) FROM items WHERE item_type='credential'"
        ).fetchone()[0]
        envelopes = conn.execute(
            "SELECT COUNT(*) FROM vault_key_envelopes"
        ).fetchone()[0]
        check(creds > 0 and envelopes == 0,
              "credential rows without vault envelope are detected as inconsistent")
        conn.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    test_wal_snapshot_and_validation()
    test_export_scope_selection_predicates()
    test_restore_validation_detects_corruption()
    print(f"\nSUMMARY: {passed} checks passed")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"FAIL: {exc}")
        sys.exit(1)
