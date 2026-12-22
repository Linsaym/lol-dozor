mod limits;
pub mod month;
use futures_util::{StreamExt, stream};

use crate::client::{AccountIdentity, Game, Player, string};
use reqwest::{Client, StatusCode, Url, header::HeaderValue};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    path::Path,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Issue {
    MissingKey,
    InvalidKey,
    RateLimited,
    Unavailable,
    NotFound,
    UnsupportedRegion,
    Storage,
    KeyChanged,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyStatus {
    configured: bool,
    revision: u64,
    issue: Option<Issue>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoutRank {
    pub rank: Option<Rank>,
    pub issue: Option<Issue>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub solo: Option<Rank>,
    pub flex: Option<Rank>,
    pub rank_issue: Option<Issue>,
    pub history: MatchHistory,
}

impl Default for Profile {
    fn default() -> Self {
        Self {
            solo: None,
            flex: None,
            rank_issue: Some(Issue::Unavailable),
            history: MatchHistory {
                issue: Some(Issue::Unavailable),
                ..MatchHistory::default()
            },
        }
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchHistory {
    pub matches: Vec<Recent>,
    pub issue: Option<Issue>,
    pub more: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mastery: Option<Vec<Mastery>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mastery {
    champion_id: u64,
    level: u64,
    points: u64,
}

fn mastery_list(data: &Value) -> Option<Vec<Mastery>> {
    data.as_array()?
        .iter()
        .map(|row| {
            Some(Mastery {
                champion_id: row["championId"].as_u64()?,
                level: row["championLevel"].as_u64()?,
                points: row["championPoints"].as_u64()?,
            })
        })
        .collect()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rank {
    pub tier: String,
    pub division: String,
    pub lp: u64,
    pub wins: u64,
    pub losses: u64,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recent {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rank_request: Option<u64>,
    pub id: String,
    pub started_at: Option<u64>,
    pub duration_seconds: Option<u64>,
    pub queue_id: u64,
    pub map_id: u64,
    win: bool,
    kills: u64,
    deaths: u64,
    assists: u64,
    champion: String,
    pub champion_id: u64,
    pub role: String,
    lane_opponent: String,
    pub lane_opponent_id: Option<u64>,
    items: Vec<u64>,
    trinket: Option<u64>,
    cs: Option<u64>,
    pub team_kills: Option<u64>,
    pub patch: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub participants: Vec<MatchParticipant>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub teams: Vec<MatchTeam>,
    #[serde(skip_serializing_if = "Option::is_none")]
    account_level: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vision_score: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ahead_of_opponent: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lane_advantage: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    solo_kills: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    team_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gold_diff: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vision_diff: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    damage_share: Option<f64>,
}

const PROFILE_TTL: Duration = Duration::from_secs(15 * 60);
const IDENTITY_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const MASTERY_TTL: Duration = Duration::from_secs(86400);
const MATCH_TTL: Duration = Duration::from_secs(3600);

fn scout_queue(queue_id: Option<u64>) -> (u64, &'static str) {
    if queue_id == Some(440) {
        (440, "RANKED_FLEX_SR")
    } else {
        (420, "RANKED_SOLO_5x5")
    }
}

pub fn route(platform: &str) -> Option<&'static str> {
    match platform {
        "br1" | "la1" | "la2" | "na1" => Some("americas"),
        "euw1" | "eun1" | "ru" | "tr1" | "me1" => Some("europe"),
        "kr" | "jp1" => Some("asia"),
        "oc1" | "ph2" | "sg2" | "th2" | "tw2" | "vn2" => Some("sea"),
        _ => None,
    }
}

fn url(host: &str, path: &[&str]) -> Url {
    let mut url = Url::parse(&format!("https://{host}.api.riotgames.com")).expect("Riot host");
    url.path_segments_mut()
        .expect("URL path")
        .extend(path.iter().copied());
    url
}

#[derive(Default)]
struct State {
    key: Option<Zeroizing<String>>,
    revision: u64,
    issue: Option<Issue>,
    limits: limits::Limits,
    cache: HashMap<Url, (Instant, Option<Value>)>,
}

impl State {
    fn remember(&mut self, url: Url, data: Option<Value>) {
        if self.cache.len() >= 512
            && !self.cache.contains_key(&url)
            && let Some(oldest) = self
                .cache
                .iter()
                .min_by_key(|(_, (at, _))| *at)
                .map(|(url, _)| url.clone())
        {
            self.cache.remove(&oldest);
        }
        self.cache.insert(url, (Instant::now(), data));
    }

    fn status(&self) -> KeyStatus {
        KeyStatus {
            configured: self.key.is_some(),
            revision: self.revision,
            issue: self
                .issue
                .filter(|issue| *issue != Issue::RateLimited || self.limits.paused()),
        }
    }
}

pub struct Riot {
    disk: crate::cache::Cache,
    flights: [Mutex<()>; 64],
    network: tokio::sync::Semaphore,
    client: Client,
    state: Mutex<State>,
}

#[derive(Clone, Copy, PartialEq)]
enum CachePolicy {
    None,
    Spectator,
    Profile,
    Identity,
    Mastery,
    Match,
}

impl CachePolicy {
    fn memory_ttl(self) -> Duration {
        match self {
            Self::None => Duration::ZERO,
            Self::Spectator => Duration::from_secs(20),
            Self::Profile => PROFILE_TTL,
            Self::Identity => IDENTITY_TTL,
            Self::Mastery => MASTERY_TTL,
            Self::Match => MATCH_TTL,
        }
    }
    fn on_disk(self) -> bool {
        matches!(self, Self::Identity | Self::Mastery | Self::Match)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum RequestMode {
    Standard,
    KeyCheck,
    Optional,
}

impl Riot {
    pub fn new(client: Client, path: &Path, disk: crate::cache::Cache) -> Self {
        let mut state = State::default();
        match fs::read(path) {
            Ok(ciphertext) => match crypt(&ciphertext, false)
                .and_then(|bytes| String::from_utf8(bytes.to_vec()).map_err(io::Error::other))
            {
                Ok(key) => state.key = Some(Zeroizing::new(key)),
                Err(_) => state.issue = Some(Issue::Storage),
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(_) => state.issue = Some(Issue::Storage),
        }
        Self {
            client,
            state: Mutex::new(state),
            disk,
            flights: std::array::from_fn(|_| Mutex::new(())),
            network: tokio::sync::Semaphore::new(3),
        }
    }

    pub async fn invalidate_profiles(&self) {
        self.state.lock().await.cache.retain(|url, _| {
            let path = url.path();
            !(path.starts_with("/lol/league/") || path.ends_with("/ids"))
        });
    }

    pub async fn status(&self) -> KeyStatus {
        self.state.lock().await.status()
    }

    pub async fn save(&self, path: &Path, key: Zeroizing<String>) -> Result<KeyStatus, Issue> {
        let key = Zeroizing::new(key.trim().to_owned());
        if !key.starts_with("RGAPI-") || !valid_part(&key, 128) || !key.is_ascii() {
            return Err(Issue::InvalidKey);
        }
        let mut state = self.state.lock().await;
        let ciphertext = crypt(key.as_bytes(), true).map_err(|_| Issue::Storage)?;
        let dir = path.parent().ok_or(Issue::Storage)?;
        let write = || -> io::Result<()> {
            fs::create_dir_all(dir)?;
            let mut file = tempfile::NamedTempFile::new_in(dir)?;
            file.write_all(&ciphertext)?;
            file.as_file().sync_all()?;
            file.persist(path)?;
            Ok(())
        };
        write().map_err(|_| Issue::Storage)?;
        let same_key = state.key.as_ref() == Some(&key);
        *state = State {
            limits: std::mem::take(&mut state.limits),
            cache: if same_key {
                std::mem::take(&mut state.cache)
            } else {
                HashMap::new()
            },
            key: Some(key),
            revision: state.revision + 1,
            ..State::default()
        };
        Ok(state.status())
    }

    pub async fn check(&self, platform: &str) -> Result<KeyStatus, Issue> {
        let platform = if route(platform).is_some() {
            platform
        } else {
            "euw1"
        };
        let revision = self.status().await.revision;
        self.get(
            url(platform, &["lol", "status", "v4", "platform-data"]),
            revision,
            CachePolicy::None,
            RequestMode::KeyCheck,
        )
        .await?;
        Ok(self.status().await)
    }

    async fn get(
        &self,
        url: Url,
        revision: u64,
        policy: CachePolicy,
        mode: RequestMode,
    ) -> Result<Value, Issue> {
        let ttl = policy.memory_ttl();
        let id = {
            let state = self.state.lock().await;
            if state.revision != revision {
                return Err(Issue::KeyChanged);
            }
            crate::cache::key(
                state.key.as_ref().ok_or(Issue::MissingKey)?.as_bytes(),
                url.as_str(),
            )
        };
        let _flight = self.flights[usize::from(id[0]) % self.flights.len()]
            .lock()
            .await;
        let mut read_disk = policy.on_disk();
        let mut retried = false;
        loop {
            let state = self.state.lock().await;
            if state.revision != revision {
                return Err(Issue::KeyChanged);
            }
            let now = Instant::now();
            if let Some((at, data)) = state.cache.get(&url)
                && now.duration_since(*at)
                    < if data.is_some() {
                        ttl
                    } else {
                        ttl.min(PROFILE_TTL)
                    }
            {
                crate::metrics::RIOT.hit();
                return data.clone().ok_or(Issue::NotFound);
            }
            if state.issue == Some(Issue::InvalidKey) && mode != RequestMode::KeyCheck {
                return Err(Issue::InvalidKey);
            }
            if read_disk {
                read_disk = false;
                drop(state);
                if let Some(data) = self.disk.read(id).await {
                    let mut state = self.state.lock().await;
                    if state.revision != revision {
                        return Err(Issue::KeyChanged);
                    }
                    if policy == CachePolicy::Match {
                        state.remember(url, Some(data.clone()));
                    }
                    return Ok(data);
                }
                continue;
            }
            drop(state);
            let permit = self
                .network
                .acquire()
                .await
                .map_err(|_| Issue::Unavailable)?;
            let mut state = self.state.lock().await;
            if state.revision != revision {
                return Err(Issue::KeyChanged);
            }
            let key = state.key.as_ref().ok_or(Issue::MissingKey)?;
            let mut header = HeaderValue::from_str(key).map_err(|_| Issue::InvalidKey)?;
            header.set_sensitive(true);
            let wait = state.limits.reserve(Instant::now());
            if !wait.is_zero() {
                drop(state);
                drop(permit);
                tokio::time::sleep(wait).await;
                continue;
            }
            drop(state);
            let timer = crate::metrics::RIOT.start();
            let response = self
                .client
                .get(url.clone())
                .header("X-Riot-Token", header)
                .send()
                .await
                .map_err(|_| Issue::Unavailable)?;
            let status = response.status();
            let headers = response.headers().clone();
            let data = if status.is_success() {
                response.json::<Value>().await.ok()
            } else {
                None
            };
            drop(timer);
            drop(permit);
            let mut state = self.state.lock().await;
            if state.revision != revision {
                return Err(Issue::KeyChanged);
            }
            let limited = status == StatusCode::TOO_MANY_REQUESTS;
            state.limits.observe(&headers, limited, Instant::now());
            let issue = match status {
                StatusCode::FORBIDDEN if mode == RequestMode::Optional => Issue::Unavailable,
                StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Issue::InvalidKey,
                StatusCode::TOO_MANY_REQUESTS => {
                    if !retried {
                        retried = true;
                        continue;
                    }
                    Issue::RateLimited
                }
                StatusCode::NOT_FOUND => Issue::NotFound,
                status if status.is_success() => {
                    let data = data.ok_or(Issue::Unavailable)?;
                    state.issue = None;
                    if !ttl.is_zero() {
                        state.remember(url, Some(data.clone()));
                    }
                    drop(state);
                    if policy == CachePolicy::Match && data["info"]["participants"].is_array() {
                        self.disk
                            .save(id, data.clone(), crate::cache::MATCH_AGE)
                            .await;
                    } else if matches!(policy, CachePolicy::Identity | CachePolicy::Mastery) {
                        self.disk.save(id, data.clone(), ttl).await;
                    }
                    return Ok(data);
                }
                _ => Issue::Unavailable,
            };
            if matches!(issue, Issue::RateLimited | Issue::InvalidKey) {
                state.issue = Some(issue);
            }
            if issue == Issue::NotFound && !ttl.is_zero() {
                state.remember(url, None);
            }
            return Err(issue);
        }
    }

    pub async fn scout_ranks(
        &self,
        platform: &str,
        game: &Game,
        account: Option<&AccountIdentity>,
        revision: u64,
        progress: &tauri::ipc::Channel<(String, ScoutRank)>,
    ) -> Result<HashMap<String, ScoutRank>, Issue> {
        let region = route(platform).ok_or(Issue::UnsupportedRegion)?;
        let mut players: Vec<_> = game.scout_players().collect();
        if let Some(me) = game.players.iter().find(|p| p.is_me) {
            players.sort_by_key(|p| (p.team == me.team, p.role != me.role));
        }
        if let (Ok(game_id), Some(account)) = (game.id.parse(), account) {
            self.cache_spectator_ids(account, region, game_id, &players, revision)
                .await;
        }
        let (_, queue) = scout_queue(game.queue_id);
        let mut ranks = HashMap::new();
        let mut jobs = stream::iter(players.into_iter().cloned().collect::<Vec<_>>())
            .map(|player| async move {
                let result = async {
                    let puuid = self
                        .player_puuid(region, &player.game_name, &player.tag_line, revision)
                        .await?;
                    let entries = self.ranked_entries(platform, &puuid, revision).await?;
                    entries.as_array().ok_or(Issue::Unavailable)?;
                    Ok(rank_for(&entries, queue))
                };
                let rank = match result.await {
                    Ok(rank) => ScoutRank { rank, issue: None },
                    Err(issue) => ScoutRank {
                        rank: None,
                        issue: Some(issue),
                    },
                };
                (player.slot, rank)
            })
            .buffer_unordered(3);
        while let Some((slot, rank)) = jobs.next().await {
            let _ = progress.send((slot.clone(), rank.clone()));
            ranks.insert(slot, rank);
        }
        Ok(ranks)
    }

    async fn cache_spectator_ids(
        &self,
        account: &AccountIdentity,
        region: &str,
        game_id: u64,
        players: &[&Player],
        revision: u64,
    ) {
        let (missing, lookup_cost) = {
            let state = self.state.lock().await;
            let own_url = account_url(region, &account.game_name, &account.tag_line);
            let own_cached = state
                .cache
                .get(&own_url)
                .is_some_and(|(at, data)| data.is_some() && at.elapsed() < IDENTITY_TTL);
            let missing: Vec<_> = players
                .iter()
                .map(|player| {
                    (
                        *player,
                        account_url(region, &player.game_name, &player.tag_line),
                    )
                })
                .filter(|(_, url)| {
                    !state.cache.get(url).is_some_and(|(at, data)| {
                        at.elapsed()
                            < if data.is_some() {
                                IDENTITY_TTL
                            } else {
                                PROFILE_TTL
                            }
                    })
                })
                .collect();
            (missing, if own_cached { 1 } else { 2 })
        };
        if missing.len() <= lookup_cost {
            return;
        }
        let Ok(puuid) = self
            .player_puuid(region, &account.game_name, &account.tag_line, revision)
            .await
        else {
            return;
        };
        let Ok(spectator) = self
            .get(
                url(
                    &account.platform,
                    &[
                        "lol",
                        "spectator",
                        "v5",
                        "active-games",
                        "by-summoner",
                        &puuid,
                    ],
                ),
                revision,
                CachePolicy::Spectator,
                RequestMode::Optional,
            )
            .await
        else {
            return;
        };
        let Some(participants) = spectator["participants"]
            .as_array()
            .filter(|_| spectator["gameId"] == game_id)
        else {
            return;
        };
        let mut state = self.state.lock().await;
        if state.revision == revision {
            for (player, url) in missing {
                if let Some(puuid) = spectator_puuid(participants, player) {
                    state.remember(url, Some(serde_json::json!({ "puuid": puuid })));
                }
            }
        }
    }

    pub async fn scout_history(
        &self,
        platform: &str,
        player: &Player,
        queue_id: Option<u64>,
        revision: u64,
        full: bool,
    ) -> Result<MatchHistory, Issue> {
        let region = route(platform).ok_or(Issue::UnsupportedRegion)?;
        let puuid = self
            .player_puuid(region, &player.game_name, &player.tag_line, revision)
            .await?;
        let (queue, _) = scout_queue(queue_id);
        let mut history = self
            .history(
                region,
                &puuid,
                if full { 10 } else { 5 },
                Some(queue),
                revision,
                &[],
            )
            .await;
        history.matches.retain(|game| {
            game.queue_id == queue && game.duration_seconds.is_some_and(|seconds| seconds >= 300)
        });
        // The catalog can resolve the pick by name even when the live client omits its ID.
        // Send just the numerical mastery fields on the first pass.
        if !full
            && !matches!(
                history.issue,
                Some(Issue::InvalidKey | Issue::RateLimited | Issue::KeyChanged)
            )
        {
            let endpoint = url(
                platform,
                &[
                    "lol",
                    "champion-mastery",
                    "v4",
                    "champion-masteries",
                    "by-puuid",
                    &puuid,
                ],
            );
            match self
                .get(
                    endpoint,
                    revision,
                    CachePolicy::Mastery,
                    RequestMode::Optional,
                )
                .await
            {
                Ok(data) => history.mastery = mastery_list(&data),
                Err(issue @ (Issue::InvalidKey | Issue::RateLimited | Issue::KeyChanged)) => {
                    history.issue = Some(issue)
                }
                Err(_) => {}
            }
        }
        Ok(history)
    }

    pub async fn profile(
        &self,
        account: &AccountIdentity,
        revision: u64,
        mut profile: Profile,
    ) -> Result<Profile, Issue> {
        let need_rank = profile.rank_issue.is_some();
        let need_history = profile.history.issue.is_some();
        if !need_rank && !need_history {
            return Ok(profile);
        }
        let lookup = async {
            let region = route(&account.platform).ok_or(Issue::UnsupportedRegion)?;
            let puuid = self
                .player_puuid(region, &account.game_name, &account.tag_line, revision)
                .await?;
            Ok((region, puuid))
        };
        let (region, puuid) = match lookup.await {
            Ok(result) => result,
            Err(issue) => {
                if need_rank && need_history && profile.history.matches.is_empty() {
                    return Err(issue);
                }
                if need_rank {
                    profile.rank_issue = Some(issue);
                }
                if need_history {
                    profile.history.issue = Some(issue);
                }
                return Ok(profile);
            }
        };
        if need_rank {
            match self
                .ranked_entries(&account.platform, &puuid, revision)
                .await
            {
                Ok(data) => {
                    profile.solo = rank_for(&data, "RANKED_SOLO_5x5");
                    profile.flex = rank_for(&data, "RANKED_FLEX_SR");
                    profile.rank_issue = None;
                }
                Err(issue) => profile.rank_issue = Some(issue),
            }
        }
        if need_history {
            let history = self
                .history(region, &puuid, 12, None, revision, &profile.history.matches)
                .await;
            if history.issue.is_none() || history.matches.len() >= profile.history.matches.len() {
                profile.history = history;
            } else {
                profile.history.issue = history.issue;
            }
        }
        Ok(profile)
    }

    async fn player_puuid(
        &self,
        region: &str,
        game_name: &str,
        tag_line: &str,
        revision: u64,
    ) -> Result<String, Issue> {
        if !valid_part(game_name, 64) || !valid_part(tag_line, 32) {
            return Err(Issue::NotFound);
        }
        let account = self
            .get(
                account_url(region, game_name, tag_line),
                revision,
                CachePolicy::Identity,
                RequestMode::Standard,
            )
            .await?;
        public_puuid(&account)
            .map(str::to_owned)
            .ok_or(Issue::NotFound)
    }

    pub async fn solo_rank(
        &self,
        platform: &str,
        puuid: &str,
        revision: u64,
    ) -> Option<Option<Rank>> {
        route(platform)?;
        let rows = self.ranked_entries(platform, puuid, revision).await.ok()?;
        rows.as_array()?;
        Some(rank_for(&rows, "RANKED_SOLO_5x5"))
    }

    async fn ranked_entries(
        &self,
        platform: &str,
        puuid: &str,
        revision: u64,
    ) -> Result<Value, Issue> {
        self.get(
            url(
                platform,
                &["lol", "league", "v4", "entries", "by-puuid", puuid],
            ),
            revision,
            CachePolicy::Profile,
            RequestMode::Standard,
        )
        .await
    }

    async fn history(
        &self,
        region: &str,
        puuid: &str,
        count: usize,
        queue: Option<u64>,
        revision: u64,
        known: &[Recent],
    ) -> MatchHistory {
        let mut history = MatchHistory::default();
        let mut ids = url(
            region,
            &["lol", "match", "v5", "matches", "by-puuid", puuid, "ids"],
        );
        // Both scouting passes share one list of IDs and the same match detail cache.
        let list_size = if queue.is_some() { 10 } else { count };
        ids.query_pairs_mut()
            .append_pair("count", &list_size.to_string());
        if let Some(queue) = queue {
            ids.query_pairs_mut()
                .append_pair("queue", &queue.to_string());
        }
        match self
            .get(ids, revision, CachePolicy::Profile, RequestMode::Standard)
            .await
        {
            Ok(ids) => {
                history.more = ids.as_array().is_some_and(|ids| ids.len() > count);
                let requested = ids
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .take(count)
                    .map(str::to_owned)
                    .collect::<Vec<_>>();
                let mut results = stream::iter(requested)
                    .map(|id: String| async move {
                        if let Some(record) = known
                            .iter()
                            .find(|r| r.id == id && r.participants.len() >= 10)
                        {
                            return Ok(record.clone());
                        }
                        let data = self.match_detail(region, &id, revision).await?;
                        let info = &data["info"];
                        let mut record = recent(info, puuid, &id).ok_or(Issue::Unavailable)?;
                        if queue.is_none() {
                            record.participants = match_participants(info, puuid);
                            record.teams = match_teams(info, &record.participants);
                        }
                        Ok(record)
                    })
                    .buffered(3);
                while let Some(result) = results.next().await {
                    match result {
                        Ok(record) => history.matches.push(record),
                        Err(issue) => {
                            history.issue = Some(issue);
                            if !matches!(issue, Issue::NotFound | Issue::Unavailable) {
                                break;
                            }
                        }
                    }
                }
            }
            Err(issue) => history.issue = Some(issue),
        }
        history
    }

    async fn match_detail(&self, region: &str, id: &str, revision: u64) -> Result<Value, Issue> {
        self.get(
            url(region, &["lol", "match", "v5", "matches", id]),
            revision,
            CachePolicy::Match,
            RequestMode::Standard,
        )
        .await
    }
}

fn account_url(region: &str, game_name: &str, tag_line: &str) -> Url {
    // Account-V1 uses Asia for the platforms served by SEA in Match-V5.
    let region = if region == "sea" { "asia" } else { region };
    url(
        region,
        &[
            "riot",
            "account",
            "v1",
            "accounts",
            "by-riot-id",
            game_name,
            tag_line,
        ],
    )
}

fn public_puuid(account: &Value) -> Option<&str> {
    account["puuid"]
        .as_str()
        .filter(|value| valid_part(value, 128) && value.is_ascii())
}

fn spectator_puuid<'a>(participants: &'a [Value], player: &Player) -> Option<&'a str> {
    let riot_id = format!("{}#{}", player.game_name, player.tag_line).to_lowercase();
    participants
        .iter()
        .find(|row| {
            row["bot"] != true
                && row["teamId"] == player.team
                && row["riotId"]
                    .as_str()
                    .is_some_and(|id| id.to_lowercase() == riot_id)
        })
        .and_then(public_puuid)
}

fn rank_for(data: &Value, queue: &str) -> Option<Rank> {
    let entry = data.as_array()?.iter().find(|p| p["queueType"] == queue)?;
    Some(Rank {
        tier: string(entry, "tier"),
        division: string(entry, "rank"),
        lp: number(entry, "leaguePoints"),
        wins: number(entry, "wins"),
        losses: number(entry, "losses"),
    })
}

pub fn number(value: &Value, field: &str) -> u64 {
    value[field].as_u64().unwrap_or_default()
}

fn match_duration_seconds(info: &Value) -> Option<u64> {
    let duration = info["gameDuration"].as_u64()?;
    // Match-V5 used milliseconds before it began returning gameEndTimestamp.
    let seconds = if info["gameEndTimestamp"].is_number() {
        duration
    } else {
        duration / 1_000
    };
    Some(seconds).filter(|&value| value > 0)
}

fn recent(info: &Value, puuid: &str, id: &str) -> Option<Recent> {
    let players = info["participants"].as_array()?;
    let me = players.iter().find(|p| p["puuid"] == puuid)?;
    let team_id = me["teamId"].as_u64().filter(|id| matches!(id, 100 | 200));
    let damage_share = team_id.and_then(|team| {
        let mut teammates = players.iter().filter(|p| p["teamId"] == team);
        if teammates.clone().count() != 5 {
            return None;
        }
        let damage = |p: &Value| p["totalDamageDealtToChampions"].as_f64();
        let total = teammates.try_fold(0.0, |sum, p| Some(sum + damage(p)?))?;
        damage(me)
            .filter(|_| total > 0.0)
            .map(|value| value / total)
    });
    let team_kills = me["teamId"].as_u64().and_then(|team_id| {
        info["teams"]
            .as_array()?
            .iter()
            .find(|team| team["teamId"] == team_id)?["objectives"]["champion"]["kills"]
            .as_u64()
    });
    let role = string(me, "teamPosition");
    let opponent = team_id.and_then(|team| {
        if role.is_empty() || info["mapId"] != 11 {
            return None;
        }
        let mut candidates = players
            .iter()
            .filter(|p| p["teamId"] == 300 - team && p["teamPosition"] == role);
        let other = candidates.next()?;
        candidates.next().is_none().then_some(other)
    });
    let difference = |field: &str| me[field].as_i64()?.checked_sub(opponent?[field].as_i64()?);
    let metric = if role == "UTILITY" {
        "visionScore"
    } else {
        "goldEarned"
    };
    // Missing challenge values and two equal scores don't identify a lane winner.
    let advantage = |p: &Value| p["challenges"]["laningPhaseGoldExpAdvantage"].as_f64();
    let lane_advantage =
        advantage(me)
            .zip(opponent.and_then(advantage))
            .and_then(|(ours, theirs)| match (ours, theirs) {
                (1.0, 0.0) => Some(true),
                (0.0, 1.0) => Some(false),
                _ => None,
            });
    Some(Recent {
        id: id.to_owned(),
        started_at: info["gameStartTimestamp"].as_u64(),
        duration_seconds: match_duration_seconds(info),
        queue_id: number(info, "queueId"),
        map_id: number(info, "mapId"),
        champion: string(me, "championName"),
        champion_id: number(me, "championId"),
        role,
        lane_opponent: opponent.map_or_else(String::new, |p| string(p, "championName")),
        lane_opponent_id: opponent.and_then(|p| p["championId"].as_u64().filter(|&id| id > 0)),
        team_kills,
        patch: match_patch(info),
        account_level: me["summonerLevel"].as_u64().filter(|&level| level > 0),
        vision_score: me["visionScore"].as_u64(),
        team_id,
        gold_diff: difference("goldEarned"),
        vision_diff: difference("visionScore"),
        damage_share,
        lane_advantage,
        solo_kills: me["challenges"]["soloKills"].as_u64(),
        ahead_of_opponent: me[metric]
            .as_u64()
            .zip(opponent.and_then(|player| player[metric].as_u64()))
            .map(|(ours, theirs)| ours > theirs),
        ..Recent::from_stats(me)?
    })
}

pub fn match_patch(info: &Value) -> String {
    info["gameVersion"]
        .as_str()
        .unwrap_or_default()
        .split('.')
        .take(2)
        .collect::<Vec<_>>()
        .join(".")
}

fn items(stats: &Value) -> Vec<u64> {
    (0..6)
        .map(|i| number(stats, &format!("item{i}")))
        .filter(|&id| id > 0)
        .collect()
}

fn cs(stats: &Value) -> Option<u64> {
    stats["totalMinionsKilled"]
        .as_u64()?
        .checked_add(stats["neutralMinionsKilled"].as_u64()?)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchParticipant {
    #[serde(skip)]
    pub rank_id: Option<RankId>,
    is_me: bool,
    name: String,
    team_id: Option<u64>,
    champion: String,
    champion_id: u64,
    level: Option<u64>,
    win: Option<bool>,
    kills: Option<u64>,
    deaths: Option<u64>,
    assists: Option<u64>,
    damage: Option<u64>,
    damage_taken: Option<u64>,
    gold: Option<u64>,
    vision_score: Option<u64>,
    cs: Option<u64>,
    items: Vec<u64>,
    trinket: Option<u64>,
}

#[derive(Clone)]
pub enum RankId {
    Local(String),
    Riot(String),
}

impl MatchParticipant {
    pub fn new(player: &Value, stats: &Value, identity: &Value, is_me: bool) -> Self {
        let (name, tag) = crate::client::riot_id(identity);
        let team_id = stats["playerSubteamId"]
            .as_u64()
            .filter(|&id| id > 0)
            .or_else(|| player["teamId"].as_u64());
        Self {
            rank_id: identity["puuid"]
                .as_str()
                .filter(|id| valid_part(id, 128))
                .map(|id| RankId::Local(id.to_owned())),
            is_me,
            name: if tag.is_empty() {
                name
            } else {
                format!("{name}#{tag}")
            },
            team_id,
            champion: string(player, "championName"),
            champion_id: number(player, "championId"),
            level: stats["champLevel"].as_u64(),
            win: stats["win"].as_bool(),
            kills: stats["kills"].as_u64(),
            deaths: stats["deaths"].as_u64(),
            assists: stats["assists"].as_u64(),
            damage: stats["totalDamageDealtToChampions"].as_u64(),
            damage_taken: stats["totalDamageTaken"].as_u64(),
            gold: stats["goldEarned"].as_u64(),
            vision_score: stats["visionScore"].as_u64(),
            cs: cs(stats),
            items: items(stats),
            trinket: stats["item6"].as_u64().filter(|&id| id > 0),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchTeam {
    team_id: u64,
    kills: Option<u64>,
    gold: Option<u64>,
    towers: Option<u64>,
    dragons: Option<u64>,
    barons: Option<u64>,
}

pub fn match_teams(game: &Value, players: &[MatchParticipant]) -> Vec<MatchTeam> {
    [100, 200]
        .into_iter()
        .filter_map(|team_id| {
            let members = players.iter().filter(|p| p.team_id == Some(team_id));
            let size = members.clone().count();
            if size == 0 {
                return None;
            }
            let team = game["teams"]
                .as_array()
                .and_then(|teams| teams.iter().find(|t| t["teamId"] == team_id))
                .unwrap_or(&Value::Null);
            // Match-V5 nests objectives, LCU supplies flat counters.
            let objective = |name: &str, field: &str| {
                team["objectives"][name]["kills"]
                    .as_u64()
                    .or_else(|| team[field].as_u64())
            };
            let total = |stat: fn(&MatchParticipant) -> Option<u64>| {
                if size != 5 {
                    return None;
                }
                members
                    .clone()
                    .try_fold(0_u64, |sum, p| sum.checked_add(stat(p)?))
            };
            Some(MatchTeam {
                team_id,
                kills: objective("champion", "championKills").or_else(|| total(|p| p.kills)),
                gold: total(|p| p.gold),
                towers: objective("tower", "towerKills"),
                dragons: objective("dragon", "dragonKills"),
                barons: objective("baron", "baronKills"),
            })
        })
        .collect()
}

fn match_participants(info: &Value, puuid: &str) -> Vec<MatchParticipant> {
    info["participants"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|p| {
            let mut player = MatchParticipant::new(p, p, p, p["puuid"] == puuid);
            player.rank_id = public_puuid(p).map(|id| RankId::Riot(id.to_owned()));
            player
        })
        .collect()
}

impl Recent {
    pub fn from_stats(stats: &Value) -> Option<Self> {
        Some(Self {
            win: stats["win"].as_bool()?,
            kills: number(stats, "kills"),
            deaths: number(stats, "deaths"),
            assists: number(stats, "assists"),
            items: items(stats),
            trinket: stats["item6"].as_u64().filter(|&id| id > 0),
            cs: cs(stats),
            ..Self::default()
        })
    }
}

pub fn valid_part(value: &str, max: usize) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= max
        && !value
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | '#' | '?' | '%'))
        && !matches!(value.trim(), "." | "..")
}

#[cfg(windows)]
pub(crate) fn crypt(data: &[u8], encrypt: bool) -> io::Result<Zeroizing<Vec<u8>>> {
    use std::{ptr, slice};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
        },
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(data.len()).map_err(io::Error::other)?,
        pbData: data.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };
    // DPAPI owns the returned buffer. Copy and clear it before releasing it with LocalFree.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                ptr::null(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        let result = if output.cbData == 0 {
            Zeroizing::new(Vec::new())
        } else {
            let bytes = slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
            let copy = Zeroizing::new(bytes.to_vec());
            use zeroize::Zeroize;
            bytes.zeroize();
            copy
        };
        LocalFree(output.pbData.cast());
        Ok(result)
    }
}

#[cfg(not(windows))]
pub(crate) fn crypt(_: &[u8], _: bool) -> io::Result<Zeroizing<Vec<u8>>> {
    Err(io::Error::from(io::ErrorKind::Unsupported))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(windows)]
    #[test]
    fn concurrent_match_requests_and_restart_need_one_http_response() {
        use std::{io::Read, net::TcpListener};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = Url::parse(&format!(
            "http://{}/fixture",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut buffer = [0; 4096];
            let _ = socket.read(&mut buffer).unwrap();
            let body = r#"{"info":{"participants":[{"championId":12}]}}"#;
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            )
            .unwrap();
        });
        tauri::async_runtime::block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("key");
            let open = || {
                Riot::new(
                    Client::builder()
                        .no_proxy()
                        .timeout(Duration::from_secs(2))
                        .build()
                        .unwrap(),
                    &path,
                    crate::cache::Cache::open(dir.path()),
                )
            };
            let api = open();
            api.save(&path, Zeroizing::new("RGAPI-local-fixture".into()))
                .await
                .unwrap();
            let get = || {
                api.get(
                    endpoint.clone(),
                    1,
                    CachePolicy::Match,
                    RequestMode::Standard,
                )
            };
            let results = futures_util::future::join_all((0..10).map(|_| get())).await;
            assert!(results.iter().all(Result::is_ok));
            server.join().unwrap();
            drop(api);
            let api = open();
            let cached = api
                .get(
                    endpoint.clone(),
                    0,
                    CachePolicy::Match,
                    RequestMode::Standard,
                )
                .await
                .unwrap();
            assert_eq!(cached["info"]["participants"][0]["championId"], 12);
            api.save(&path, Zeroizing::new("RGAPI-different".into()))
                .await
                .unwrap();
            assert_eq!(
                api.get(endpoint, 0, CachePolicy::Match, RequestMode::Standard)
                    .await,
                Err(Issue::KeyChanged)
            );
        });
    }

    #[test]
    fn riot_platform_and_clusters_are_validated() {
        assert_eq!(route("ru"), Some("europe"));
        assert_eq!(route("oc1"), Some("sea"));
        assert_eq!(route("example.com"), None);
        assert!(!valid_part("../puuid", 128));
    }

    #[test]
    fn spectator_only_matches_visible_riot_ids_on_the_correct_team() {
        let player = Player {
            game_name: "Delta".into(),
            tag_line: "RU1".into(),
            team: 200,
            ..Player::default()
        };
        let rows = [
            json!({"teamId":200, "puuid":"hidden"}),
            json!({"teamId":100, "riotId":"Delta#RU1", "puuid":"wrong"}),
            json!({"teamId":200, "riotId":"Delta#NA1", "puuid":"other"}),
            json!({"teamId":200, "riotId":"delta#ru1", "puuid":"match"}),
        ];
        assert_eq!(spectator_puuid(&rows[..3], &player), None);
        assert_eq!(spectator_puuid(&rows, &player), Some("match"));
    }

    #[test]
    fn mastery_keeps_just_the_pick_level_and_points() {
        let rows = json!([
            {"championId":266, "championLevel":18, "championPoints":145500, "puuid":"private"},
            {"championId":58, "championLevel":12, "championPoints":94500}
        ]);
        let mastery = mastery_list(&rows).unwrap();
        assert_eq!(mastery.len(), 2);
        assert_eq!(
            serde_json::to_value(&mastery[0]).unwrap(),
            json!({
                "championId":266, "level":18, "points":145500
            })
        );
        assert!(mastery_list(&json!([{"championId":58}])).is_none());
    }

    #[test]
    fn lane_advantage_requires_an_unambiguous_comparison() {
        let mut info = json!({
            "mapId": 11,
            "participants": [
                {"puuid":"a","teamId":100,"teamPosition":"TOP","goldEarned":9200,"win":true,
                 "challenges":{"laningPhaseGoldExpAdvantage":1,"soloKills":2}},
                {"puuid":"b","teamId":200,"teamPosition":"TOP","goldEarned":11500,"win":false}
            ]
        });
        let get = |data: &Value| recent(data, "a", "RU_124").unwrap();
        assert_eq!(get(&info).lane_advantage, None);
        info["participants"][1]["challenges"] = json!({"laningPhaseGoldExpAdvantage":1});
        assert_eq!(get(&info).lane_advantage, None);
        info["participants"][1]["challenges"]["laningPhaseGoldExpAdvantage"] = json!(0);
        let record = get(&info);
        assert_eq!(record.lane_advantage, Some(true));
        assert_eq!(record.solo_kills, Some(2));
        assert_eq!(record.ahead_of_opponent, Some(false));
        assert_eq!(
            recent(&info, "b", "RU_124").unwrap().lane_advantage,
            Some(false)
        );
    }

    #[test]
    fn scouting_uses_only_the_matching_opponent_and_own_team_damage() {
        let mut info = json!({
            "mapId":11,
            "participants":[
                {"puuid":"a","teamId":200,"teamPosition":"TOP","win":true,"goldEarned":10000,"visionScore":31,"totalDamageDealtToChampions":3000},
                {"teamId":200,"totalDamageDealtToChampions":2000},
                {"teamId":200,"totalDamageDealtToChampions":1000},
                {"teamId":200,"totalDamageDealtToChampions":2500},
                {"teamId":200,"totalDamageDealtToChampions":1500},
                {"teamId":100,"teamPosition":"TOP","goldEarned":11100,"visionScore":25,"totalDamageDealtToChampions":30000}
            ]
        });
        let game = recent(&info, "a", "RU_400").unwrap();
        assert_eq!(game.team_id, Some(200));
        assert_eq!(game.damage_share, Some(0.30));
        assert_eq!(game.gold_diff, Some(-1100));
        assert_eq!(game.vision_diff, Some(6));
        info["participants"][1]["totalDamageDealtToChampions"] = Value::Null;
        info["participants"]
            .as_array_mut()
            .unwrap()
            .push(json!({"teamId":100,"teamPosition":"TOP","goldEarned":1000}));
        let game = recent(&info, "a", "RU_401").unwrap();
        assert_eq!(game.gold_diff, None);
        assert_eq!(game.damage_share, None);
    }

    #[test]
    fn scouting_compares_support_vision_instead_of_gold() {
        let info = json!({
            "mapId": 11,
            "participants": [
                {"puuid":"a","teamId":100,"teamPosition":"UTILITY","summonerLevel":44,
                    "visionScore":63,"goldEarned":9800,"win":true},
                {"puuid":"b","teamId":200,"teamPosition":"UTILITY","visionScore":56,"goldEarned":10200}
            ]
        });
        let game = recent(&info, "a", "RU_124").unwrap();
        assert_eq!(game.account_level, Some(44));
        assert_eq!(game.ahead_of_opponent, Some(true));
        assert_eq!(scout_queue(Some(440)), (440, "RANKED_FLEX_SR"));
        assert_eq!(scout_queue(Some(450)), (420, "RANKED_SOLO_5x5"));
    }

    #[test]
    fn account_team_totals_require_complete_stats_and_support_both_objective_formats() {
        let members = vec![json!({"teamId":100, "goldEarned":10200,"kills":3}); 5];
        let mut game = json!({
            "participants":members,
            "teams":[
                {"teamId":200,"towerKills":3,"dragonKills":0,"baronKills":1},
                {"teamId":100,"objectives":{"champion":{"kills":16},"tower":{"kills":9},"dragon":{"kills":4}}}
            ]
        });
        game["participants"]
            .as_array_mut()
            .unwrap()
            .push(json!({"teamId":200,"goldEarned":8200}));
        let parse = |game: &Value| match_teams(game, &match_participants(game, "own"));
        let teams = parse(&game);
        assert_eq!(teams[0].gold, Some(51000));
        assert_eq!(teams[0].kills, Some(16));
        assert_eq!(teams[0].towers, Some(9));
        assert_eq!(teams[0].dragons, Some(4));
        assert_eq!(teams[0].barons, None);
        assert_eq!(teams[1].gold, None);
        assert_eq!(teams[1].towers, Some(3));
        assert_eq!(teams[1].dragons, Some(0));
        assert_eq!(teams[1].barons, Some(1));
        game["teams"] = Value::Null;
        game["participants"][2]["goldEarned"] = Value::Null;
        let teams = parse(&game);
        assert_eq!(teams[0].gold, None);
        assert_eq!(teams[0].kills, Some(15));
    }

    #[test]
    fn account_scoreboard_uses_match_v5_stats_without_exposing_puuids() {
        let info = json!({"participants":[
            {"puuid":"private", "teamId":200, "riotIdGameName":"Alpha", "riotIdTagline":"RU1",
             "championName":"Ahri", "win":true, "champLevel":17, "totalDamageDealtToChampions":23210,
             "totalDamageTaken":16450, "goldEarned":14400, "item0":3089, "item6":3364,
             "totalMinionsKilled":150, "neutralMinionsKilled":12},
            {"puuid":"b", "teamId":100, "win":false, "championName":"Lux"}
        ]});
        let players = serde_json::to_value(match_participants(&info, "private")).unwrap();
        assert!(!players.to_string().contains("private"));
        assert_eq!(players[0]["name"], "Alpha#RU1");
        assert_eq!(players[0]["damage"], 23210);
        assert_eq!(players[0]["damageTaken"], 16450);
        assert_eq!(players[0]["gold"], 14400);
        assert_eq!(players[0]["cs"], 162);
        assert_eq!(players[0]["level"], 17);
        assert_eq!(players[0]["teamId"], 200);
        assert_eq!(players[0]["isMe"], true);
        assert_eq!(players[1]["champion"], "Lux");
        assert!(players[1]["damage"].is_null());
    }

    #[test]
    fn match_history_finds_only_the_opponent_in_the_same_role() {
        let info = json!({
            "mapId": 11,
            "gameVersion": "16.23.400.01",
            "gameStartTimestamp": 1_800_000_000_000_u64,
            "gameEndTimestamp": 1_800_001_680_000_u64,
            "gameDuration": 1680,
            "queueId": 420,
            "participants": [
                {"puuid":"a","teamId":100,"teamPosition":"TOP","championName":"Aatrox","item0":6610,
                    "item6":3364,"totalMinionsKilled":189,"neutralMinionsKilled":7,"win":true},
                {"puuid":"b","teamId":100,"teamPosition":"TOP","championName":"Garen"},
                {"puuid":"c","teamId":200,"teamPosition":"TOP","championName":"Renekton"}
            ],
            "teams": [
                {"teamId":200,"objectives":{"champion":{"kills":20}}},
                {"teamId":100,"objectives":{"champion":{"kills":30}}}
            ]
        });
        let record = recent(&info, "a", "RU_123").unwrap();
        assert_eq!(record.lane_opponent, "Renekton");
        assert_eq!(record.patch, "16.23");
        assert_eq!(record.items, vec![6610]);
        assert_eq!(record.trinket, Some(3364));
        assert_eq!(record.cs, Some(196));
        assert_eq!(record.team_kills, Some(30));
        assert_eq!(record.id, "RU_123");
        assert_eq!(record.started_at, Some(1_800_000_000_000));
        assert_eq!(record.duration_seconds, Some(1680));
        assert_eq!(record.queue_id, 420);
    }

    #[test]
    fn match_duration_supports_legacy_milliseconds_and_missing_values() {
        assert_eq!(
            match_duration_seconds(&json!({"gameDuration": 1_680_500})),
            Some(1680)
        );
        assert_eq!(match_duration_seconds(&json!({"gameDuration": 0})), None);
        assert_eq!(match_duration_seconds(&Value::Null), None);
    }

    #[cfg(windows)]
    #[test]
    fn dpapi_protects_and_restores_fixture() {
        let plain = b"fixture only";
        let protected = crypt(plain, true).unwrap();
        assert!(!protected.windows(plain.len()).any(|part| part == plain));
        assert_eq!(&*crypt(&protected, false).unwrap(), plain);
    }
}
