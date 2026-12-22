mod cache;
mod client;
mod metrics;
mod opgg;
mod riot;

use reqwest::{Client, Url, redirect::Policy};
use std::{
    collections::{BTreeSet, HashMap},
    path::PathBuf,
    time::Duration,
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{Mutex, watch};
use zeroize::Zeroizing;

const PREPARATION_LOG: &str = "preparation.jsonl";

#[derive(Clone)]
struct RankRequest {
    account: client::AccountIdentity,
    revision: u64,
    ids: Vec<Option<riot::RankId>>,
}

#[derive(Default)]
struct RankRequests {
    next: u64,
    entries: std::collections::BTreeMap<u64, RankRequest>,
}

impl RankRequests {
    fn register(
        &mut self,
        game: &mut riot::Recent,
        account: &client::AccountIdentity,
        revision: u64,
    ) {
        if !game.participants.iter().any(|p| p.rank_id.is_some()) {
            return;
        }
        self.next += 1;
        game.rank_request = Some(self.next);
        let ids = game
            .participants
            .iter_mut()
            .map(|p| p.rank_id.take())
            .collect();
        self.entries.insert(
            self.next,
            RankRequest {
                account: account.clone(),
                revision,
                ids,
            },
        );
        if self.entries.len() > 64 {
            self.entries.pop_first();
        }
    }
}

#[tauri::command]
async fn match_ranks(
    state: State<'_, Dozor>,
    request_id: u64,
) -> Result<HashMap<usize, Option<riot::Rank>>, riot::Issue> {
    let request = state
        .rank_requests
        .lock()
        .await
        .entries
        .get(&request_id)
        .cloned()
        .ok_or(riot::Issue::NotFound)?;
    let mut local = Vec::new();
    let mut ranks = HashMap::new();
    for (index, id) in request.ids.into_iter().enumerate() {
        match id {
            Some(riot::RankId::Local(id)) => local.push((index, id)),
            Some(riot::RankId::Riot(id)) => {
                if let Some(rank) = state
                    .riot
                    .solo_rank(&request.account.platform, &id, request.revision)
                    .await
                {
                    ranks.insert(index, rank);
                }
            }
            None => {}
        }
    }
    ranks.extend(client::local_ranks(&state.local, &request.account, &local, &state.cache).await);
    Ok(ranks)
}

struct Dozor {
    rank_requests: Mutex<RankRequests>,
    local: Client,
    riot: riot::Riot,
    opgg: Mutex<opgg::Opgg>,
    key_path: PathBuf,
    current: Mutex<client::Snapshot>,
    polling: Mutex<()>,
    game_changed: watch::Sender<()>,
    cache: cache::Cache,
    month_queue: Mutex<()>,
    history_queue: Mutex<()>,
    preparation: watch::Sender<client::PreparationSettings>,
}

#[tauri::command]
fn set_preparation(
    state: State<'_, Dozor>,
    settings: client::PreparationSettings,
) -> Result<(), riot::Issue> {
    state
        .preparation
        .send(settings)
        .map_err(|_| riot::Issue::Unavailable)
}

#[tauri::command]
fn show_preparation_log(app: AppHandle) -> Result<(), riot::Issue> {
    let path = app
        .path()
        .app_local_data_dir()
        .map_err(|_| riot::Issue::Unavailable)?
        .join(PREPARATION_LOG);
    if !path.is_file() {
        return Err(riot::Issue::NotFound);
    }
    app.opener()
        .reveal_item_in_dir(path)
        .map_err(|_| riot::Issue::Unavailable)
}

#[tauri::command]
async fn client_snapshot(state: State<'_, Dozor>) -> Result<serde_json::Value, riot::Issue> {
    let _poll = state.polling.lock().await;
    metrics::report();
    let _timer = metrics::SNAPSHOT.start();
    let previous = state.current.lock().await.clone();
    let next = client::snapshot(&state.local, &previous).await;
    let result = serde_json::to_value(&next).map_err(|_| riot::Issue::Unavailable);
    let game_changed = previous.game.as_ref().map(|g| &g.id) != next.game.as_ref().map(|g| &g.id);
    let completed = next.post_game.as_ref().is_some_and(|game| {
        previous
            .post_game
            .as_ref()
            .is_none_or(|old| game.game_id != old.game_id)
    });
    if completed {
        state.riot.invalidate_profiles().await;
    }
    let mut current = state.current.lock().await;
    *current = next;
    if game_changed {
        state.game_changed.send_replace(());
    }
    result
}

#[tauri::command]
async fn key_status(state: State<'_, Dozor>) -> Result<riot::KeyStatus, riot::Issue> {
    Ok(state.riot.status().await)
}

#[tauri::command]
async fn save_key(state: State<'_, Dozor>, key: String) -> Result<riot::KeyStatus, riot::Issue> {
    state.riot.save(&state.key_path, Zeroizing::new(key)).await
}

#[tauri::command]
async fn check_key(state: State<'_, Dozor>) -> Result<riot::KeyStatus, riot::Issue> {
    let platform = state.current.lock().await.platform.clone();
    state.riot.check(&platform).await
}

#[tauri::command]
async fn scout_ranks(
    state: State<'_, Dozor>,
    game_id: String,
    revision: u64,
    progress: tauri::ipc::Channel<(String, riot::ScoutRank)>,
) -> Result<HashMap<String, riot::ScoutRank>, riot::Issue> {
    let mut changed = state.game_changed.subscribe();
    let (platform, game, account) = {
        let current = state.current.lock().await;
        let game = current
            .game
            .as_ref()
            .filter(|game| game.id == game_id)
            .ok_or(riot::Issue::NotFound)?;
        (
            current.platform.clone(),
            game.clone(),
            current.account_identity.clone(),
        )
    };
    let job = state
        .riot
        .scout_ranks(&platform, &game, account.as_ref(), revision, &progress);
    futures_util::pin_mut!(job);
    match futures_util::future::select(job, Box::pin(changed.changed())).await {
        futures_util::future::Either::Left((result, _)) => result,
        futures_util::future::Either::Right(_) => Err(riot::Issue::NotFound),
    }
}

#[tauri::command]
async fn post_game_details(
    state: State<'_, Dozor>,
    game_id: u64,
) -> Result<riot::Recent, riot::Issue> {
    let account = {
        let current = state.current.lock().await;
        current
            .post_game
            .as_ref()
            .filter(|g| g.game_id == game_id)
            .ok_or(riot::Issue::NotFound)?;
        current
            .account_identity
            .clone()
            .ok_or(riot::Issue::NotFound)?
    };
    let mut game = client::post_game_details(&state.local, &account, game_id, &state.cache)
        .await
        .ok_or(riot::Issue::NotFound)?;
    state
        .rank_requests
        .lock()
        .await
        .register(&mut game, &account, 0);
    Ok(game)
}

#[tauri::command]
async fn opgg_score_history(
    state: State<'_, Dozor>,
    account: client::AccountIdentity,
    latest: bool,
) -> Result<Vec<opgg::Game>, riot::Issue> {
    tokio::time::timeout(Duration::from_secs(9), async {
        state
            .opgg
            .lock()
            .await
            .score_history(&account, latest)
            .await
    })
    .await
    .map_err(|_| riot::Issue::Unavailable)?
}

#[tauri::command]
async fn opgg_scores(
    state: State<'_, Dozor>,
    platform: String,
    game_id: String,
    created_at: String,
) -> Result<Vec<opgg::Score>, riot::Issue> {
    tokio::time::timeout(Duration::from_secs(7), async {
        state
            .opgg
            .lock()
            .await
            .scores(&platform, &game_id, &created_at)
            .await
    })
    .await
    .map_err(|_| riot::Issue::Unavailable)?
}

#[tauri::command]
async fn opgg_rank(
    state: State<'_, Dozor>,
    game_id: String,
    slot: String,
) -> Result<Option<riot::Rank>, riot::Issue> {
    let mut opgg = state.opgg.lock().await;
    let (platform, player, flex) = {
        let current = state.current.lock().await;
        let game = current
            .game
            .as_ref()
            .filter(|g| g.id == game_id)
            .ok_or(riot::Issue::NotFound)?;
        let player = game
            .scout_players()
            .find(|p| p.slot == slot)
            .ok_or(riot::Issue::NotFound)?;
        (
            current.platform.clone(),
            player.clone(),
            game.queue_id == Some(440),
        )
    };
    opgg.rank(&platform, &player.game_name, &player.tag_line, flex)
        .await
}

#[tauri::command]
async fn opgg_draft(
    state: State<'_, Dozor>,
    query: opgg::DraftQuery,
) -> Result<opgg::DraftData, riot::Issue> {
    let key = query.pair_key();
    if let Some(key) = key
        && let Some(data) = state.cache.read(key).await
        && let Ok(rows) = serde_json::from_value(data)
    {
        return Ok(opgg::DraftData::Pairs(rows));
    }
    let result = state.opgg.lock().await.draft(query).await?;
    if let Some(key) = key
        && let opgg::DraftData::Pairs(rows) = &result
        && !rows.is_empty()
        && let Ok(data) = serde_json::to_value(rows)
    {
        state
            .cache
            .save(key, data, Duration::from_secs(12 * 3600))
            .await;
    }
    Ok(result)
}

#[tauri::command]
async fn opgg_matchup(
    state: State<'_, Dozor>,
    query: opgg::Matchup,
) -> Result<opgg::Guide, riot::Issue> {
    let key = cache::key(
        b"guide-v1",
        &serde_json::to_string(&query).map_err(|_| riot::Issue::Unavailable)?,
    );
    if let Some(data) = state.cache.read(key).await
        && let Ok(guide) = serde_json::from_value(data)
    {
        return Ok(guide);
    }
    let guide = state.opgg.lock().await.guide(query).await?;
    if let Ok(data) = serde_json::to_value(&guide) {
        state
            .cache
            .save(key, data, Duration::from_secs(12 * 3600))
            .await;
    }
    Ok(guide)
}

#[tauri::command]
async fn player_stats(
    state: State<'_, Dozor>,
    game_id: String,
    slot: String,
    revision: u64,
    full: bool,
) -> Result<riot::MatchHistory, riot::Issue> {
    // Finish one card before starting another, then recheck the active game.
    let _turn = state.history_queue.lock().await;
    let mut changed = state.game_changed.subscribe();
    let (platform, player, queue_id) = {
        let current = state.current.lock().await;
        let game = current
            .game
            .as_ref()
            .filter(|game| game.id == game_id)
            .ok_or(riot::Issue::NotFound)?;
        let player = game
            .scout_players()
            .find(|player| player.slot == slot)
            .ok_or(riot::Issue::NotFound)?;
        (current.platform.clone(), player.clone(), game.queue_id)
    };
    let job = state
        .riot
        .scout_history(&platform, &player, queue_id, revision, full);
    futures_util::pin_mut!(job);
    match futures_util::future::select(job, Box::pin(changed.changed())).await {
        futures_util::future::Either::Left((result, _)) => result,
        futures_util::future::Either::Right(_) => Err(riot::Issue::NotFound),
    }
}

#[tauri::command]
async fn month_history(
    progress: tauri::ipc::Channel<serde_json::Value>,
    state: State<'_, Dozor>,
    account: client::AccountIdentity,
    revision: u64,
) -> Result<riot::month::History, riot::Issue> {
    let _guard = state.month_queue.lock().await;
    state
        .riot
        .month_history(&state.local, &account, revision, &progress)
        .await
}

#[tauri::command]
async fn account_profile(
    state: State<'_, Dozor>,
    platform: String,
    game_name: String,
    tag_line: String,
    revision: u64,
    progress: tauri::ipc::Channel<serde_json::Value>,
) -> Result<riot::Profile, riot::Issue> {
    let account = client::AccountIdentity {
        platform,
        game_name,
        tag_line,
    };
    let profile = client::account_profile(&state.local, &account, &state.cache, &progress).await;
    let mut profile = state.riot.profile(&account, revision, profile).await?;
    let mut requests = state.rank_requests.lock().await;
    for game in &mut profile.history.matches {
        requests.register(game, &account, revision);
    }
    Ok(profile)
}

#[tauri::command]
async fn owned_champions(
    state: State<'_, Dozor>,
    account: client::AccountIdentity,
) -> Result<BTreeSet<u64>, riot::Issue> {
    client::owned_champions(&state.local, &account)
        .await
        .ok_or(riot::Issue::Unavailable)
}

fn valid_external(url: &Url) -> bool {
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    match url.host_str() {
        Some(host @ ("www.leagueofgraphs.com" | "porofessor.gg")) => {
            let segments = url.path_segments().map(Iterator::collect::<Vec<_>>);
            let region = match (host, segments.as_deref()) {
                (
                    "www.leagueofgraphs.com",
                    Some(
                        ["ru", "summoner", region, id]
                        | ["ru", "summoner", region, id, "last-30-days"],
                    ),
                ) if !id.is_empty() => *region,
                ("porofessor.gg", Some(["ru", "live", region, id]))
                    if id
                        .split_once('-')
                        .is_some_and(|(name, tag)| !name.is_empty() && !tag.is_empty()) =>
                {
                    *region
                }
                _ => return false,
            };
            url.query().is_none()
                && matches!(
                    region,
                    "ru" | "euw"
                        | "eune"
                        | "na"
                        | "kr"
                        | "jp"
                        | "br"
                        | "lan"
                        | "las"
                        | "oce"
                        | "tr"
                        | "me"
                        | "sg"
                        | "tw"
                        | "vn"
                )
        }
        Some("www.youtube.com") => {
            url.path() == "/results"
                && matches!(url.query_pairs().collect::<Vec<_>>().as_slice(),
                [(key, value)] if key == "search_query" && riot::valid_part(value, 150))
        }
        Some("developer.riotgames.com") => url.path() == "/" && url.query().is_none(),
        _ => false,
    }
}

#[tauri::command]
async fn open_reference(app: AppHandle, url: String) -> Result<(), riot::Issue> {
    let url = Url::parse(&url)
        .ok()
        .filter(valid_external)
        .ok_or(riot::Issue::Unavailable)?;
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|_| riot::Issue::Unavailable)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app.path().app_local_data_dir()?;
            let key_path = data_dir.join("riot-key.dpapi");
            let local = Client::builder()
                .no_proxy()
                .redirect(Policy::none())
                .danger_accept_invalid_certs(true)
                .timeout(Duration::from_millis(800))
                .build()?;
            let remote = Client::builder()
                .redirect(Policy::none())
                .timeout(Duration::from_secs(5))
                .build()?;
            let (preparation, settings) = watch::channel(client::PreparationSettings::default());
            tauri::async_runtime::spawn(client::prepare_matches(
                local.clone(),
                settings,
                data_dir.join(PREPARATION_LOG),
            ));
            let cache = cache::Cache::open(&data_dir);
            app.manage(Dozor {
                polling: Mutex::default(),
                game_changed: watch::channel(()).0,
                cache: cache.clone(),
                local,
                opgg: Mutex::new(opgg::Opgg::new(remote.clone())),
                riot: riot::Riot::new(remote, &key_path, cache),
                key_path,
                current: Mutex::default(),
                month_queue: Mutex::default(),
                history_queue: Mutex::default(),
                rank_requests: Mutex::default(),
                preparation,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            client_snapshot,
            set_preparation,
            show_preparation_log,
            key_status,
            save_key,
            check_key,
            scout_ranks,
            post_game_details,
            match_ranks,
            opgg_score_history,
            opgg_scores,
            opgg_rank,
            opgg_matchup,
            opgg_draft,
            player_stats,
            month_history,
            account_profile,
            owned_champions,
            open_reference
        ])
        .run(tauri::generate_context!())
        .expect("failed to run LoL Dozor");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn main_window_permits_post_game_requests() {
        let main: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
        let permissions = main["permissions"].as_array().unwrap();
        for command in [
            "match_ranks",
            "post_game_details",
            "opgg_score_history",
            "opgg_scores",
        ] {
            let permission = format!("allow-{}", command.replace('_', "-"));
            assert!(permissions.iter().any(|p| p == &permission), "{permission}");
        }
    }

    #[test]
    fn opener_allows_only_expected_https_destinations() {
        for (value, allowed) in [
            (
                "https://www.leagueofgraphs.com/ru/summoner/ru/Fixture+Player-SAMPLE",
                true,
            ),
            (
                "https://www.leagueofgraphs.com/ru/summoner/ru/Добрая+Лулу-meow/last-30-days",
                true,
            ),
            (
                "https://www.leagueofgraphs.com/ru/summoner/ru/Player-Tag?url=https://example.com",
                false,
            ),
            (
                "https://www.leagueofgraphs.com/ru/summoner/ru/Player-Tag/extra",
                false,
            ),
            (
                "https://porofessor.gg/ru/live/eune/Fixture+Player-SAMPLE",
                true,
            ),
            (
                "https://porofessor.gg/ru/live/na/Player-Tag?url=https://example.com",
                false,
            ),
            ("https://porofessor.gg/ru/live/elsewhere/Player-Tag", false),
            ("https://porofessor.gg/ru/summoner/na/Player-Tag", false),
            ("https://porofessor.gg/ru/live/na/Player-", false),
            (
                "https://www.youtube.com/results?search_query=Aatrox+vs+Renekton",
                true,
            ),
            (
                "https://www.youtube.com/redirect?q=https%3A%2F%2Fexample.com",
                false,
            ),
            ("https://developer.riotgames.com@host.example/", false),
            ("file:///C:/Windows/System32/cmd.exe", false),
        ] {
            assert_eq!(
                valid_external(&Url::parse(value).unwrap()),
                allowed,
                "{value}"
            );
        }
    }
}
