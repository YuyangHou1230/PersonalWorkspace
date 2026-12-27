#!/usr/bin/env python3
"""Independent SQLite semantics for credential_list kind filtering/pagination.

This is an isolated SQLite regression (synthetic rows in a temporary database),
not a Rust/Tauri execution. It verifies the same WHERE predicate used for both
COUNT(*) and page SELECT, filter-before-sort/pagination, cross-page coverage,
empty pages, unset-kind compatibility and combined filters.
"""
import os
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


def main():
    tmp = tempfile.mkdtemp(prefix="pw-cred-list-")
    try:
        db = os.path.join(tmp, "workspace.db")
        conn = sqlite3.connect(db)
        with open(SCHEMA, "r", encoding="utf-8") as f:
            conn.executescript(f.read())
        # Folders (vault scope) and tags.
        for fid, name in [("fa", "工作"), ("fb", "其他")]:
            conn.execute(
                "INSERT INTO folders(id,name,parent_id,scope,sensitivity,created_at,updated_at)"
                " VALUES(?,?,?,?,?,?,?)",
                (fid, name, None, "vault", "normal", NOW, NOW),
            )
        for tid, name in [("ta", "常用"), ("tb", "备用")]:
            conn.execute(
                "INSERT INTO tags(id,name,scope,created_at) VALUES(?,?,?,?)",
                (tid, name, "vault", NOW),
            )

        fixtures = [
            # id, title, kind, favorite, folder, tags, status
            ("l1", "登录一", "login", 1, "fa", ["ta"], "confirmed"),
            ("l2", "登录二", "login", 1, "fa", ["ta"], "confirmed"),
            ("l3", "登录三", "login", 0, "fa", ["ta"], "confirmed"),
            ("l4", "登录四", "login", 1, "fb", ["tb"], "confirmed"),
            ("l5", "登录草稿", "login", 0, "fa", ["tb"], "draft_pending_completion"),
            ("a1", "API一", "api_key", 1, "fa", ["ta"], "confirmed"),
            ("a2", "API二", "api_key", 0, "fb", ["tb"], "confirmed"),
            ("s1", "服务器一", "server", 1, "fa", ["ta"], "confirmed"),
            ("li1", "许可证一", "license", 0, "fa", ["ta"], "confirmed"),
            ("sn1", "安全笔记一", "secure_note", 1, "fb", ["ta"], "confirmed"),
            ("o1", "其他一", "other", 0, "fa", ["tb"], "confirmed"),
        ]
        # Make non-login items newer so a naive "fetch first page then local
        # filter" would miss login rows; backend SQL must filter before LIMIT.
        for idx, (iid, title, kind, fav, folder, tags, status) in enumerate(fixtures):
            updated = f"2026-12-16T00:00:{idx:02d}.000Z"
            conn.execute(
                "INSERT INTO items(id,item_type,title,folder_id,sensitivity,source_kind,"
                "favorite,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (iid, "credential", title, folder, "secret", "user", fav, NOW, updated),
            )
            conn.execute(
                "INSERT INTO credentials(item_id,status,credential_kind,login_url,username,"
                "private_notes,created_via) VALUES(?,?,?,?,?,?,?)",
                (iid, status, kind, "https://example.invalid", "demo-user", "", "user"),
            )
            for tag in tags:
                conn.execute(
                    "INSERT INTO item_tags(item_id,tag_id) VALUES(?,?)", (iid, tag)
                )
        conn.commit()

        def query(folder=None, tag=None, status=None, kind=None, favorite=None,
                  limit=200, offset=0):
            where = "i.item_type = 'credential' AND i.deleted_at IS NULL"
            args = []
            if folder is not None:
                where += " AND i.folder_id = ?"
                args.append(folder)
            if tag is not None:
                where += (" AND EXISTS (SELECT 1 FROM item_tags it"
                          " WHERE it.item_id = i.id AND it.tag_id = ?)")
                args.append(tag)
            if status is not None:
                where += " AND c.status = ?"
                args.append(status)
            if kind is not None:
                where += " AND c.credential_kind = ?"
                args.append(kind)
            if favorite is not None:
                where += " AND i.favorite = ?"
                args.append(1 if favorite else 0)
            total = conn.execute(
                "SELECT COUNT(*) FROM items i JOIN credentials c ON c.item_id = i.id"
                f" WHERE {where}", args
            ).fetchone()[0]
            rows = conn.execute(
                "SELECT i.id FROM items i JOIN credentials c ON c.item_id = i.id"
                f" WHERE {where} ORDER BY i.updated_at DESC, i.id DESC LIMIT ? OFFSET ?",
                args + [limit, offset],
            ).fetchall()
            return total, [r[0] for r in rows]

        # 1. Unset kind remains compatible: all 11 mixed-kind credentials.
        total_all, all_ids = query(limit=200)
        check(total_all == 11 and len(all_ids) == 11,
              "unset kind returns all mixed-kind credentials (compatible)")
        first_two_all, first_two_ids = query(limit=2, offset=0)
        check(first_two_all == 11 and first_two_ids == all_ids[:2],
              "unfiltered pagination keeps total 11 and respects ordering")

        # 2. Kind filter total and cross-page coverage (5 login including draft).
        full_total, full_ids = query(kind="login")
        check(full_total == 5 and len(full_ids) == 5,
              "kind=login total is 5 (includes draft login when status unset)")
        paged = []
        for offset, expected_len in [(0, 2), (2, 2), (4, 1)]:
            t, page = query(kind="login", limit=2, offset=offset)
            check(t == 5 and len(page) == expected_len,
                  f"kind=login page offset={offset} has total 5 and {expected_len} rows")
            paged.extend(page)
        check(paged == full_ids and len(set(paged)) == 5,
              "cross-page kind=login hits cover all 5 rows once in order")
        t, empty_page = query(kind="login", limit=2, offset=6)
        check(t == 5 and empty_page == [],
              "empty page beyond filtered total keeps total 5 and no rows")

        # 3. Combined filter: kind+favorite+folder+tag+status.
        comb_total, comb_ids = query(folder="fa", tag="ta", status="confirmed",
                                     kind="login", favorite=True, limit=10)
        check(comb_total == 2 and set(comb_ids) == {"l1", "l2"},
              "combined kind+favorite+folder+tag+status returns exactly l1,l2")
        t0, p0 = query(folder="fa", tag="ta", status="confirmed", kind="login",
                       favorite=True, limit=1, offset=0)
        t1, p1 = query(folder="fa", tag="ta", status="confirmed", kind="login",
                       favorite=True, limit=1, offset=1)
        t2, p2 = query(folder="fa", tag="ta", status="confirmed", kind="login",
                       favorite=True, limit=1, offset=2)
        check(t0 == t1 == t2 == 2 and p2 == [] and sorted(p0 + p1) == ["l1", "l2"],
              "combined filter pagination uses filtered total and empty third page")

        # 4. Status interplay with kind.
        conf_total, conf_ids = query(folder="fa", status="confirmed", kind="login")
        check(conf_total == 3 and "l5" not in conf_ids,
              "status=confirmed with kind=login excludes draft login l5")
        draft_total, draft_ids = query(folder="fa", tag="tb", status="draft_pending_completion",
                                       kind="login", favorite=False)
        check(draft_total == 1 and draft_ids == ["l5"],
              "draft status + kind + favorite/folder/tag finds only l5")
        api_total, api_ids = query(folder="fa", tag="ta", status="confirmed",
                                   kind="api_key", favorite=True)
        check(api_total == 1 and api_ids == ["a1"],
              "api_key + favorite/folder/tag/confirmed resolves to a1")

        # 5. Empty combination.
        empty_total, empty_ids = query(folder="fa", tag="ta", status="confirmed",
                                       kind="api_key", favorite=False)
        check(empty_total == 0 and empty_ids == [],
              "empty combination returns total 0 and empty items")
        print("INFO: locked-vault behavior is enforced by service require_unlocked (Rust test, not SQL)")
        conn.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"\nSUMMARY: {passed} checks passed")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"FAIL: {exc}")
        sys.exit(1)
