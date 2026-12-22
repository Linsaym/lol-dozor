use super::{
    AccountIdentity, CURRENT_SUMMONER, Lockfile, champion_id, current_lcu, lcu, lcu_request,
    platform, request_json, string,
};
use crate::riot::{
    Issue, MatchHistory, MatchParticipant, Profile, Rank, Recent, match_patch, match_teams, number,
};
use reqwest::{Client, Method};
use serde_json::Value;
use std::collections::BTreeSet;
use tokio::task::JoinSet;

const HISTORY: &str =
    "/lol-match-history/v1/products/lol/current-summoner/matches?begIndex=0&endIndex=11";

async fn login(client: &Client, expected: &AccountIdentity) -> Option<(Lockfile, Value)> {
    let (lock, _) = current_lcu(client).await?;
    let me = lcu(client, &lock, CURRENT_SUMMONER).await?;
    let region = lcu(client, &lock, "/riotclient/region-locale").await?;
    let account = AccountIdentity::from_client(&me, platform(&string(&region, "region")))?;
    account.matches(expected).then_some((lock, me))
}

async fn still_logged_in(client: &Client, lock: &Lockfile, me: &Value) -> bool {
    let Some(puuid) = me["puuid"].as_str().filter(|id| !id.is_empty()) else {
        return false;
    };
    lcu(client, lock, CURRENT_SUMMONER)
        .await
        .is_some_and(|current| current["puuid"] == puuid)
}

pub async fn owned_champions(client: &Client, expected: &AccountIdentity) -> Option<BTreeSet<u64>> {
    let (lock, me) = login(client, expected).await?;
    let data = lcu(client, &lock, "/lol-champions/v1/owned-champions-minimal").await?;
    let owned = data
        .as_array()?
        .iter()
        .filter(|champion| champion["ownership"]["owned"] == true)
        .filter_map(|champion| champion_id(&champion["id"]))
        .collect();
    still_logged_in(client, &lock, &me).await.then_some(owned)
}

pub async fn account_profile(
    client: &Client,
    expected: &AccountIdentity,
    cache: &crate::cache::Cache,
    progress: &tauri::ipc::Channel<Value>,
) -> Profile {
    let mut profile = Profile::default();
    let Some((lock, me)) = login(client, expected).await else {
        return profile;
    };
    let (ranked, history) = futures_util::future::join(
        lcu(client, &lock, "/lol-ranked/v1/current-ranked-stats"),
        lcu(client, &lock, HISTORY),
    )
    .await;
    if let Some(data) = ranked
        && let Some(queues) = data["queueMap"].as_object()
        && (queues.contains_key("RANKED_SOLO_5x5") || queues.contains_key("RANKED_FLEX_SR"))
    {
        profile.solo = queues.get("RANKED_SOLO_5x5").and_then(rank);
        profile.flex = queues.get("RANKED_FLEX_SR").and_then(rank);
        profile.rank_issue = None;
    }

    if let Some(data) = history
        && let Some(games) = data["games"]["games"].as_array()
    {
        let mut matches: Vec<_> = games
            .iter()
            .take(12)
            .filter_map(|game| recent(game, &me, &expected.platform))
            .collect();
        let issue = (matches.len() < games.len().min(12)).then_some(Issue::Unavailable);
        if matches
            .iter()
            .any(|(_, r)| r.participants.len() < 10 || r.team_kills.is_none())
            && still_logged_in(client, &lock, &me).await
        {
            let summaries: Vec<_> = matches.iter().map(|(_, record)| record).collect();
            let _ = progress.send(serde_json::json!({
                "solo": profile.solo,
                "flex": profile.flex,
                "rankIssue": profile.rank_issue,
                "history": {"matches": summaries, "issue": issue}
            }));
        }
        fill_details(client, &lock, &me, &mut matches, cache, &expected.platform).await;
        profile.history = MatchHistory {
            matches: matches.into_iter().map(|(_, record)| record).collect(),
            issue,
            ..MatchHistory::default()
        };
    }
    if still_logged_in(client, &lock, &me).await {
        profile
    } else {
        Profile::default()
    }
}

pub async fn post_game_details(
    client: &Client,
    account: &AccountIdentity,
    id: u64,
    cache: &crate::cache::Cache,
) -> Option<Recent> {
    let (lock, me) = login(client, account).await?;
    let request = lcu_request(
        client,
        &lock,
        Method::GET,
        &format!("/lol-match-history/v1/games/{id}"),
    );
    let detail = detail_cached(cache, request, &account.platform, id).await;
    let parse = |game: &Value| {
        recent(game, &me, &account.platform)
            .filter(|(actual, record)| *actual == id && record.participants.len() > 1)
    };
    let record = if let Some((_, record)) = detail.as_ref().and_then(parse) {
        record
    } else {
        let history = lcu(client, &lock, HISTORY).await?;
        let game = history["games"]["games"]
            .as_array()?
            .iter()
            .find(|game| game["gameId"] == id)?;
        parse(game)?.1
    };
    still_logged_in(client, &lock, &me).await.then_some(record)
}

async fn detail_cached(
    cache: &crate::cache::Cache,
    request: reqwest::RequestBuilder,
    server: &str,
    id: u64,
) -> Option<Value> {
    let key = crate::cache::key(b"lcu", &format!("{server}/{id}"));
    if let Some(data) = cache.read(key).await {
        return Some(data);
    }
    let data = request_json(request).await?;
    if data["gameId"] == id
        && data["participants"]
            .as_array()
            .is_some_and(|rows| rows.len() >= 10)
        && data["participantIdentities"]
            .as_array()
            .is_some_and(|rows| rows.len() >= 10)
    {
        cache.save(key, data.clone(), crate::cache::MATCH_AGE).await;
    }
    Some(data)
}

async fn fill_details(
    client: &Client,
    lock: &Lockfile,
    me: &Value,
    matches: &mut [(u64, Recent)],
    cache: &crate::cache::Cache,
    server: &str,
) {
    let games: Vec<_> = matches
        .iter()
        .enumerate()
        .filter(|(_, (_, record))| record.participants.len() < 10 || record.team_kills.is_none())
        .map(|(index, (id, _))| (index, *id))
        .collect();
    for batch in games.chunks(4) {
        let mut requests = JoinSet::new();
        for &(index, id) in batch {
            let request = lcu_request(
                client,
                lock,
                Method::GET,
                &format!("/lol-match-history/v1/games/{id}"),
            );
            let cache = cache.clone();
            let server = server.to_owned();
            requests.spawn(async move {
                (index, id, detail_cached(&cache, request, &server, id).await)
            });
        }
        while let Some(result) = requests.join_next().await {
            if let Ok((index, id, Some(data))) = result
                && number(&data, "gameId") == id
                && let Some((_, record)) = recent(&data, me, "")
            {
                let summary = &mut matches[index].1;
                summary.team_kills = record.team_kills.or(summary.team_kills);
                summary.lane_opponent_id = record.lane_opponent_id;
                if record.participants.len() >= summary.participants.len() {
                    summary.participants = record.participants;
                    summary.teams = record.teams;
                }
            }
        }
    }
}

fn solo_rank(data: &Value) -> Option<Option<Rank>> {
    let entry = data["queueMap"].get("RANKED_SOLO_5x5")?;
    match entry["tier"].as_str()? {
        "" | "NONE" | "UNRANKED" => Some(None),
        _ => Some(Some(Rank {
            tier: string(entry, "tier"),
            division: string(entry, "division"),
            lp: entry["leaguePoints"].as_u64()?,
            wins: number(entry, "wins"),
            losses: number(entry, "losses"),
        })),
    }
}

pub async fn local_ranks(
    client: &Client,
    account: &AccountIdentity,
    ids: &[(usize, String)],
    cache: &crate::cache::Cache,
) -> std::collections::HashMap<usize, Option<Rank>> {
    let mut ranks = std::collections::HashMap::new();
    if ids.is_empty() {
        return ranks;
    }
    let Some((lock, me)) = login(client, account).await else {
        return ranks;
    };
    for batch in ids.chunks(4) {
        let mut jobs = JoinSet::new();
        for (index, id) in batch {
            let index = *index;
            let request = lcu_request(
                client,
                &lock,
                Method::GET,
                &format!("/lol-ranked/v1/ranked-stats/{id}"),
            );
            let key = crate::cache::key(b"lcu-rank", &format!("{}/{id}", account.platform));
            let cache = cache.clone();
            jobs.spawn(async move {
                if let Some(data) = cache.read(key).await {
                    return (index, Some(data));
                }
                let data = request_json(request).await;
                if let Some(value) = data.as_ref().filter(|v| solo_rank(v).is_some()) {
                    cache
                        .save(key, value.clone(), std::time::Duration::from_secs(900))
                        .await;
                }
                (index, data)
            });
        }
        while let Some(result) = jobs.join_next().await {
            if let Ok((index, Some(data))) = result
                && let Some(rank) = solo_rank(&data)
            {
                ranks.insert(index, rank);
            }
        }
    }
    if !still_logged_in(client, &lock, &me).await {
        ranks.clear();
    }
    ranks
}

fn rank(entry: &Value) -> Option<Rank> {
    let tier = entry["tier"].as_str()?;
    if matches!(tier, "" | "NONE" | "UNRANKED") {
        return None;
    }
    Some(Rank {
        tier: tier.to_owned(),
        division: string(entry, "division"),
        lp: entry["leaguePoints"].as_u64()?,
        wins: entry["wins"].as_u64()?,
        losses: entry["losses"].as_u64()?,
    })
}

fn position(player: &Value) -> &'static str {
    match (
        player["timeline"]["lane"].as_str(),
        player["timeline"]["role"].as_str(),
    ) {
        (Some("TOP"), _) => "TOP",
        (Some("MIDDLE" | "MID"), _) => "MIDDLE",
        (Some("JUNGLE"), _) => "JUNGLE",
        (Some("BOTTOM" | "BOT"), Some("CARRY" | "DUO_CARRY")) => "BOTTOM",
        (Some("BOTTOM" | "BOT"), Some("SUPPORT" | "DUO_SUPPORT")) => "UTILITY",
        _ => "",
    }
}

fn lane_opponent(players: &[Value], team_id: u64, role: &str) -> Option<u64> {
    if !matches!(team_id, 100 | 200)
        || role.is_empty()
        || players
            .iter()
            .filter(|p| p["teamId"] == team_id && position(p) == role)
            .count()
            != 1
    {
        return None;
    }
    let other_team = if team_id == 100 { 200 } else { 100 };
    let mut opponents = players
        .iter()
        .filter(|p| p["teamId"] == other_team && position(p) == role);
    let opponent = opponents.next()?;
    if opponents.next().is_some() {
        return None;
    }
    champion_id(&opponent["championId"])
}

fn recent(game: &Value, me: &Value, server: &str) -> Option<(u64, Recent)> {
    let game_id = game["gameId"].as_u64().filter(|&id| id > 0)?;
    let identities = game["participantIdentities"].as_array()?;
    let player_id = identities
        .iter()
        .find(|row| super::same_summoner(&row["player"], me))?["participantId"]
        .as_u64()?;
    let players = game["participants"].as_array()?;
    let player = players
        .iter()
        .find(|row| row["participantId"] == player_id)?;
    let team_id = number(player, "teamId");
    let map_id = number(game, "mapId");
    let role = if map_id == 11 { position(player) } else { "" };
    let team_kills = if matches!(team_id, 100 | 200) && matches!(map_id, 11 | 12) {
        let mut team = players.iter().filter(|row| row["teamId"] == team_id);
        if team.clone().count() == 5 {
            team.try_fold(0_u64, |sum, row| {
                sum.checked_add(row["stats"]["kills"].as_u64()?)
            })
        } else {
            None
        }
    } else {
        None
    };
    let game_platform = platform(&string(game, "platformId"));
    let platform = if game_platform.is_empty() {
        server
    } else {
        &game_platform
    };
    let mut record = Recent::from_stats(&player["stats"])?;
    record.id = format!("{}_{game_id}", platform.to_ascii_uppercase());
    record.started_at = game["gameCreation"].as_u64().filter(|&value| value > 0);
    record.duration_seconds = game["gameDuration"].as_u64().filter(|&value| value > 0);
    record.queue_id = number(game, "queueId");
    record.map_id = map_id;
    record.champion_id = champion_id(&player["championId"])?;
    record.role = role.to_owned();
    record.lane_opponent_id = lane_opponent(players, team_id, role);
    record.team_kills = team_kills;
    record.patch = match_patch(game);
    record.participants = players
        .iter()
        .map(|p| {
            let identity = identities
                .iter()
                .find(|row| row["participantId"] == p["participantId"])
                .map_or(&Value::Null, |row| &row["player"]);
            MatchParticipant::new(p, &p["stats"], identity, p["participantId"] == player_id)
        })
        .collect();
    record.teams = match_teams(game, &record.participants);
    Some((game_id, record))
}

pub async fn month_games(
    client: &Client,
    expected: &AccountIdentity,
    since: u64,
) -> Option<(String, Vec<Recent>, bool)> {
    let (lock, me) = login(client, expected).await?;
    let puuid = me["puuid"].as_str()?.to_owned();
    let mut records = Vec::new();
    let mut seen = BTreeSet::new();
    let mut valid = true;
    let mut complete = false;
    let mut start = 0;
    for _ in 0..100 {
        let path = format!(
            "/lol-match-history/v1/products/lol/current-summoner/matches?begIndex={start}&endIndex={}",
            start + 19
        );
        let Some(data) = lcu(client, &lock, &path).await else {
            break;
        };
        let Some(games) = data["games"]["games"].as_array() else {
            break;
        };
        let before = seen.len();
        let mut reached = false;
        for game in games {
            if game["gameCreation"]
                .as_u64()
                .is_some_and(|t| t > 0 && t < since)
            {
                reached = true;
                continue;
            }
            if let Some((id, mut record)) = recent(game, &me, &expected.platform)
                && record.started_at.is_some()
            {
                if seen.insert(id) {
                    record.participants.clear();
                    records.push(record);
                }
            } else {
                valid = false;
            }
        }
        if reached {
            complete = valid;
            break;
        }
        if seen.len() == before {
            break;
        }
        start += games.len();
    }
    still_logged_in(client, &lock, &me)
        .await
        .then_some((puuid, records, complete))
}

#[cfg(test)]
mod tests {
    #[test]
    fn solo_queue_distinguishes_missing_and_unranked() {
        let mut data = serde_json::json!({"queueMap":{"RANKED_FLEX_SR":{"tier":"MASTER"}}});
        assert!(super::solo_rank(&data).is_none());
        data["queueMap"]["RANKED_SOLO_5x5"] = serde_json::json!({"tier":"NONE"});
        assert!(matches!(super::solo_rank(&data), Some(None)));
        data["queueMap"]["RANKED_SOLO_5x5"] =
            serde_json::json!({"tier":"GOLD","division":"II","leaguePoints":42});
        let rank = super::solo_rank(&data).unwrap().unwrap();
        assert_eq!(
            (rank.tier.as_str(), rank.division.as_str(), rank.lp),
            ("GOLD", "II", 42)
        );
    }

    use super::*;
    use serde_json::json;

    #[test]
    fn lcu_summary_uses_the_local_player_and_returns_numeric_champion_id() {
        let game = json!({
            "gameId": 42, "mapId": 11, "platformId": "RU", "queueId": 420,
            "gameCreation": 1_800_000_000_000_u64, "gameDuration": 1862, "gameVersion": "16.23.1",
            "participantIdentities": [{ "participantId": 0, "player": { "puuid": "own" } }],
            "participants": [{
                "participantId": 0, "championId": 203, "teamId": 100,
                "timeline": { "lane": "JUNGLE", "role": "NONE" },
                "stats": { "win": true, "kills": 8, "deaths": 1, "assists": 4,
                     "item0": 3153, "totalMinionsKilled": 40, "neutralMinionsKilled": 150 }
            }]
        });
        assert!(recent(&game, &json!({ "puuid": "other" }), "ru").is_none());
        let (_, record) = recent(&game, &json!({ "puuid": "own" }), "ru").unwrap();
        let record = serde_json::to_value(record).unwrap();
        assert_eq!(record["id"], "RU_42");
        assert_eq!(record["championId"], 203);
        assert_eq!(record["durationSeconds"], 1862);
        assert_eq!(record["cs"], 190);
        assert_eq!(record["role"], "JUNGLE");
        assert_eq!(record["items"], json!([3153]));
        assert!(record["laneOpponentId"].is_null());
        assert!(record["teamKills"].is_null());
    }

    #[test]
    fn lcu_scoreboard_matches_names_by_participant_id() {
        let game = json!({
            "gameId": 42, "mapId": 11,
            "participantIdentities": [
                {"participantId": 4, "player": {"puuid":"own","gameName":"Alpha","tagLine":"RU1"}},
                {"participantId": 7, "player": {"summonerName":"Bravo"}}
            ],
            "participants": [
                {"participantId":7,"teamId":200,"championId":99,
                 "stats":{"win":false,"totalDamageDealtToChampions":13456,"item1":3089,"item6":3364}},
                {"participantId":4,"teamId":100,"championId":203,
                 "stats":{"win":true,"totalDamageDealtToChampions":0,"visionScore":31}}
            ]
        });
        let (_, record) = recent(&game, &json!({"puuid":"own"}), "ru").unwrap();
        let players = serde_json::to_value(record.participants).unwrap();
        assert_eq!(players[0]["name"], "Bravo");
        assert_eq!(players[0]["damage"], 13456);
        assert_eq!(players[0]["items"], json!([3089]));
        assert_eq!(players[0]["trinket"], 3364);
        assert_eq!(players[0]["isMe"], false);
        assert_eq!(players[1]["name"], "Alpha#RU1");
        assert_eq!(players[1]["isMe"], true);
        assert_eq!(players[1]["damage"], 0);
        assert_eq!(players[1]["visionScore"], 31);
        assert!(players[1]["gold"].is_null());
    }

    #[test]
    fn lcu_lanes_do_not_attribute_a_matchup_when_positions_are_ambiguous() {
        let mut players = vec![
            json!({ "teamId": 100, "championId": 203, "timeline": { "lane": "JUNGLE" } }),
            json!({ "teamId": 200, "championId": 113, "timeline": { "lane": "JUNGLE" } }),
        ];
        assert_eq!(lane_opponent(&players, 100, "JUNGLE"), Some(113));
        players.push(json!({ "teamId": 200, "championId": 33, "timeline": { "lane": "JUNGLE" } }));
        assert_eq!(lane_opponent(&players, 100, "JUNGLE"), None);
        assert_eq!(lane_opponent(&players, 200, "JUNGLE"), None);
    }
}
