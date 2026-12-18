use reqwest::Response;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_BYTES: u64 = 512 * 1024;

pub(super) struct PreparationLog {
    path: PathBuf,
    enabled: bool,
    last: BTreeMap<&'static str, Value>,
}

impl PreparationLog {
    pub(super) fn new(path: PathBuf) -> Self {
        Self {
            path,
            enabled: false,
            last: BTreeMap::new(),
        }
    }

    pub(super) fn enabled(&self) -> bool {
        self.enabled
    }

    pub(super) fn set_enabled(&mut self, enabled: bool) {
        if enabled == self.enabled {
            return;
        }
        if enabled {
            self.enabled = true;
            self.record("logging", json!({"enabled": true}));
        } else {
            self.record("logging", json!({"enabled": false}));
            self.enabled = false;
            self.last.clear();
        }
    }

    pub(super) fn phase(&mut self, phase: &str) {
        if self.enabled {
            let data = json!({"phase": phase});
            if self.last.get("gameflow") != Some(&data) {
                self.last
                    .retain(|event, _| matches!(*event, "logging" | "settings"));
                self.record("gameflow", data);
            }
        }
    }

    pub(super) fn http(
        &mut self,
        event: &'static str,
        context: Value,
        response: &Result<Response, reqwest::Error>,
    ) {
        if !self.enabled {
            return;
        }
        let result = match response {
            Ok(response) => json!({"status": response.status().as_u16()}),
            Err(error) if error.is_timeout() => json!({"error": "timeout"}),
            Err(error) if error.is_connect() => json!({"error": "connection"}),
            Err(_) => json!({"error": "request_failed"}),
        };
        self.record(event, json!({"context": context, "result": result}));
    }

    pub(super) fn record(&mut self, event: &'static str, data: Value) {
        if self.enabled && self.last.get(event) != Some(&data) && self.append(event, &data).is_ok()
        {
            self.last.insert(event, data);
        }
    }

    fn append(&self, event: &str, data: &Value) -> io::Result<()> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        let entry = json!({"timeMs": now.as_millis() as u64, "event": event, "data": data});
        let line = format!("{entry}\n");
        let reset =
            fs::metadata(&self.path).is_ok_and(|file| file.len() + line.len() as u64 > MAX_BYTES);
        OpenOptions::new()
            .create(true)
            .append(!reset)
            .write(true)
            .truncate(reset)
            .open(&self.path)?
            .write_all(line.as_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_is_opt_in_and_deduplicates_polling_until_the_phase_changes() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("preparation.jsonl");
        let mut log = PreparationLog::new(file.clone());
        log.record("turn", json!({"kind": "ban"}));
        assert!(!file.exists());

        log.set_enabled(true);
        log.phase("ChampSelect");
        log.record("turn", json!({"kind": "ban"}));
        log.record("turn", json!({"kind": "ban"}));
        log.phase("Lobby");
        log.phase("ChampSelect");
        log.record("turn", json!({"kind": "ban"}));
        log.set_enabled(false);
        log.record("turn", json!({"kind": "pick"}));

        let records = fs::read_to_string(file).unwrap();
        let entries = records
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(entries.len(), 7);
        assert_eq!(
            entries
                .iter()
                .filter(|entry| entry["event"] == "turn")
                .count(),
            2
        );
        assert_eq!(entries.last().unwrap()["data"]["enabled"], false);
    }
}
