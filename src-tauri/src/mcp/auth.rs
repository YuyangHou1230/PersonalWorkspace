use crate::domain::*;
use crate::dto::McpConnectionDto;
use crate::error::ApiResult;
use crate::repo;
use crate::security::sha256_hex;
use rusqlite::{params, Connection, OptionalExtension};

#[derive(Debug, Clone)]
pub struct ConnectionAuth {
    pub id: String,
    pub name: String,
    pub token_prefix: String,
    pub scopes: Vec<McpScope>,
    pub folder_ids: Vec<String>,
    pub allow_private: bool,
    pub expires_at: Option<String>,
    pub revoked_at: Option<String>,
    pub created_at: String,
    pub last_used_at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthFailure {
    InvalidToken,
    Revoked,
    Expired,
}

fn row_to_connection(row: &rusqlite::Row<'_>) -> rusqlite::Result<ConnectionAuth> {
    let scopes_json: String = row.get(3)?;
    let folder_ids_json: String = row.get(4)?;
    let scopes: Vec<McpScope> = serde_json::from_str::<Vec<String>>(&scopes_json)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|s| McpScope::parse(&s))
        .collect();
    let folder_ids: Vec<String> = serde_json::from_str(&folder_ids_json).unwrap_or_default();
    Ok(ConnectionAuth {
        id: row.get(0)?,
        name: row.get(1)?,
        token_prefix: row.get(2)?,
        scopes,
        folder_ids,
        allow_private: row.get::<_, i64>(5)? != 0,
        expires_at: row.get(6)?,
        revoked_at: row.get(7)?,
        created_at: row.get(8)?,
        last_used_at: row.get(9)?,
    })
}

const CONN_COLUMNS: &str = "id, name, token_prefix, scopes_json, folder_ids_json, allow_private, \
expires_at, revoked_at, created_at, last_used_at";

pub fn get_connection(conn: &Connection, id: &str) -> ApiResult<Option<ConnectionAuth>> {
    let sql = format!("SELECT {} FROM agent_connections WHERE id = ?1", CONN_COLUMNS);
    Ok(conn.query_row(&sql, params![id], row_to_connection).optional()?)
}

pub fn list_connections(conn: &Connection) -> ApiResult<Vec<ConnectionAuth>> {
    let sql = format!(
        "SELECT {} FROM agent_connections ORDER BY created_at DESC, id DESC",
        CONN_COLUMNS
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], row_to_connection)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn auth_connection(conn: &Connection, token: &str) -> ApiResult<Result<ConnectionAuth, AuthFailure>> {
    if token.is_empty() || token.len() > 256 {
        return Ok(Err(AuthFailure::InvalidToken));
    }
    let hash = sha256_hex(token.as_bytes());
    let sql = format!(
        "SELECT {} FROM agent_connections WHERE token_hash = ?1",
        CONN_COLUMNS
    );
    let found = conn
        .query_row(&sql, params![hash], row_to_connection)
        .optional()?;
    let Some(auth) = found else {
        return Ok(Err(AuthFailure::InvalidToken));
    };
    if auth.revoked_at.is_some() {
        return Ok(Err(AuthFailure::Revoked));
    }
    if let Some(expires_at) = auth.expires_at.as_deref() {
        if expires_at <= now_iso().as_str() {
            return Ok(Err(AuthFailure::Expired));
        }
    }
    Ok(Ok(auth))
}

impl ConnectionAuth {
    pub fn has_scope(&self, scope: McpScope) -> bool {
        self.scopes.contains(&scope)
    }

    pub fn status(&self) -> McpConnectionStatus {
        if self.revoked_at.is_some() {
            McpConnectionStatus::Revoked
        } else if let Some(expires_at) = self.expires_at.as_deref() {
            if expires_at <= now_iso().as_str() {
                McpConnectionStatus::Expired
            } else {
                McpConnectionStatus::Active
            }
        } else {
            McpConnectionStatus::Active
        }
    }

    pub fn to_dto(&self) -> McpConnectionDto {
        McpConnectionDto {
            id: self.id.clone(),
            name: self.name.clone(),
            token_prefix: self.token_prefix.clone(),
            scopes: self.scopes.clone(),
            folder_ids: self.folder_ids.clone(),
            allow_private: self.allow_private,
            expires_at: self.expires_at.clone(),
            revoked_at: self.revoked_at.clone(),
            created_at: self.created_at.clone(),
            last_used_at: self.last_used_at.clone(),
            status: self.status(),
        }
    }

    /// All folders granted to this connection, including descendants.
    pub fn allowed_folder_ids(&self, conn: &Connection) -> ApiResult<Vec<String>> {
        let mut allowed: Vec<String> = Vec::new();
        for root in &self.folder_ids {
            let mut stmt = conn.prepare(
                "WITH RECURSIVE sub(id) AS (
                    SELECT id FROM folders WHERE id = ?1
                    UNION ALL SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
                 )
                 SELECT id FROM sub",
            )?;
            let rows = stmt.query_map(params![root], |row| row.get::<_, String>(0))?;
            for row in rows {
                let id = row?;
                if !allowed.contains(&id) {
                    allowed.push(id);
                }
            }
        }
        Ok(allowed)
    }

    pub fn folder_allowed(&self, conn: &Connection, folder_id: Option<&str>) -> ApiResult<bool> {
        let Some(folder_id) = folder_id else {
            return Ok(false);
        };
        let allowed = self.allowed_folder_ids(conn)?;
        Ok(allowed.contains(&folder_id.to_string()))
    }
}

pub fn token_hash(token: &str) -> String {
    sha256_hex(token.as_bytes())
}

pub fn update_last_used(conn: &Connection, connection_id: &str) -> ApiResult<()> {
    conn.execute(
        "UPDATE agent_connections SET last_used_at = ?1 WHERE id = ?2",
        params![now_iso(), connection_id],
    )?;
    Ok(())
}

pub fn _ensure_repo_used() {
    let _ = repo::folder_exists;
}
