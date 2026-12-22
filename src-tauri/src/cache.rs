//! Disposable per-user cache. Failures must never prevent an online lookup.
use rusqlite::{Connection, params};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

pub type Key = [u8; 32];
pub fn key(scope: &[u8], resource: &str) -> Key {
    Sha256::new()
        .chain_update(Sha256::digest(scope))
        .chain_update(resource)
        .finalize()
        .into()
}
pub const MATCH_AGE: Duration = Duration::from_secs(90 * 86400);

#[derive(Clone, Default)]
pub struct Cache(Option<Arc<Mutex<Connection>>>);

impl Cache {
    pub fn open(dir: &Path) -> Self {
        let open = || -> Option<Connection> {
            std::fs::create_dir_all(dir).ok()?;
            let db = Connection::open(dir.join("cache-v1.sqlite")).ok()?;
            db.busy_timeout(Duration::from_millis(100)).ok()?;
            db.execute_batch(
                "PRAGMA page_size=4096;
                PRAGMA max_page_count=64000;
                PRAGMA synchronous=NORMAL;
                CREATE TABLE IF NOT EXISTS responses (
                  id BLOB PRIMARY KEY, expires INTEGER NOT NULL, payload BLOB NOT NULL
                ) WITHOUT ROWID;
                CREATE INDEX IF NOT EXISTS expiry ON responses(expires);
                DELETE FROM responses WHERE expires<=unixepoch();",
            )
            .ok()?;
            Some(db)
        };
        Self(open().map(|db| Arc::new(Mutex::new(db))))
    }

    pub async fn read(&self, id: Key) -> Option<Value> {
        let _timer = crate::metrics::DISK.start();
        let conn = self.0.clone()?;
        tokio::task::spawn_blocking(move || {
            let bytes: Vec<u8> = conn
                .lock()
                .ok()?
                .query_row(
                    "SELECT payload FROM responses WHERE id=? AND expires>unixepoch()",
                    [id],
                    |row| row.get(0),
                )
                .ok()?;
            let plain = crate::riot::crypt(&bytes, false).ok()?;
            let value = serde_json::from_slice(&plain).ok()?;
            crate::metrics::DISK.hit();
            Some(value)
        })
        .await
        .ok()
        .flatten()
    }

    pub async fn save(&self, id: Key, data: Value, ttl: Duration) {
        let Some(conn) = self.0.clone() else { return };
        let _ = tokio::task::spawn_blocking(move || {
            let bytes = crate::riot::crypt(&serde_json::to_vec(&data).ok()?, true).ok()?;
            let db = conn.lock().ok()?;
            let pages: i64 = db.query_row(
                "SELECT page_count-freelist_count FROM pragma_page_count, pragma_freelist_count",
                [], |row| row.get(0),
            ).ok()?;
            if pages > 60_000 {
                db.execute(
                    "DELETE FROM responses WHERE id IN
                     (SELECT id FROM responses ORDER BY expires LIMIT 512)",
                    [],
                )
                .ok()?;
            }
            db.execute(
                "INSERT OR REPLACE INTO responses VALUES (?,unixepoch()+?,?)",
                params![id, ttl.as_secs() as i64, bytes.as_slice()],
            )
            .ok()
        })
        .await;
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn encrypted_cache_survives_restart_and_expires() {
        tauri::async_runtime::block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let id = key(b"first", "match");
            let value = serde_json::json!({"player":"Private fixture"});
            let db = Cache::open(dir.path());
            db.save(id, value.clone(), MATCH_AGE).await;
            drop(db);
            let db = Cache::open(dir.path());
            assert_eq!(db.read(id).await, Some(value.clone()));
            assert!(db.read(key(b"second", "match")).await.is_none());
            db.save(id, value, Duration::ZERO).await;
            assert!(db.read(id).await.is_none());
        });
    }
}
