use crate::riot::Issue;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Serialize, Deserialize, Hash, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Matchup {
    champion: String,
    opponent: String,
    champion_id: u64,
    opponent_id: u64,
    position: String,
    patch: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Guide {
    games: Option<u64>,
    wins: Option<u64>,
    lane: Option<String>,
    solo: Option<String>,
    tip: Option<String>,
    starter: Option<Build>,
    boots: Option<Build>,
    core: Vec<Build>,
    alternatives: Vec<Build>,
    spells: Vec<String>,
    runes: Vec<String>,
    secondary: Vec<String>,
    skills: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Build {
    ids: Vec<u64>,
    ids_names: Vec<String>,
    play: u64,
    win: u64,
}

pub(super) fn champion_code(id: &str) -> Result<String, Issue> {
    if id.is_empty() || id.len() > 40 || !id.bytes().all(|b| b.is_ascii_alphabetic()) {
        return Err(Issue::NotFound);
    }
    Ok(match id {
        "MonkeyKing" => "WUKONG",
        "AurelionSol" => "AURELION_SOL",
        "DrMundo" => "DR_MUNDO",
        "JarvanIV" => "JARVAN_IV",
        "LeeSin" => "LEE_SIN",
        "MasterYi" => "MASTER_YI",
        "MissFortune" => "MISS_FORTUNE",
        "Nunu" => "NUNU_WILLUMP",
        "Renata" => "RENATA_GLASC",
        "TahmKench" => "TAHM_KENCH",
        "TwistedFate" => "TWISTED_FATE",
        "XinZhao" => "XIN_ZHAO",
        _ => return Ok(id.to_ascii_uppercase()),
    }
    .to_owned())
}

fn builds(value: &Value) -> impl Iterator<Item = Build> + '_ {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| serde_json::from_value::<Build>(row.clone()).ok())
        .filter(|row| row.play > 0 && row.win <= row.play && !row.ids.is_empty())
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect()
}

impl Matchup {
    pub fn arguments(&self) -> Result<Value, Issue> {
        if !matches!(
            self.position.as_str(),
            "mid" | "top" | "support" | "jungle" | "adc"
        ) || self.patch.len() > 32
        {
            return Err(Issue::NotFound);
        }
        Ok(json!({
            "my_champion": champion_code(&self.champion)?,
            "opponent_champion": champion_code(&self.opponent)?,
            "position": self.position,
            "lang": "ru_RU"
        }))
    }

    pub fn parse(&self, text: &str) -> Result<Guide, Issue> {
        let response: Value = serde_json::from_str(text).map_err(|_| Issue::Unavailable)?;
        let data = &response["data"];
        if data["summary"]["id"] != self.champion_id || response["position"] != self.position {
            return Err(Issue::NotFound);
        }
        let stats = data["counters"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|row| row["champion_id"] == self.opponent_id)
            .and_then(|row| Some((row["play"].as_u64()?, row["win"].as_u64()?)))
            .filter(|&(games, wins)| games > 0 && wins <= games);
        let advantage = |key: &str| {
            let name = data[key].as_str()?;
            if name.eq_ignore_ascii_case("even") {
                Some("Равны".to_owned())
            } else if response["my_champion"] == name || response["opponent_champion"] == name {
                Some(name.to_owned())
            } else {
                None
            }
        };
        let runes = &data["runes"][0];
        let guide = Guide {
            games: stats.map(|v| v.0),
            wins: stats.map(|v| v.1),
            lane: advantage("lane_advantage_champion"),
            solo: advantage("lane_solo_kill_advantage_champion"),
            tip: data["opponent_champion_tip"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned),
            starter: builds(&data["starter_items"]).next(),
            boots: builds(&data["boots"]).next(),
            core: builds(&data["core_items"]).take(6).collect(),
            alternatives: builds(&data["last_items"])
                .chain(builds(&data["boots"]))
                .take(50)
                .collect(),
            spells: strings(&data["summoner_spells"][0]["ids_names"]),
            runes: strings(&runes["primary_rune_names"]),
            secondary: strings(&runes["secondary_rune_names"]),
            skills: strings(&data["skills"][0]["order"]),
        };
        if guide.games.is_none()
            && guide.core.is_empty()
            && guide.tip.is_none()
            && guide.runes.is_empty()
        {
            return Err(Issue::NotFound);
        }
        Ok(guide)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_uses_the_selected_opponents_sample() {
        let query:Matchup=serde_json::from_value(json!({"champion":"LeeSin","opponent":"MonkeyKing","championId":64,"opponentId":62,"position":"jungle","patch":"1"})).unwrap();
        let args = query.arguments().unwrap();
        assert_eq!(args["my_champion"], "LEE_SIN");
        assert_eq!(args["opponent_champion"], "WUKONG");
        let mut answer = json!({"position":"jungle","data":{"summary":{"id":64,"average_stats":{"play":900}},
          "counters":[{"champion_id":12,"play":44,"win":4},{"champion_id":62,"play":70,"win":30}],
          "opponent_champion_tip":"tip","lane_advantage_champion":"EVEN"}});
        let guide = query.parse(&answer.to_string()).unwrap();
        assert_eq!((guide.games, guide.wins), (Some(70), Some(30)));
        assert_eq!(guide.lane.as_deref(), Some("Равны"));
        answer["data"]["counters"] = json!([]);
        assert!(query.parse(&answer.to_string()).unwrap().games.is_none());
        answer["data"]["summary"]["id"] = json!(11);
        assert!(query.parse(&answer.to_string()).is_err());
    }
}
