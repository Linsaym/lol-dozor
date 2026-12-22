use super::{Issue, Opgg, analysis::decode, region};
use crate::client::AccountIdentity;
use serde::Serialize;
use serde_json::{Value, json};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    id: String,
    created_at: String,
    personal: Option<Score>,
    duration: Option<u64>,
}

#[derive(Clone, Serialize)]
pub struct Score {
    champion: u64,
    team: u64,
    kills: u64,
    deaths: u64,
    assists: u64,
    score: f64,
    rank: u64,
}

fn side(key: &Value) -> Option<u64> {
    match key.as_str()? {
        "BLUE" => Some(100),
        "RED" => Some(200),
        _ => None,
    }
}

fn score(player: &Value, team: u64) -> Option<Score> {
    let stats = &player["stats"];
    Some(Score {
        team,
        champion: player["champion_id"].as_u64()?,
        kills: stats["kill"].as_u64()?,
        deaths: stats["death"].as_u64()?,
        assists: stats["assist"].as_u64()?,
        score: stats["op_score"]
            .as_f64()
            .filter(|v| (0.0..=10.0).contains(v))?,
        rank: stats["op_score_rank"]
            .as_u64()
            .filter(|v| (1..=10).contains(v))?,
    })
}

fn parse_history(text: &str) -> Result<Vec<Game>, Issue> {
    let data = decode(text, "LolListSummonerMatches(")?;
    let games = data["data"]["game_history"]
        .as_array()
        .ok_or(Issue::Unavailable)?;
    Ok(games
        .iter()
        .filter_map(|game| {
            let personal =
                game["participants"]
                    .as_array()
                    .and_then(|players| match players.as_slice() {
                        [me] => score(me, side(&me["team_key"])?),
                        _ => None,
                    });
            Some(Game {
                id: game["id"].as_str()?.to_owned(),
                created_at: game["created_at"].as_str()?.to_owned(),
                personal,
                duration: game["game_length_second"].as_u64(),
            })
        })
        .collect())
}

fn parse_scores(text: &str) -> Result<Vec<Score>, Issue> {
    let data = decode(text, "LolGetSummonerGameDetail(")?;
    let mut scores = Vec::new();
    for team in data["data"]["game_detail"]["teams"]
        .as_array()
        .ok_or(Issue::NotFound)?
    {
        let team_id = side(&team["key"]).ok_or(Issue::Unavailable)?;
        for player in team["participants"].as_array().ok_or(Issue::Unavailable)? {
            scores.push(score(player, team_id).ok_or(Issue::NotFound)?);
        }
    }
    scores.sort_by_key(|s| s.rank);
    if scores.len() != 10 || !scores.iter().map(|s| s.rank).eq(1..=10) {
        return Err(Issue::NotFound);
    }
    Ok(scores)
}

impl Opgg {
    pub async fn score_history(
        &mut self,
        account: &AccountIdentity,
        latest: bool,
    ) -> Result<Vec<Game>, Issue> {
        let region = region(&account.platform)?;
        if account.game_name.len() > 80 || account.tag_line.len() > 24 {
            return Err(Issue::Unavailable);
        }
        let text = self
            .transport
            .call(
                "lol_list_summoner_matches",
                json!({
                    "region": region, "game_name": account.game_name, "tag_line": account.tag_line,
                    "limit": if latest {5} else {20}, "desired_output_fields": [
                        "data.game_history[].{id,created_at,game_length_second}",
                        "data.game_history[].participants[].{team_key,champion_id}",
                        "data.game_history[].participants[].stats.{op_score,op_score_rank,kill,death,assist}"
                    ]
                }),
            )
            .await?;
        parse_history(&text)
    }
    pub async fn scores(
        &mut self,
        platform: &str,
        id: &str,
        created_at: &str,
    ) -> Result<Vec<Score>, Issue> {
        let region = region(platform)?;
        if id.is_empty()
            || id.len() > 256
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_=%-".contains(&b))
            || chrono::DateTime::parse_from_rfc3339(created_at).is_err()
        {
            return Err(Issue::Unavailable);
        }
        let mut query = json!({"region":region,"game_id":id,"created_at":created_at});
        query["desired_output_fields"] = json!([
            "data.game_detail.teams[].key",
            "data.game_detail.teams[].participants[].champion_id",
            "data.game_detail.teams[].participants[].stats.{op_score,op_score_rank,kill,death,assist}"
        ]);
        let scores = parse_scores(
            &self
                .transport
                .call("lol_get_summoner_game_detail", query)
                .await?,
        )?;
        Ok(scores)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "uses a public OP.GG profile"]
    fn live_score_history_and_details() {
        tauri::async_runtime::block_on(async {
            let mut api = Opgg::new(
                reqwest::Client::builder()
                    .timeout(std::time::Duration::from_secs(5))
                    .build()
                    .unwrap(),
            );
            let account = AccountIdentity {
                platform: "kr".into(),
                game_name: "T1 Gumayusi".into(),
                tag_line: "KR1".into(),
            };
            let games = api.score_history(&account, false).await.unwrap();
            let game = games.iter().find(|g| g.personal.is_some()).unwrap();
            let me = game.personal.as_ref().unwrap();
            let rows = api
                .scores(&account.platform, &game.id, &game.created_at)
                .await
                .unwrap();
            assert!(rows.iter().any(|r| r.team == me.team
                && r.champion == me.champion
                && r.rank == me.rank
                && r.score == me.score));
        });
    }

    #[test]
    fn history_reads_only_the_owners_score_and_skips_missing_scores() {
        let data=parse_history(r#"class LolListSummonerMatches: data
class Data: game_history
class GameHistory: id,created_at,participants
class Participant: team_key,champion_id,stats
class Stats: kill,death,assist,op_score,op_score_rank
LolListSummonerMatches(Data([GameHistory("abc=","2026-12-09T02:36:45+09:00",[Participant("BLUE",222,Stats(2,3,6,5.99,5))]),GameHistory("def","2026-12-09T02:36:45+09:00",[])]))"#).unwrap();
        let me = data[0].personal.as_ref().unwrap();
        assert_eq!((me.team, me.rank, me.champion), (100, 5, 222));
        assert!(data[1].personal.is_none());
    }
    #[test]
    fn scores_follow_declared_columns_and_require_unique_places() {
        let team = |first| {
            (first..first + 5)
                .map(|i| format!("Participant({i},Stats({i},7.5,2,4,9))"))
                .collect::<Vec<_>>()
                .join(",")
        };
        let text = format!(
            r#"class LolGetSummonerGameDetail: data
class Data: game_detail
class GameDetail: teams
class Team: key,participants
class Participant: champion_id,stats
class Stats: op_score_rank,op_score,death,kill,assist
LolGetSummonerGameDetail(Data(GameDetail([Team("RED",[{}]),Team("BLUE",[{}])])))"#,
            team(6),
            team(1)
        );
        let scores = parse_scores(&text).unwrap();
        assert_eq!(
            (scores[0].team, scores[0].kills, scores[0].deaths),
            (100, 4, 2)
        );
        assert!(parse_scores(&text.replace("Stats(10,", "Stats(1,")).is_err());
    }
}
