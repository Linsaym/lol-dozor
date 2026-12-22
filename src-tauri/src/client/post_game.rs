use super::{Kda, Lockfile, PlayerPerformance, champion_id, lcu, same_summoner};
use crate::riot::{MatchParticipant, MatchTeam, match_teams};
use reqwest::Client;
use serde::Serialize;
use serde_json::{Value, json};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostGame {
    pub game_id: u64,
    champion_id: Option<u64>,
    duration_seconds: Option<u64>,
    win: Option<bool>,
    invalid: bool,
    performance: PlayerPerformance,
    gold: Option<u64>,
    damage: Option<u64>,
    lp_delta: Option<i64>,
    participants: Vec<MatchParticipant>,
    teams: Vec<MatchTeam>,
    queue_id: Option<u64>,
    started_at: Option<u64>,
}

impl PostGame {
    pub(super) fn complete(&self) -> bool {
        self.win.is_some()
            && self.participants.len() >= 10
            && self.queue_id.is_some()
            && (!matches!(self.queue_id, Some(420 | 440)) || self.lp_delta.is_some())
    }
}

pub async fn fetch(
    client: &Client,
    lock: &Lockfile,
    me: &Value,
    expected: Option<u64>,
) -> Option<PostGame> {
    let data = lcu(client, lock, "/lol-end-of-game/v1/eog-stats-block").await?;
    let mut result = parse(&data, me, expected)?;
    if matches!(
        data["queueType"].as_str(),
        Some("RANKED_SOLO_5x5" | "RANKED_FLEX_SR")
    ) && let Some(notification) = lcu(
        client,
        lock,
        "/lol-ranked/v1/current-lp-change-notification",
    )
    .await
    {
        result.lp_delta = lp_delta(&notification, result.game_id);
    }
    Some(result)
}

pub fn latest(
    result: Option<PostGame>,
    previous: Option<&PostGame>,
    expected: Option<u64>,
) -> Option<PostGame> {
    let previous = previous.filter(|game| expected == Some(game.game_id));
    result.map_or_else(
        || previous.cloned(),
        |mut result| {
            if let Some(previous) = previous.filter(|game| game.game_id == result.game_id) {
                result.lp_delta = result.lp_delta.or(previous.lp_delta);
                if result.participants.len() < previous.participants.len() {
                    result.participants = previous.participants.clone();
                    result.teams = previous.teams.clone();
                }
            }
            Some(result)
        },
    )
}

fn lp_delta(notification: &Value, game_id: u64) -> Option<i64> {
    if notification["gameId"] != game_id {
        return None;
    }
    notification["leaguePointsDelta"].as_i64()
}

// End-of-game stats arrive before the history service has indexed the game.
fn scoreboard(data: &Value, me: &Value) -> Vec<MatchParticipant> {
    let mut players = Vec::new();
    for team in data["teams"].as_array().into_iter().flatten() {
        for player in team["players"].as_array().into_iter().flatten() {
            let stats = &player["stats"];
            let mut stats_out = json!({
            "win": team["isWinningTeam"].as_bool().or_else(||stats["WIN"].as_u64().map(|n|n==1)),
            "kills":stats["CHAMPIONS_KILLED"],"deaths":stats["NUM_DEATHS"],"assists":stats["ASSISTS"],
            "totalDamageDealtToChampions":stats["TOTAL_DAMAGE_DEALT_TO_CHAMPIONS"],
            "totalDamageTaken":stats["TOTAL_DAMAGE_TAKEN"],
            "goldEarned":stats["GOLD_EARNED"],"visionScore":stats["VISION_SCORE"],
            "totalMinionsKilled":stats["MINIONS_KILLED"],
            "neutralMinionsKilled":stats["NEUTRAL_MINIONS_KILLED"].as_u64().unwrap_or_default(),
            "champLevel":stats["LEVEL"].as_u64().or_else(||player["level"].as_u64())
            });
            for (i, item) in player["items"]
                .as_array()
                .into_iter()
                .flatten()
                .take(7)
                .enumerate()
            {
                stats_out[format!("item{i}")] = item.clone();
            }
            let team_id = team["teamId"]
                .as_u64()
                .or_else(|| player["teamId"].as_u64());
            let row = json!({"teamId":team_id,"championId":player["championId"],"championName":player["championName"]});
            let local = player["isLocalPlayer"] == true
                || same_summoner(player, me)
                || same_summoner(player, &data["localPlayer"]);
            players.push(MatchParticipant::new(&row, &stats_out, player, local));
        }
    }
    players
}

fn parse(data: &Value, me: &Value, expected: Option<u64>) -> Option<PostGame> {
    let game_id = data["gameId"].as_u64().filter(|&id| id > 0)?;
    if expected.is_some_and(|id| id != game_id) {
        return None;
    }
    let team = data["teams"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|team| team["isPlayerTeam"] == true);
    let local = &data["localPlayer"];
    let player = if local.is_object() {
        if local["summonerId"].as_u64().is_some_and(|id| id > 0) && !same_summoner(local, me) {
            return None;
        }
        local
    } else {
        team?["players"]
            .as_array()?
            .iter()
            .find(|row| row["isLocalPlayer"] == true || same_summoner(row, me))?
    };
    let stats = &player["stats"];
    let kda = stats["CHAMPIONS_KILLED"]
        .as_u64()
        .zip(stats["NUM_DEATHS"].as_u64())
        .zip(stats["ASSISTS"].as_u64())
        .map(|((kills, deaths), assists)| Kda {
            kills,
            deaths,
            assists,
        });
    let cs = stats["MINIONS_KILLED"].as_u64().and_then(|lane| {
        lane.checked_add(stats["NEUTRAL_MINIONS_KILLED"].as_u64().unwrap_or_default())
    });
    let items = player["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(champion_id)
        .collect();
    let win = match stats["WIN"].as_u64() {
        Some(0) => Some(false),
        Some(1) => Some(true),
        _ => stats["WIN"]
            .as_bool()
            .or_else(|| team?["isWinningTeam"].as_bool()),
    };
    let participants = scoreboard(data, me);
    let teams = match_teams(data, &participants);
    Some(PostGame {
        participants,
        teams,
        queue_id: data["queueId"]
            .as_u64()
            .or(match data["queueType"].as_str() {
                Some("RANKED_SOLO_5x5") => Some(420),
                Some("RANKED_FLEX_SR") => Some(440),
                Some("ARAM_UNRANKED_5x5") => Some(450),
                _ => None,
            }),
        started_at: data["gameCreation"]
            .as_u64()
            .or_else(|| data["gameStartTime"].as_u64())
            .filter(|v| *v > 1_000_000_000_000),
        game_id,
        champion_id: champion_id(&player["championId"])
            .or_else(|| champion_id(&data["championId"])),
        duration_seconds: data["gameLength"].as_u64().filter(|&length| length > 0),
        win,
        invalid: data["invalid"] == true,
        performance: PlayerPerformance { kda, cs, items },
        gold: stats["GOLD_EARNED"].as_u64(),
        damage: stats["TOTAL_DAMAGE_DEALT_TO_CHAMPIONS"].as_u64(),
        lp_delta: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn uses_both_teams_without_match_history() {
        let game = json!({"gameId":42,"teams":[
 {"teamId":100,"isPlayerTeam":true,"isWinningTeam":true,"players":[{"summonerId":112,"championId":799,"items":[1,2],"stats":{"CHAMPIONS_KILLED":10,"NUM_DEATHS":1,"ASSISTS":6,"MINIONS_KILLED":209}}]},
 {"teamId":200,"isWinningTeam":false,"players":[{"summonerId":113,"championId":99,"stats":{"GOLD_EARNED":9000}}]}]});
        let result =
            serde_json::to_value(parse(&game, &json!({"summonerId":112}), Some(42)).unwrap())
                .unwrap();
        assert_eq!(result["participants"][0]["isMe"], true);
        assert_eq!(result["participants"][0]["kills"], 10);
        assert_eq!(result["participants"][0]["cs"], 209);
        assert_eq!(result["participants"][1]["gold"], 9000);
        assert_eq!(result["participants"][1]["teamId"], 200);
    }
    #[test]
    fn uses_the_postgame_block_and_lp_notification_for_the_same_game() {
        let game = json!({
            "gameId": 42, "gameLength": 1561,
            "localPlayer": {
                "summonerId": 112, "championId": 203, "items": [3153, 0],
                "stats": { "WIN": 0, "CHAMPIONS_KILLED": 4, "NUM_DEATHS": 0, "ASSISTS": 5,
                    "MINIONS_KILLED": 20, "NEUTRAL_MINIONS_KILLED": 100 }
            }
        });
        let me = json!({ "summonerId": 112 });
        assert!(parse(&game, &me, Some(41)).is_none());
        assert!(parse(&game, &json!({"summonerId":113}), Some(42)).is_none());
        let mut result = parse(&game, &me, Some(42)).unwrap();
        assert_eq!(result.win, Some(false));
        assert_eq!(result.performance.cs, Some(120));
        assert_eq!(result.performance.items, vec![3153]);
        assert_eq!(result.performance.kda.as_ref().unwrap().deaths, 0);
        let notice = json!({ "gameId": 42, "leaguePointsDelta": -17 });
        assert_eq!(lp_delta(&notice, 41), None);
        result.lp_delta = lp_delta(&notice, 42);
        assert_eq!(result.lp_delta, Some(-17));
        assert_eq!(
            latest(None, Some(&result), Some(42)).unwrap().lp_delta,
            Some(-17)
        );
    }
}
