mod client;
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

struct Dozor {
    local: Client,
    riot: riot::Riot,
    opgg: Mutex<opgg::Opgg>,
    key_path: PathBuf,
    current: Mutex<client::Snapshot>,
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
    let mut current = state.current.lock().await;
    *current = client::snapshot(&state.local, &current).await;
    serde_json::to_value(&*current).map_err(|_| riot::Issue::Unavailable)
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
) -> Result<HashMap<String, riot::ScoutRank>, riot::Issue> {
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
    state
        .riot
        .scout_ranks(&platform, &game, account.as_ref(), revision)
        .await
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
    state.opgg.lock().await.draft(query).await
}

#[tauri::command]
async fn opgg_matchup(
    state: State<'_, Dozor>,
    query: opgg::Matchup,
) -> Result<opgg::Guide, riot::Issue> {
    state.opgg.lock().await.guide(query).await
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
    state
        .riot
        .scout_history(&platform, &player, queue_id, revision, full)
        .await
}

#[tauri::command]
async fn account_profile(
    state: State<'_, Dozor>,
    platform: String,
    game_name: String,
    tag_line: String,
    revision: u64,
) -> Result<riot::Profile, riot::Issue> {
    let account = client::AccountIdentity {
        platform,
        game_name,
        tag_line,
    };
    let profile = client::account_profile(&state.local, &account).await;
    state.riot.profile(&account, revision, profile).await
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
            app.manage(Dozor {
                local,
                opgg: Mutex::new(opgg::Opgg::new(remote.clone())),
                riot: riot::Riot::new(remote, &key_path),
                key_path,
                current: Mutex::default(),
                history_queue: Mutex::default(),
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
            opgg_rank,
            opgg_matchup,
            opgg_draft,
            player_stats,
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
