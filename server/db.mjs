import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openWorkspaceDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'workspace.db');
  const db = new DatabaseSync(dbPath);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS kv_store (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY,
      module TEXT NOT NULL,
      name TEXT NOT NULL,
      parent_id TEXT,
      sensitivity TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tags (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      snippet TEXT NOT NULL DEFAULT '',
      folder_id TEXT,
      sensitivity TEXT,
      source_json TEXT NOT NULL,
      favorite INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      ai_edited_at TEXT,
      ai_feature TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      deleted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_items_type_deleted ON items(type, deleted_at, updated_at DESC);

    CREATE TABLE IF NOT EXISTS item_tags (
      item_id TEXT NOT NULL,
      tag_id TEXT NOT NULL,
      PRIMARY KEY (item_id, tag_id),
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE,
      FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notes (
      item_id TEXT PRIMARY KEY,
      body_md TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS note_versions (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      version_no INTEGER NOT NULL,
      title TEXT NOT NULL,
      body_md TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'autosave',
      created_at TEXT NOT NULL,
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_note_versions_item ON note_versions(item_id, version_no DESC);

    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      name TEXT NOT NULL,
      size INTEGER NOT NULL DEFAULT 0,
      content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      storage_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_attachments_item ON attachments(item_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS software (
      item_id TEXT PRIMARY KEY,
      software_type TEXT NOT NULL DEFAULT 'desktop',
      website TEXT,
      download_url TEXT,
      platforms_json TEXT NOT NULL DEFAULT '[]',
      category TEXT,
      purpose TEXT,
      pros TEXT,
      cons TEXT,
      rating INTEGER,
      status TEXT NOT NULL DEFAULT 'want',
      notes TEXT,
      is_draft INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS credentials (
      item_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'login',
      service_name TEXT NOT NULL,
      username TEXT,
      url TEXT,
      binding_note TEXT,
      notes TEXT,
      extra_json TEXT NOT NULL DEFAULT '{}',
      software_id TEXT,
      is_draft INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS credential_secrets (
      item_id TEXT NOT NULL,
      field TEXT NOT NULL,
      iv TEXT NOT NULL,
      tag TEXT NOT NULL,
      ciphertext TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (item_id, field),
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS credential_history (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      at TEXT NOT NULL,
      fields_json TEXT NOT NULL,
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS links (
      from_id TEXT NOT NULL,
      to_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (from_id, to_id)
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'todo',
      priority TEXT NOT NULL DEFAULT 'medium',
      due_at TEXT,
      remind_at TEXT,
      repeat_rule TEXT NOT NULL DEFAULT 'none',
      source_json TEXT NOT NULL,
      linked_item_id TEXT,
      linked_item_type TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, due_at);

    CREATE TABLE IF NOT EXISTS ai_providers (
      id TEXT PRIMARY KEY,
      preset TEXT,
      provider_name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      model TEXT NOT NULL,
      models_json TEXT NOT NULL DEFAULT '[]',
      key_origin TEXT,
      key_iv TEXT,
      key_tag TEXT,
      key_ciphertext TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_logs (
      id TEXT PRIMARY KEY,
      at TEXT NOT NULL,
      provider TEXT NOT NULL,
      feature TEXT NOT NULL,
      fields_json TEXT NOT NULL DEFAULT '[]',
      outcome TEXT NOT NULL
    );
  `);

  return { db, dbPath };
}

export function getKv(db, key) {
  const row = db.prepare('SELECT value_json FROM kv_store WHERE key = ?').get(key);
  if (!row) return null;
  try {
    return JSON.parse(row.value_json);
  } catch {
    return null;
  }
}

export function setKv(db, key, value) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO kv_store(key, value_json, updated_at) VALUES(?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), now);
}

export function deleteKv(db, key) {
  db.prepare('DELETE FROM kv_store WHERE key = ?').run(key);
}
