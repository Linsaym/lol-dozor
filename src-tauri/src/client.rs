mod post_game;
mod preparation;
mod profile;

pub use preparation::{PreparationSettings, prepare_matches};
pub use profile::{account_profile, local_ranks, month_games, owned_champions, post_game_details};

use reqwest::{Client, Method, RequestBuilder, Url};
use serde::Serialize;
use serde_json::Value;
use std::{collections::BTreeSet, env, fs, path::PathBuf};

use post_game::PostGame;

const GAMEFLOW_PHASE: &str = "/lol-gameflow/v1/gameflow-phase";
const GAMEFLOW_SESSION: &str = "/lol-gameflow/v1/session";
const CURRENT_SUMMONER: &str = "/lol-summoner/v1/current-summoner";
const CHAMP_SELECT_SESSION: &str = "/lol-champ-select/v1/session";
const PICKABLE_CHAMPIONS: &str = "/lol-champ-select/v1/pickable-champion-ids";

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Player {
    pub slot: String,
    pub team: u64,
    pub champion_id: u64,
    pub champion: String,
    pub game_name: String,
    pub tag_line: String,
    pub role: String,
    pub is_me: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Kda {
    kills: u64,
    deaths: u64,
    assists: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlayerPerformance {
    kda: Option<Kda>,
    cs: Option<u64>,
    items: Vec<u64>,
}

#[derive(Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountIdentity {
    pub platform: String,
    pub game_name: String,
    pub tag_line: String,
}

impl AccountIdentity {
    fn from_client(me: &Value, platform: String) -> Option<Self> {
        let (game_name, tag_line) = riot_id(me);
        if platform.is_empty()
            || !crate::riot::valid_part(&game_name, 64)
            || !crate::riot::valid_part(&tag_line, 32)
        {
            return None;
        }
        Some(Self {
            platform,
            game_name,
            tag_line,
        })
    }

    fn matches(&self, other: &Self) -> bool {
        self.platform == other.platform
            && self.game_name.to_lowercase() == other.game_name.to_lowercase()
            && self.tag_line.to_lowercase() == other.tag_line.to_lowercase()
    }
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    #[serde(skip)]
    connection: Option<crate::cache::Key>,
    #[serde(skip)]
    summoner: Option<(std::time::Instant, Value)>,
    #[serde(skip)]
    session: Option<(std::time::Instant, Value)>,
    #[serde(skip)]
    pickable: Option<(std::time::Instant, Value)>,
    #[serde(skip)]
    live_context: Option<(std::time::Instant, Value)>,
    connected: bool,
    phase: String,
    pub platform: String,
    account: String,
    pub account_identity: Option<AccountIdentity>,
    pub game: Option<Game>,
    draft: Option<Draft>,
    draft_context: Option<u64>,
    pub post_game: Option<PostGame>,
    #[serde(skip)]
    gameflow_game_id: Option<u64>,
    #[serde(skip)]
    draft_generation: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Draft {
    role: String,
    my_champion: Option<u64>,
    ban_complete: bool,
    locked: bool,
    allies: Vec<DraftAlly>,
    enemies: BTreeSet<u64>,
    banned: BTreeSet<u64>,
    pickable: Option<BTreeSet<u64>>,
    duplicate_picks: bool,
    runes: Option<RunePage>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RunePage {
    name: String,
    styles: Vec<String>,
    perks: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DraftAlly {
    champion: u64,
    role: String,
    locked: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    pub id: String,
    queue: String,
    pub queue_id: Option<u64>,
    map: String,
    pub scouting_ready: bool,
    pub players: Vec<Player>,
}

impl Game {
    pub fn scout_players(&self) -> impl Iterator<Item = &Player> {
        let ready = self.scouting_ready && self.players.iter().any(|player| player.is_me);
        self.players.iter().filter(move |player| {
            ready
                && crate::riot::valid_part(&player.game_name, 64)
                && crate::riot::valid_part(&player.tag_line, 32)
        })
    }
}

struct Lockfile {
    port: u16,
    password: String,
}

fn parse_lockfile(value: &str) -> Option<Lockfile> {
    let [process, pid, port, password, protocol] = value
        .trim()
        .split(':')
        .collect::<Vec<_>>()
        .try_into()
        .ok()?;
    if process != "LeagueClient"
        || protocol != "https"
        || pid.parse::<u32>().ok()? == 0
        || password.is_empty()
        || !password
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    let port = port.parse().ok()?;
    (port != 0).then(|| Lockfile {
        port,
        password: password.to_owned(),
    })
}

fn lockfiles() -> Vec<Lockfile> {
    let mut folders = Vec::new();
    if let Some(root) = env::var_os("ProgramData") {
        let riot = PathBuf::from(root).join("Riot Games");
        if let Ok(installs) = fs::read(riot.join("RiotClientInstalls.json"))
            && let Ok(installs) = serde_json::from_slice::<Value>(&installs)
            && let Some(clients) = installs["associated_client"].as_object()
        {
            folders.extend(clients.keys().map(PathBuf::from));
        }
    }
    folders.push(PathBuf::from(r"C:\Riot Games\League of Legends"));
    let mut seen = BTreeSet::new();
    folders
        .into_iter()
        .filter(|dir| seen.insert(dir.to_string_lossy().to_ascii_lowercase()))
        .filter_map(|dir| fs::read_to_string(dir.join("lockfile")).ok())
        .filter_map(|contents| parse_lockfile(&contents))
        .collect()
}

fn lcu_request(client: &Client, lock: &Lockfile, method: Method, path: &str) -> RequestBuilder {
    client
        .request(method, format!("https://127.0.0.1:{}{path}", lock.port))
        .basic_auth("riot", Some(&lock.password))
}

async fn lcu(client: &Client, lock: &Lockfile, path: &str) -> Option<Value> {
    request_json(lcu_request(client, lock, Method::GET, path)).await
}

async fn request_json(request: RequestBuilder) -> Option<Value> {
    let _timer = crate::metrics::LOCAL.start();
    request
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()
}

struct PhaseSample {
    connection: crate::cache::Key,
    at: std::time::Instant,
    phase: Value,
}

async fn current_lcu(client: &Client) -> Option<(Lockfile, Value)> {
    // One short-lived sample per lockfile. Action checks always read their own fresh session.
    static SAMPLE: tokio::sync::Mutex<Option<PhaseSample>> = tokio::sync::Mutex::const_new(None);
    let mut sample = SAMPLE.lock().await;
    for lock in lockfiles() {
        let connection = crate::cache::key(lock.password.as_bytes(), &lock.port.to_string());
        if let Some(last) = sample.as_ref()
            && last.connection == connection
            && last.at.elapsed() < std::time::Duration::from_millis(800)
        {
            crate::metrics::LOCAL.hit();
            return Some((lock, last.phase.clone()));
        }
        if let Some(phase) = lcu(client, &lock, GAMEFLOW_PHASE).await {
            *sample = Some(PhaseSample {
                connection,
                at: std::time::Instant::now(),
                phase: phase.clone(),
            });
            return Some((lock, phase));
        }
    }
    *sample = None;
    None
}

pub fn string(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().to_owned()
}

pub(crate) fn riot_id(value: &Value) -> (String, String) {
    for key in ["riotId", "summonerName"] {
        if let Some((name, tag)) = value[key].as_str().and_then(|value| value.rsplit_once('#')) {
            return (name.to_owned(), tag.to_owned());
        }
    }
    if let Some(name) = value["riotIdGameName"].as_str().filter(|s| !s.is_empty()) {
        let tag = value["riotIdTagLine"]
            .as_str()
            .or_else(|| value["riotIdTagline"].as_str())
            .unwrap_or_default();
        return (name.to_owned(), tag.to_owned());
    }
    if !string(value, "gameName").is_empty() {
        return (string(value, "gameName"), string(value, "tagLine"));
    }
    (string(value, "summonerName"), String::new())
}

fn same_summoner(row: &Value, me: &Value) -> bool {
    row["puuid"]
        .as_str()
        .filter(|id| !id.is_empty())
        .map_or_else(
            || {
                ["summonerId", "accountId"]
                    .into_iter()
                    .any(|key| row[key].as_u64().is_some_and(|id| id > 0) && row[key] == me[key])
            },
            |id| me["puuid"] == id,
        )
}

fn platform(value: &str) -> String {
    match value.to_ascii_uppercase().as_str() {
        "RU" => "ru",
        "EUW" | "EUW1" => "euw1",
        "EUNE" | "EUN" | "EUN1" => "eun1",
        "NA" | "NA1" => "na1",
        "KR" => "kr",
        "JP" | "JP1" => "jp1",
        "BR" | "BR1" => "br1",
        "LAN" | "LA1" => "la1",
        "LAS" | "LA2" => "la2",
        "OCE" | "OC1" => "oc1",
        "TR" | "TR1" => "tr1",
        "ME" | "ME1" => "me1",
        "PH" | "PH2" => "ph2",
        "SG" | "SEA" | "SG2" => "sg2",
        "TH" | "TH2" => "th2",
        "TW" | "TW2" => "tw2",
        "VN" | "VN2" => "vn2",
        _ => "",
    }
    .to_owned()
}

fn session_players(session: &Value, me: &Value) -> Vec<Player> {
    let mut players = Vec::new();
    let (my_name, my_tag) = riot_id(me);
    for (team, field) in [(100, "teamOne"), (200, "teamTwo")] {
        if let Some(roster) = session["gameData"][field].as_array() {
            for (index, row) in roster.iter().enumerate() {
                let (mut game_name, mut tag_line) = riot_id(row);
                let is_me = same_summoner(row, me)
                    || (!tag_line.is_empty() && game_name == my_name && tag_line == my_tag);
                if is_me && tag_line.is_empty() {
                    game_name.clone_from(&my_name);
                    tag_line.clone_from(&my_tag);
                }
                players.push(Player {
                    slot: format!("{team}-{index}"),
                    team,
                    champion_id: row["championId"].as_u64().unwrap_or_default(),
                    game_name,
                    tag_line,
                    is_me,
                    role: string(row, "selectedPosition"),
                    ..Player::default()
                });
            }
        }
    }
    players
}

fn live_players(live: &Value, session: &[Player], me: &Value) -> Vec<Player> {
    let active_name = riot_id(&live["activePlayer"]);
    let me_name = riot_id(me);
    let mut used = Vec::new();
    live["allPlayers"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(i, row)| {
            let (mut game_name, mut tag_line) = riot_id(row);
            if row["isBot"] == true {
                tag_line.clear();
            }
            let team = if row["team"] == "ORDER" { 100 } else { 200 };
            let raw = string(row, "rawChampionName");
            let champion = raw
                .strip_prefix("game_character_displayname_")
                .unwrap_or(&raw)
                .to_owned();
            let same_id = |p: &Player| {
                !tag_line.is_empty() && p.game_name == game_name && p.tag_line == tag_line
            };
            let matched = session
                .iter()
                .find(|p| p.team == team && !used.contains(&p.slot) && same_id(p));
            let is_me = matched.is_some_and(|p| p.is_me)
                || (!game_name.is_empty()
                    && [
                        (active_name.0.as_str(), active_name.1.as_str()),
                        (me_name.0.as_str(), me_name.1.as_str()),
                    ]
                    .contains(&(game_name.as_str(), tag_line.as_str())));
            if let Some(p) = matched {
                used.push(p.slot.clone());
            }
            if is_me && tag_line.is_empty() && !me_name.1.is_empty() {
                game_name.clone_from(&me_name.0);
                tag_line.clone_from(&me_name.1);
            }
            let role = string(row, "position");
            Player {
                slot: matched.map_or_else(|| format!("live-{team}-{i}"), |p| p.slot.clone()),
                team,
                champion,
                champion_id: matched.map_or(0, |p| p.champion_id),
                game_name,
                tag_line,
                role: if role.is_empty() {
                    matched.map_or(role, |p| p.role.clone())
                } else {
                    role
                },
                is_me,
            }
        })
        .collect()
}

fn rune_page(page: &Value) -> Option<RunePage> {
    let name = page["name"].as_str()?.trim();
    let selected = page["selectedPerkIds"].as_array()?;
    if name.is_empty() || selected.is_empty() {
        return None;
    }
    let styles = ["primaryStyleName", "secondaryStyleName"]
        .into_iter()
        .map(|key| string(page, key))
        .filter(|value| !value.is_empty())
        .collect();
    let perks = page["uiPerks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|perk| selected.contains(&perk["id"]))
        .map(|perk| string(perk, "name"))
        .filter(|value| !value.is_empty())
        .collect();
    Some(RunePage {
        name: name.to_owned(),
        styles,
        perks,
    })
}

fn champion_id(value: &Value) -> Option<u64> {
    value.as_u64().filter(|&id| id > 0)
}

fn draft_actions(session: &Value) -> impl Iterator<Item = &Value> {
    session["actions"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|turn| turn.as_array().into_iter().flatten())
}

fn draft_bans(session: &Value) -> impl Iterator<Item = u64> {
    let bans = &session["bans"];
    ["myTeamBans", "theirTeamBans"]
        .into_iter()
        .flat_map(|key| bans[key].as_array().into_iter().flatten())
        .filter_map(champion_id)
}

fn parse_draft(session: &Value, pickable: &Value) -> Option<Draft> {
    if session["isSpectating"] == true {
        return None;
    }
    let players = session["myTeam"].as_array()?;
    let my_cell = session["localPlayerCellId"].as_u64()?;
    let me = players.iter().find(|player| player["cellId"] == my_cell)?;
    let finalizing = session["timer"]["phase"] == "FINALIZATION";
    let their_team = session["theirTeam"]
        .as_array()
        .map_or(&[][..], Vec::as_slice);
    let ban_complete = draft_actions(session).any(|action| {
        (action["type"] == "ban" && action["actorCellId"] == my_cell && action["completed"] == true)
            || (action["type"] == "pick"
                && (action["isInProgress"] == true || action["completed"] == true))
    });
    let mut locked_cells = BTreeSet::new();
    let mut enemies = BTreeSet::new();
    for action in draft_actions(session) {
        if action["type"] != "pick" || action["completed"] != true {
            continue;
        }
        let Some(cell) = action["actorCellId"].as_u64() else {
            continue;
        };
        let is_enemy = action["isAllyAction"].as_bool().map_or_else(
            || their_team.iter().any(|player| player["cellId"] == cell),
            |is_ally| !is_ally,
        );
        if is_enemy {
            enemies.extend(champion_id(&action["championId"]));
        } else {
            locked_cells.insert(cell);
        }
    }
    if finalizing {
        enemies.extend(
            their_team
                .iter()
                .filter_map(|player| champion_id(&player["championId"])),
        );
    }
    let ally_champion = |player: &Value| {
        champion_id(&player["championId"]).or_else(|| champion_id(&player["championPickIntent"]))
    };
    let is_locked = |player: &Value| {
        champion_id(&player["championId"]).is_some()
            && (finalizing
                || player["cellId"]
                    .as_u64()
                    .is_some_and(|cell| locked_cells.contains(&cell)))
    };
    let allies = players
        .iter()
        .filter(|player| player["cellId"] != my_cell)
        .filter_map(|player| {
            Some(DraftAlly {
                champion: ally_champion(player)?,
                role: string(player, "assignedPosition"),
                locked: is_locked(player),
            })
        })
        .collect();
    Some(Draft {
        role: string(me, "assignedPosition"),
        my_champion: ally_champion(me),
        ban_complete,
        locked: is_locked(me),
        allies,
        enemies,
        banned: draft_bans(session).collect(),
        pickable: pickable
            .as_array()
            .map(|ids| ids.iter().filter_map(champion_id).collect()),
        duplicate_picks: session["allowDuplicatePicks"] == true,
        runes: None,
    })
}

fn playing(phase: &str) -> bool {
    matches!(phase, "GameStart" | "InProgress" | "Reconnect")
}

fn ending(phase: &str) -> bool {
    matches!(phase, "WaitingForStats" | "PreEndOfGame" | "EndOfGame")
}

pub async fn snapshot(client: &Client, previous: &Snapshot) -> Snapshot {
    let mut state = Snapshot {
        phase: "Disconnected".into(),
        draft_generation: previous.draft_generation,
        ..Snapshot::default()
    };
    let mut session = Value::Null;
    let mut me = Value::Null;
    if let Some((lock, phase)) = current_lcu(client).await {
        state.connected = true;
        state.phase = phase.as_str().unwrap_or("None").to_owned();
        state.connection = Some(crate::cache::key(
            lock.password.as_bytes(),
            &lock.port.to_string(),
        ));
        let same_connection = state.connection == previous.connection;
        if same_connection
            && state.phase == previous.phase
            && previous
                .summoner
                .as_ref()
                .is_some_and(|(at, _)| at.elapsed().as_secs() < 15)
        {
            state.summoner = previous.summoner.clone();
        } else if let Some(data) = lcu(client, &lock, CURRENT_SUMMONER).await {
            state.summoner = Some((std::time::Instant::now(), data));
        }
        me = state
            .summoner
            .as_ref()
            .map(|(_, data)| data.clone())
            .unwrap_or_default();
        state.account = riot_id(&me).0;
        state.platform = if same_connection
            && !previous.platform.is_empty()
            && state.account == previous.account
        {
            previous.platform.clone()
        } else {
            let region = lcu(client, &lock, "/riotclient/region-locale")
                .await
                .unwrap_or_default();
            platform(&string(&region, "region"))
        };
        state.account_identity = AccountIdentity::from_client(&me, state.platform.clone());
        let same_account = state.account_identity.as_ref().is_some_and(|current| {
            previous
                .account_identity
                .as_ref()
                .is_some_and(|account| current.matches(account))
        });
        if state.phase == "ChampSelect" {
            if previous.phase != "ChampSelect" {
                state.draft_generation += 1;
            }
            state.draft_context = Some(state.draft_generation);
            let pickable = async {
                if same_connection
                    && same_account
                    && previous.phase == "ChampSelect"
                    && previous
                        .pickable
                        .as_ref()
                        .is_some_and(|(at, _)| at.elapsed().as_secs() < 4)
                {
                    previous.pickable.clone()
                } else {
                    lcu(client, &lock, PICKABLE_CHAMPIONS)
                        .await
                        .map(|data| (std::time::Instant::now(), data))
                }
            };
            let (draft, available, runes) = futures_util::future::join3(
                lcu(client, &lock, CHAMP_SELECT_SESSION),
                pickable,
                lcu(client, &lock, "/lol-perks/v1/currentpage"),
            )
            .await;
            if let Some(draft) = draft {
                state.pickable = available;
                state.draft = parse_draft(
                    &draft,
                    state
                        .pickable
                        .as_ref()
                        .map(|(_, data)| data)
                        .unwrap_or(&Value::Null),
                );
                if let Some(draft) = state.draft.as_mut() {
                    draft.runes = runes.as_ref().and_then(rune_page);
                }
            }
        } else if playing(&state.phase) || ending(&state.phase) {
            if same_connection
                && same_account
                && previous.phase == state.phase
                && previous.gameflow_game_id.is_some()
                && (previous.game.as_ref().is_some_and(|g| g.scouting_ready)
                    || (ending(&state.phase)
                        && previous.post_game.as_ref().is_some_and(PostGame::complete)))
                && previous
                    .session
                    .as_ref()
                    .is_some_and(|(at, _)| at.elapsed().as_secs() < 30)
            {
                state.session = previous.session.clone();
            } else if let Some(data) = lcu(client, &lock, GAMEFLOW_SESSION).await {
                state.session = Some((std::time::Instant::now(), data));
            }
            session = state
                .session
                .as_ref()
                .map(|(_, data)| data.clone())
                .unwrap_or_default();
            state.gameflow_game_id = session["gameData"]["gameId"].as_u64().filter(|&id| id > 0);
        }
        if ending(&state.phase) && state.account_identity.is_some() {
            if same_account && (playing(&previous.phase) || ending(&previous.phase)) {
                state.gameflow_game_id = state.gameflow_game_id.or(previous.gameflow_game_id);
            }
            let stable = same_connection
                && same_account
                && previous.phase == state.phase
                && previous
                    .post_game
                    .as_ref()
                    .is_some_and(|g| Some(g.game_id) == state.gameflow_game_id && g.complete());
            let latest = if stable {
                None
            } else {
                post_game::fetch(client, &lock, &me, state.gameflow_game_id).await
            };
            state.post_game = if same_account && ending(&previous.phase) {
                post_game::latest(latest, previous.post_game.as_ref(), state.gameflow_game_id)
            } else {
                latest
            };
            if let Some(result) = &state.post_game {
                state.gameflow_game_id = Some(result.game_id);
            }
        } else if same_account && !playing(&state.phase) && state.phase != "ChampSelect" {
            state.post_game = previous.post_game.clone();
        }
    }
    if !state.connected || playing(&state.phase) {
        let context = previous.live_context.as_ref().filter(|(at, _)| {
            at.elapsed().as_secs() < 30
                && state.gameflow_game_id.is_some()
                && state.gameflow_game_id == previous.gameflow_game_id
                && state.connection == previous.connection
                && state.account == previous.account
        });
        let live = if let Some((at, data)) = context
            && let Some(players) =
                request_json(client.get("https://127.0.0.1:2999/liveclientdata/playerlist"))
                    .await
                    .filter(|v| v.as_array().is_some_and(|p| !p.is_empty()))
        {
            state.live_context = Some((*at, data.clone()));
            let mut live = data.clone();
            live["allPlayers"] = players;
            live
        } else {
            let live = live_data(client).await;
            if live["allPlayers"].is_array() && live["activePlayer"].is_object() {
                state.live_context = Some((
                    std::time::Instant::now(),
                    serde_json::json!({"activePlayer":live["activePlayer"],"gameData":live["gameData"]}),
                ));
            }
            live
        };
        let mut players = session_players(&session, &me);
        let live_roster = live_players(&live, &players, &me);
        let scouting_ready = !live_roster.is_empty();
        if scouting_ready {
            state.phase = "InProgress".into();
            players = live_roster;
        }
        if !players.is_empty() {
            let data = &session["gameData"];
            let id = state.gameflow_game_id.map_or_else(
                || {
                    players
                        .iter()
                        .map(|p| format!("{}#{}", p.game_name, p.tag_line))
                        .collect::<Vec<_>>()
                        .join("|")
                },
                |id| id.to_string(),
            );
            let queue_id = data["queue"]["id"].as_u64();
            let queue = match queue_id {
                Some(420) => "Ранговая · Solo/Duo".into(),
                Some(440) => "Ранговая · Flex".into(),
                Some(450) => "ARAM".into(),
                _ if live["gameData"]["gameMode"] == "ARAM" => "ARAM".into(),
                _ => "Активная игра".into(),
            };
            let map = match live["gameData"]["mapNumber"]
                .as_u64()
                .or_else(|| data["queue"]["mapId"].as_u64())
            {
                Some(11) => "Ущелье призывателей",
                Some(12) => "Воющая бездна",
                _ => "League of Legends",
            }
            .into();
            state.game = Some(Game {
                id,
                queue,
                queue_id,
                map,
                scouting_ready,
                players,
            });
        }
    }
    if playing(&state.phase)
        && (previous.phase == "ChampSelect"
            || previous
                .game
                .as_ref()
                .is_none_or(|old| state.game.as_ref().is_none_or(|new| old.id == new.id)))
    {
        state.draft_context = previous.draft_context;
    }
    state
}

async fn live_data(client: &Client) -> Value {
    let _timer = crate::metrics::LOCAL.start();
    let url = Url::parse("https://127.0.0.1:2999/liveclientdata/allgamedata").expect("static URL");
    if let Ok(response) = client.get(url).send().await
        && let Ok(response) = response.error_for_status()
    {
        return response.json().await.unwrap_or_default();
    }
    Value::Null
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn lockfile_requires_loopback_port_credentials_and_https() {
        assert_eq!(
            parse_lockfile("LeagueClient:22:53421:fixture_token:https")
                .unwrap()
                .port,
            53421
        );
        assert!(parse_lockfile("LeagueClient:22:53421:fixture_token:http").is_none());
        assert!(parse_lockfile("LeagueClient:22:localhost:fixture_token:https").is_none());
    }

    #[test]
    fn live_roster_preserves_confirmed_identity_and_team() {
        let me = json!({"gameName":"Alpha","tagLine":"RU1","puuid":"fixture"});
        let session = json!({"gameData":{"teamOne":[{"riotId":"Alpha#RU1","championId":266,"puuid":"fixture"}]}});
        let live = json!({"allPlayers":[{"team":"ORDER","riotIdGameName":"Alpha","riotIdTagLine":"RU1","rawChampionName":"game_character_displayname_Aatrox","position":"TOP"}]});
        let players = live_players(&live, &session_players(&session, &me), &me);
        assert_eq!(players[0].champion_id, 266);
        assert_eq!(players[0].champion, "Aatrox");
        assert_eq!(players[0].team, 100);
        assert!(players[0].is_me);
    }

    #[test]
    fn scouting_includes_visible_players_from_both_teams_only_during_play() {
        let live = json!({"allPlayers":[
            {"team":"ORDER","riotId":"Me#RU1"},
            {"team":"ORDER","riotId":"Ally#RU1"},
            {"team":"CHAOS","riotId":"Enemy#RU1"},
            {"team":"ORDER","summonerName":"Hidden"},
            {"team":"CHAOS","isBot":true,"riotId":"Bot#RU1"}
        ]});
        let mut game = Game {
            id: "123".into(),
            queue: "Solo/Duo".into(),
            queue_id: Some(420),
            map: String::new(),
            scouting_ready: false,
            players: live_players(&live, &[], &json!({"riotId":"Me#RU1"})),
        };
        assert_eq!(game.scout_players().count(), 0);
        game.scouting_ready = true;
        assert_eq!(
            game.scout_players()
                .map(|p| p.game_name.as_str())
                .collect::<Vec<_>>(),
            ["Me", "Ally", "Enemy"]
        );
        game.players[0].is_me = false;
        assert_eq!(game.scout_players().count(), 0);
    }

    #[test]
    fn draft_switches_after_local_ban_or_start_of_picks() {
        let mut session = json!({
            "localPlayerCellId": 1, "myTeam": [{"cellId": 1}],
            "actions": [[
                {"type":"ban","actorCellId":2,"completed":true},
                {"type":"ban","actorCellId":1,"completed":false}
            ],[{"type":"pick","actorCellId":3}]]
        });
        let complete = |s: &Value| parse_draft(s, &Value::Null).unwrap().ban_complete;
        assert!(!complete(&session));
        session["actions"][0][1]["completed"] = json!(true);
        assert!(complete(&session));
        session["actions"][0] = json!([]);
        session["actions"][1][0]["isInProgress"] = json!(true);
        assert!(complete(&session));
    }

    #[test]
    fn draft_exposes_confirmed_enemy_picks_and_visible_ally_intents() {
        let session = json!({
            "localPlayerCellId": 1,
            "myTeam": [
                {"cellId": 1, "assignedPosition": "utility", "championId": 0},
                {"cellId": 2, "assignedPosition": "bottom", "championPickIntent": 222},
                {"cellId": 3, "championId": 59}
            ],
            "theirTeam": [{"cellId": 5, "championId": 111}],
            "bans": {"myTeamBans": [89, -1], "theirTeamBans": [53, 89]},
            "actions": [[
                {"actorCellId": 3, "type": "pick", "completed": true, "isAllyAction": true, "championId": 59},
                {"actorCellId": 5, "type": "pick", "completed": false, "isAllyAction": false, "championId": 111},
                {"actorCellId": 6, "type": "pick", "completed": true, "isAllyAction": false, "championId": 51}
            ]]
        });
        let draft = parse_draft(&session, &json!([25, 40, 0])).unwrap();
        assert_eq!(draft.role, "utility");
        assert_eq!(draft.enemies, BTreeSet::from([51]));
        assert_eq!(draft.banned, BTreeSet::from([53, 89]));
        assert_eq!(draft.pickable.unwrap(), BTreeSet::from([25, 40]));
        assert!(!draft.allies[0].locked);
        assert!(draft.allies[1].locked);
        assert_eq!(draft.allies[0].champion, 222);
    }
}
