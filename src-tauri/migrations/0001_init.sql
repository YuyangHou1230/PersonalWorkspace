-- Personal Workspace schema v1
-- All timestamps are UTC RFC3339 strings with millisecond precision.

CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
);

CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
    scope TEXT NOT NULL CHECK (scope IN ('workspace', 'vault')),
    sensitivity TEXT NOT NULL CHECK (sensitivity IN ('normal', 'private')),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (length(trim(name)) BETWEEN 1 AND 100)
);
CREATE UNIQUE INDEX idx_folders_parent_name
    ON folders(scope, IFNULL(parent_id, ''), name COLLATE NOCASE);
CREATE INDEX idx_folders_parent ON folders(parent_id);

CREATE TABLE items (
    id TEXT PRIMARY KEY,
    item_type TEXT NOT NULL CHECK (item_type IN ('note', 'software', 'credential')),
    title TEXT NOT NULL,
    folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
    sensitivity TEXT CHECK (sensitivity IN ('normal', 'private', 'secret')),
    source_kind TEXT NOT NULL CHECK (source_kind IN ('user', 'mcp', 'ai', 'import', 'system')),
    source_connection_id TEXT,
    ai_modified INTEGER NOT NULL DEFAULT 0 CHECK (ai_modified IN (0, 1)),
    favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1)),
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
    archived_at TEXT,
    deleted_at TEXT,
    trash_folder_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    schema_version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_items_type_deleted ON items(item_type, deleted_at, updated_at DESC);
CREATE INDEX idx_items_folder ON items(folder_id, deleted_at);
CREATE INDEX idx_items_deleted ON items(deleted_at);

CREATE TABLE notes (
    item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    markdown_body TEXT NOT NULL DEFAULT ''
);

CREATE TABLE note_versions (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    version_no INTEGER NOT NULL CHECK (version_no >= 1),
    title TEXT NOT NULL,
    markdown_body TEXT NOT NULL,
    cause TEXT NOT NULL CHECK (cause IN ('create', 'autosave', 'manual', 'restore', 'ai_applied', 'mcp_append')),
    source_connection_id TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (item_id, version_no)
);
CREATE INDEX idx_note_versions_item ON note_versions(item_id, version_no DESC);

CREATE TABLE software (
    item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    software_kind TEXT NOT NULL CHECK (software_kind IN ('desktop', 'web_service', 'browser_extension', 'ai_tool')),
    website TEXT,
    download_url TEXT,
    platforms_json TEXT NOT NULL DEFAULT '[]',
    category TEXT,
    status TEXT NOT NULL DEFAULT 'want_to_try' CHECK (status IN ('want_to_try', 'using', 'deprecated')),
    rating INTEGER CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
    purpose TEXT NOT NULL DEFAULT '',
    pros TEXT NOT NULL DEFAULT '',
    cons TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    is_draft INTEGER NOT NULL DEFAULT 0 CHECK (is_draft IN (0, 1)),
    last_verified_at TEXT
);
CREATE INDEX idx_software_status ON software(status);
CREATE INDEX idx_software_kind ON software(software_kind);

CREATE TABLE credentials (
    item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('draft_pending_completion', 'confirmed')),
    credential_kind TEXT NOT NULL DEFAULT 'login' CHECK (credential_kind IN ('login', 'api_key', 'server', 'license', 'secure_note', 'other')),
    login_url TEXT,
    username TEXT,
    email TEXT,
    private_notes TEXT NOT NULL DEFAULT '',
    created_via TEXT NOT NULL DEFAULT 'user' CHECK (created_via IN ('user', 'mcp', 'ai')),
    created_connection_id TEXT,
    confirmed_at TEXT
);
CREATE INDEX idx_credentials_status ON credentials(status);

CREATE TABLE credential_secret_fields (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    field_key TEXT NOT NULL,
    label TEXT NOT NULL,
    field_type TEXT NOT NULL CHECK (field_type IN ('password', 'totp_secret', 'recovery_codes', 'api_key', 'license_key', 'custom')),
    sort_order INTEGER NOT NULL DEFAULT 0,
    ciphertext BLOB NOT NULL,
    nonce BLOB NOT NULL,
    key_version INTEGER NOT NULL DEFAULT 1,
    object_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (item_id, field_key)
);
CREATE INDEX idx_credential_fields_item ON credential_secret_fields(item_id);

CREATE TABLE credential_change_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('created', 'metadata_updated', 'secrets_updated', 'draft_completed')),
    field_keys_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX idx_credential_change_item ON credential_change_log(item_id, at DESC);

CREATE TABLE vault_key_envelopes (
    vault_id TEXT PRIMARY KEY,
    envelope_version INTEGER NOT NULL DEFAULT 1 CHECK (envelope_version >= 1),
    kdf_algorithm TEXT NOT NULL CHECK (kdf_algorithm = 'argon2id'),
    kdf_salt BLOB NOT NULL,
    kdf_memory_kib INTEGER NOT NULL,
    kdf_iterations INTEGER NOT NULL,
    kdf_parallelism INTEGER NOT NULL,
    kdf_output_len INTEGER NOT NULL,
    wrap_algorithm TEXT NOT NULL CHECK (wrap_algorithm = 'xchacha20poly1305'),
    wrapped_dek BLOB NOT NULL,
    wrap_nonce BLOB NOT NULL,
    backup_kdf_salt BLOB NOT NULL,
    backup_kdf_memory_kib INTEGER NOT NULL,
    backup_kdf_iterations INTEGER NOT NULL,
    backup_kdf_parallelism INTEGER NOT NULL,
    backup_kdf_output_len INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    rotated_at TEXT
);

CREATE TABLE tags (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('workspace', 'vault')),
    created_at TEXT NOT NULL,
    CHECK (length(trim(name)) BETWEEN 1 AND 50)
);
CREATE UNIQUE INDEX idx_tags_scope_name ON tags(scope, name COLLATE NOCASE);

CREATE TABLE item_tags (
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (item_id, tag_id)
);
CREATE INDEX idx_item_tags_tag ON item_tags(tag_id);

CREATE TABLE links (
    id TEXT PRIMARY KEY,
    from_item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    to_item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    relation TEXT NOT NULL CHECK (relation IN ('related_note', 'related_software', 'related_credential')),
    created_at TEXT NOT NULL,
    UNIQUE (from_item_id, to_item_id, relation),
    CHECK (from_item_id <> to_item_id)
);
CREATE INDEX idx_links_from ON links(from_item_id);
CREATE INDEX idx_links_to ON links(to_item_id);

CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    original_name TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    content_type TEXT NOT NULL,
    sensitivity TEXT NOT NULL CHECK (sensitivity IN ('normal', 'private')),
    created_at TEXT NOT NULL
);
CREATE INDEX idx_attachments_item ON attachments(item_id);
CREATE INDEX idx_attachments_sha ON attachments(sha256);

CREATE TABLE search_index_documents (
    doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL UNIQUE REFERENCES items(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    extra TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '',
    folder TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_search_docs_item ON search_index_documents(item_id);

CREATE VIRTUAL TABLE search_fts USING fts5(
    title,
    body,
    extra,
    tags,
    folder,
    content='search_index_documents',
    content_rowid='doc_id',
    tokenize='trigram'
);

CREATE TRIGGER search_index_ai AFTER INSERT ON search_index_documents BEGIN
    INSERT INTO search_fts(rowid, title, body, extra, tags, folder)
    VALUES (new.doc_id, new.title, new.body, new.extra, new.tags, new.folder);
END;

CREATE TRIGGER search_index_ad AFTER DELETE ON search_index_documents BEGIN
    INSERT INTO search_fts(search_fts, rowid, title, body, extra, tags, folder)
    VALUES ('delete', old.doc_id, old.title, old.body, old.extra, old.tags, old.folder);
END;

CREATE TRIGGER search_index_au AFTER UPDATE ON search_index_documents BEGIN
    INSERT INTO search_fts(search_fts, rowid, title, body, extra, tags, folder)
    VALUES ('delete', old.doc_id, old.title, old.body, old.extra, old.tags, old.folder);
    INSERT INTO search_fts(rowid, title, body, extra, tags, folder)
    VALUES (new.doc_id, new.title, new.body, new.extra, new.tags, new.folder);
END;

CREATE TABLE agent_connections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    token_prefix TEXT NOT NULL,
    scopes_json TEXT NOT NULL,
    folder_ids_json TEXT NOT NULL,
    allow_private INTEGER NOT NULL DEFAULT 0 CHECK (allow_private IN (0, 1)),
    expires_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL,
    last_used_at TEXT
);

CREATE TABLE mcp_idempotency (
    connection_id TEXT NOT NULL REFERENCES agent_connections(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    response_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (connection_id, request_id)
);
CREATE INDEX idx_mcp_idem_expires ON mcp_idempotency(expires_at);

CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    actor_kind TEXT NOT NULL CHECK (actor_kind IN ('mcp', 'user', 'system')),
    connection_id TEXT,
    tool TEXT NOT NULL,
    item_id TEXT,
    result_class TEXT NOT NULL,
    permission_result TEXT NOT NULL CHECK (permission_result IN ('allowed', 'denied', 'not_applicable')),
    detail_code TEXT
);
CREATE INDEX idx_audit_at ON audit_log(at DESC);
CREATE INDEX idx_audit_conn ON audit_log(connection_id, at DESC);

CREATE TABLE ai_request_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    purpose TEXT NOT NULL,
    field_names_json TEXT NOT NULL DEFAULT '[]',
    result_class TEXT NOT NULL,
    item_id TEXT
);
CREATE INDEX idx_ai_log_at ON ai_request_log(at DESC);

CREATE TABLE backups (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('scheduled', 'manual', 'pre_migration', 'post_password_change')),
    status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
    schema_version INTEGER NOT NULL,
    file_name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL DEFAULT '',
    verification_result TEXT,
    error_code TEXT
);
CREATE INDEX idx_backups_created ON backups(created_at DESC);

CREATE TABLE capture_drafts (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    content_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
