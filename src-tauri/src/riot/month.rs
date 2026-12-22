use super::{CachePolicy, Issue, Recent, RequestMode, Riot, recent, route, url};
use crate::{
    cache,
    client::{self, AccountIdentity},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Outcome {
    started_at: u64,
    champion_id: u64,
    win: bool,
}

#[derive(Serialize, Default)]
pub struct History {
    games: BTreeMap<String, Outcome>,
    complete: bool,
}

impl History {
    fn trim(&mut self, since: u64, now: u64) {
        self.games
            .retain(|_, g| (since..=now).contains(&g.started_at));
    }
    fn preview(&self, progress: &tauri::ipc::Channel<serde_json::Value>) {
        if !self.games.is_empty()
            && let Ok(value) = serde_json::to_value(self)
        {
            let _ = progress.send(value);
        }
    }
    fn add(&mut self, game: Recent) -> Result<(), Issue> {
        let started_at = game.started_at.ok_or(Issue::Unavailable)?;
        self.games.insert(
            game.id,
            Outcome {
                started_at,
                champion_id: game.champion_id,
                win: game.win,
            },
        );
        Ok(())
    }
}

impl Riot {
    pub async fn month_history(
        &self,
        local: &reqwest::Client,
        account: &AccountIdentity,
        revision: u64,
        progress: &tauri::ipc::Channel<serde_json::Value>,
    ) -> Result<History, Issue> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| Issue::Unavailable)?
            .as_millis() as u64;
        let since = now.saturating_sub(30 * 86400000);
        let region = route(&account.platform).ok_or(Issue::UnsupportedRegion)?;
        let (puuid, records, complete) = match client::month_games(local, account, since).await {
            Some(data) => data,
            None => (
                self.player_puuid(region, &account.game_name, &account.tag_line, revision)
                    .await?,
                Vec::new(),
                false,
            ),
        };
        let key = cache::key(b"month-history", &puuid);
        let mut history = History {
            games: self
                .disk
                .read(key)
                .await
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default(),
            complete,
        };
        for record in records {
            history.add(record)?;
        }
        history.trim(since, now);
        if !complete {
            history.preview(progress);
        }
        if !complete
            && self.status().await.configured
            && let Ok(api_id) = self
                .player_puuid(region, &account.game_name, &account.tag_line, revision)
                .await
        {
            history.complete = self
                .fill_month(region, &api_id, since, revision, &mut history, progress)
                .await
                .is_ok();
        }
        history.trim(since, now);
        if !history.complete && history.games.is_empty() {
            return Err(Issue::Unavailable);
        }
        if let Ok(data) = serde_json::to_value(&history.games) {
            self.disk.save(key, data, cache::MATCH_AGE).await;
        }
        Ok(history)
    }

    async fn fill_month(
        &self,
        region: &str,
        puuid: &str,
        since: u64,
        revision: u64,
        history: &mut History,
        progress: &tauri::ipc::Channel<serde_json::Value>,
    ) -> Result<(), Issue> {
        let mut valid = true;
        for start in (0..2000).step_by(100) {
            let mut list = url(
                region,
                &["lol", "match", "v5", "matches", "by-puuid", puuid, "ids"],
            );
            list.query_pairs_mut()
                .append_pair("startTime", &(since / 60000 * 60).to_string())
                .append_pair("start", &start.to_string())
                .append_pair("count", "100");
            let data = self
                .get(list, revision, CachePolicy::Profile, RequestMode::Standard)
                .await?;
            let ids = data.as_array().ok_or(Issue::Unavailable)?;
            for item in ids {
                let id = item.as_str().ok_or(Issue::Unavailable)?;
                if history.games.contains_key(id) {
                    continue;
                }
                match self.match_detail(region, id, revision).await {
                    Ok(data) => {
                        if let Some(game) = recent(&data["info"], puuid, id) {
                            if game.started_at.is_some_and(|t| t >= since) {
                                history.add(game)?;
                                if history.games.len() == 1
                                    || history.games.len().is_multiple_of(10)
                                {
                                    history.preview(progress);
                                }
                            } else if game.started_at.is_none() {
                                valid = false;
                            }
                        } else {
                            valid = false
                        }
                    }
                    Err(Issue::NotFound) => valid = false,
                    Err(issue) => return Err(issue),
                }
            }
            if ids.len() < 100 {
                return if valid {
                    Ok(())
                } else {
                    Err(Issue::Unavailable)
                };
            }
        }
        Err(Issue::Unavailable)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn month_includes_cutoff_and_deduplicates_sources() {
        let mut history = History::default();
        for (id, time) in [
            ("old", 99),
            ("first", 100),
            ("first", 100),
            ("last", 200),
            ("future", 201),
        ] {
            history
                .add(Recent {
                    id: id.into(),
                    started_at: Some(time),
                    champion_id: 266,
                    ..Default::default()
                })
                .unwrap();
        }
        history.trim(100, 200);
        assert_eq!(history.games.keys().collect::<Vec<_>>(), ["first", "last"]);
    }
}
