use crate::domain::now_iso;
use crate::error::{ApiError, ApiResult};
use crate::security::sha256_hex;
use rusqlite::{params, Connection, TransactionBehavior};
use std::path::{Path, PathBuf};

pub const CURRENT_SCHEMA_VERSION: i64 = 1;

#[derive(Debug, Clone)]
pub struct WorkspacePaths {
    pub root: PathBuf,
    pub db_path: PathBuf,
    pub attachments_dir: PathBuf,
    pub attachments_tmp_dir: PathBuf,
    pub backups_dir: PathBuf,
    pub pre_migration_dir: PathBuf,
    pub restore_staging_dir: PathBuf,
    pub secrets_dir: PathBuf,
}

impl WorkspacePaths {
    pub fn new(data_dir: &Path) -> Self {
        let root = data_dir.join("workspace");
        let attachments_dir = root.join("attachments");
        Self {
            db_path: root.join("workspace.db"),
            attachments_tmp_dir: attachments_dir.join(".tmp"),
            attachments_dir,
            backups_dir: root.join("backups"),
            pre_migration_dir: root.join("backups").join("pre-migration"),
            restore_staging_dir: root.join("restore-staging"),
            secrets_dir: data_dir.join("secrets"),
            root,
        }
    }

    pub fn ensure_dirs(&self) -> ApiResult<()> {
        for dir in [
            &self.root,
            &self.attachments_dir,
            &self.attachments_tmp_dir,
            &self.backups_dir,
            &self.pre_migration_dir,
            &self.restore_staging_dir,
            &self.secrets_dir,
        ] {
            std::fs::create_dir_all(dir)?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

pub const MIGRATIONS: &[Migration] = &[Migration {
    version: 1,
    name: "0001_init",
    sql: include_str!("../migrations/0001_init.sql"),
}];

#[derive(Debug, Clone, Default)]
pub struct MigrationInfo {
    pub current_schema_version: i64,
    pub applied_this_launch: i64,
    pub pre_migration_snapshot_path: Option<String>,
}

fn open_connection(db_path: &Path) -> ApiResult<Connection> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let conn = Connection::open(db_path)?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA synchronous=NORMAL;
         PRAGMA foreign_keys=ON;
         PRAGMA busy_timeout=5000;
         PRAGMA wal_autocheckpoint=1000;
         PRAGMA trusted_schema=OFF;",
    )?;
    Ok(conn)
}

fn user_version(conn: &Connection) -> ApiResult<i64> {
    let v: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    Ok(v)
}

fn integrity_ok(db_path: &Path) -> bool {
    let Ok(conn) = Connection::open(db_path) else {
        return false;
    };
    let ok: Result<String, _> = conn.query_row("PRAGMA integrity_check", [], |row| row.get(0));
    matches!(ok, Ok(ref s) if s == "ok")
}

fn table_count(conn: &Connection) -> ApiResult<i64> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        [],
        |row| row.get(0),
    )?;
    Ok(count)
}

fn create_snapshot(conn: &Connection, paths: &WorkspacePaths, from_version: i64) -> ApiResult<PathBuf> {
    std::fs::create_dir_all(&paths.pre_migration_dir)?;
    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
    let file_name = format!("pre-migration-v{}-{}.db", from_version, stamp);
    let snapshot_path = paths.pre_migration_dir.join(&file_name);
    if snapshot_path.exists() {
        std::fs::remove_file(&snapshot_path)
            .map_err(|_| ApiError::from_code("MIGRATION_BACKUP_FAILED"))?;
    }
    let snapshot_str = snapshot_path
        .to_str()
        .ok_or_else(|| ApiError::from_code("MIGRATION_BACKUP_FAILED"))?
        .to_string();
    // VACUUM INTO is a consistent snapshot including committed WAL pages even if
    // another reader prevents a truncating checkpoint.
    conn.execute("VACUUM INTO ?1", rusqlite::params![snapshot_str])
        .map_err(|_| ApiError::from_code("MIGRATION_BACKUP_FAILED"))?;
    if !integrity_ok(&snapshot_path) {
        let _ = std::fs::remove_file(&snapshot_path);
        return Err(ApiError::from_code("MIGRATION_BACKUP_FAILED"));
    }
    let data = std::fs::read(&snapshot_path)
        .map_err(|_| ApiError::from_code("MIGRATION_BACKUP_FAILED"))?;
    let hash_path = snapshot_path.with_extension("db.sha256");
    std::fs::write(&hash_path, sha256_hex(&data))
        .map_err(|_| ApiError::from_code("MIGRATION_BACKUP_FAILED"))?;
    Ok(snapshot_path)
}

fn restore_snapshot(paths: &WorkspacePaths, snapshot_path: &Path) -> bool {
    let wal = PathBuf::from(format!("{}-wal", paths.db_path.to_string_lossy()));
    let shm = PathBuf::from(format!("{}-shm", paths.db_path.to_string_lossy()));
    let _ = std::fs::remove_file(&wal);
    let _ = std::fs::remove_file(&shm);
    if std::fs::copy(snapshot_path, &paths.db_path).is_err() {
        return false;
    }
    integrity_ok(&paths.db_path)
}

fn prune_snapshots(dir: &Path) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<PathBuf> = read_dir
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.starts_with("pre-migration-") && n.ends_with(".db"))
                .unwrap_or(false)
        })
        .collect();
    files.sort();
    if files.len() > 3 {
        for old in &files[..files.len() - 3] {
            let _ = std::fs::remove_file(old);
            let hash = old.with_extension("db.sha256");
            let _ = std::fs::remove_file(hash);
        }
    }
}

pub fn open_and_migrate(paths: &WorkspacePaths) -> ApiResult<(Connection, MigrationInfo)> {
    open_and_migrate_with(paths, MIGRATIONS)
}

pub fn open_and_migrate_with(
    paths: &WorkspacePaths,
    migrations: &[Migration],
) -> ApiResult<(Connection, MigrationInfo)> {
    paths.ensure_dirs()?;
    let mut conn = open_connection(&paths.db_path)?;
    let from_version = user_version(&conn).unwrap_or(0);
    let target_version = migrations.iter().map(|m| m.version).max().unwrap_or(0);

    if from_version > target_version {
        return Err(ApiError::new(
            "MIGRATION_FAILED",
            "数据库版本高于当前应用支持的版本，已停止打开",
            false,
        ));
    }

    let mut info = MigrationInfo {
        current_schema_version: from_version,
        applied_this_launch: 0,
        pre_migration_snapshot_path: None,
    };

    if from_version == target_version {
        return Ok((conn, info));
    }

    // Any schema upgrade requires a verified local pre-migration snapshot.
    let snapshot_path = create_snapshot(&conn, paths, from_version)?;
    info.pre_migration_snapshot_path = Some(snapshot_path.to_string_lossy().to_string());

    let result: ApiResult<()> = (|| {
        for migration in migrations.iter().filter(|m| m.version > from_version) {
            let checksum = sha256_hex(migration.sql.as_bytes());
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute_batch(migration.sql)?;
            tx.execute(
                "INSERT OR REPLACE INTO schema_migrations(version, name, checksum, applied_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    migration.version,
                    migration.name,
                    checksum,
                    now_iso()
                ],
            )?;
            tx.pragma_update(None, "user_version", migration.version)?;
            tx.commit()?;
            info.applied_this_launch += 1;
        }
        Ok(())
    })();

    match result {
        Ok(()) => {
            info.current_schema_version = target_version;
            prune_snapshots(&paths.pre_migration_dir);
            Ok((conn, info))
        }
        Err(_) => {
            drop(conn);
            let _ = restore_snapshot(paths, &snapshot_path);
            let file_name = snapshot_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("pre-migration snapshot");
            Err(ApiError::new(
                "MIGRATION_FAILED",
                format!("数据库升级失败，已恢复迁移前快照（{file_name}）"),
                false,
            ))
        }
    }
}

pub fn count_table(conn: &Connection, table: &str) -> i64 {
    let sql = format!("SELECT COUNT(*) FROM {}", table);
    conn.query_row(&sql, [], |row| row.get(0)).unwrap_or(0)
}

pub fn read_meta_int(conn: &Connection) -> ApiResult<i64> {
    user_version(conn)
}
