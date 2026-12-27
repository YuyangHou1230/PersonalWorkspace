#!/usr/bin/env python3
"""Static SQL string validation against the migrated in-memory schema.

Extracts SQL-looking Rust string literals (skipping format! templates containing `{}`),
binds NULL placeholders and executes each inside a rolled-back savepoint. Catches
misspelled table/column names and SQL syntax errors without needing a Rust toolchain.
Constraint errors caused by synthetic NULL binds are ignored.
"""
import os
import re
import sqlite3
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
SCHEMA = os.path.join(ROOT, "migrations", "0001_init.sql")


def main():
    conn = sqlite3.connect(":memory:")
    conn.execute("PRAGMA foreign_keys=ON")
    with open(SCHEMA, "r", encoding="utf-8") as f:
        conn.executescript(f.read())
    literal = re.compile(r'"(?:\\.|[^"\\])*"', re.S)
    checked = 0
    errors = []
    for base, _, files in os.walk(SRC):
        for name in files:
            if not name.endswith(".rs"):
                continue
            path = os.path.join(base, name)
            text = open(path, "r", encoding="utf-8").read()
            for match in literal.finditer(text):
                raw = match.group(0)[1:-1]
                sql = (
                    raw.replace('\\"', '"')
                    .replace("\\n", "\n")
                    .replace("\\t", "\t")
                    .replace("\\\\", "\\")
                    .strip()
                )
                if not re.match(r"^(SELECT|INSERT|UPDATE|DELETE|WITH|PRAGMA)\b", sql, re.I):
                    continue
                if "{" in sql and "}" in sql:
                    continue
                numbered = [int(x) for x in re.findall(r"\?(\d+)", sql)]
                anonymous = len(re.findall(r"\?(?!\d)", sql))
                bind_count = max(numbered) if numbered else anonymous
                checked += 1
                try:
                    conn.execute("SAVEPOINT s")
                    try:
                        conn.execute(sql, [None] * bind_count).fetchall()
                    finally:
                        conn.execute("ROLLBACK TO s")
                        conn.execute("RELEASE s")
                except sqlite3.Error as exc:
                    msg = str(exc)
                    if any(
                        token in msg.lower()
                        for token in (
                            "constraint failed",
                            "foreign key",
                            "unique",
                            "not null",
                            "check",
                            "one statement at a time",
                            "datatype mismatch",
                        )
                    ):
                        continue
                    line = text[: match.start()].count("\n") + 1
                    errors.append((name, line, msg, sql[:70].replace("\n", " ")))
    print(f"SQL literals checked: {checked}")
    for err in errors[:30]:
        print("ERR", err)
    print(f"SQL syntax/schema errors: {len(errors)}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
