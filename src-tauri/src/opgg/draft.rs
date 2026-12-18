use super::{Opgg, analysis, guide::champion_code};
use crate::riot::Issue;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::json;
use std::time::{Duration, Instant};

#[derive(Deserialize, Hash, PartialEq, Eq)]
pub struct DraftQuery {
    patch: String,
    position: String,
    #[serde(flatten)]
    tool: Tool,
}

#[derive(Deserialize, Hash, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Tool {
    Meta,
    Analysis { champion: String },
    Counters { champion: String },
    Synergy { champion: String, lane: String },
}

#[derive(Clone, Serialize)]
#[serde(untagged)]
pub enum DraftData {
    Meta(Vec<Meta>),
    Analysis(Box<analysis::Analysis>),
    Pairs(Vec<Pair>),
}

#[derive(Clone, Serialize)]
pub struct Meta {
    name: String,
    games: u64,
    wins: u64,
    pick: f64,
    ban: f64,
    tier: u8,
    rank: u64,
    previous: Option<u64>,
}

#[derive(Clone, Serialize)]
pub struct Pair {
    id: u64,
    games: u64,
    rate: f64,
}

fn lane(value: &str) -> Result<&str, Issue> {
    match value {
        "top" | "mid" | "adc" | "jungle" | "support" => Ok(value),
        _ => Err(Issue::NotFound),
    }
}

impl Opgg {
    pub async fn draft(&mut self, query: DraftQuery) -> Result<DraftData, Issue> {
        let position = lane(&query.position)?;
        if query.patch.len() > 32 {
            return Err(Issue::NotFound);
        }
        self.drafts
            .retain(|_, (time, _)| time.elapsed() < Duration::from_secs(3600));
        if let Some((_, data)) = self.drafts.get(&query) {
            return Ok(data.clone());
        }
        let data = match &query.tool {
            Tool::Meta => {
                let fields = format!(
                    "data.positions.{position}[].{{champion,rank,rank_prev_patch,tier,play,win,pick_rate,ban_rate}}"
                );
                let text = self
                    .transport
                    .call(
                        "lol_list_lane_meta_champions",
                        json!({
                            "position":position, "lang":"en_US", "desired_output_fields":[fields]
                        }),
                    )
                    .await?;
                DraftData::Meta(meta(&text, position)?)
            }
            Tool::Analysis { champion } => {
                let params = analysis::arguments(champion, position)?;
                let text = self
                    .transport
                    .call("lol_get_champion_analysis", params)
                    .await?;
                DraftData::Analysis(Box::new(analysis::parse(&text)?))
            }
            Tool::Counters { champion } => {
                let fields = "data.weak_counters[].{champion_id,play,counter_win_rate}";
                let params = json!({
                    "champion": champion_code(champion)?,
                    "game_mode": "ranked",
                    "position": position,
                    "desired_output_fields": [fields]
                });
                let text = self
                    .transport
                    .call("lol_get_champion_analysis", params)
                    .await?;
                DraftData::Pairs(counters(&text)?)
            }
            Tool::Synergy {
                champion,
                lane: ally,
            } => {
                let params = json!({
                    "champion": champion_code(champion)?,
                    "my_position": lane(ally)?,
                    "synergy_position": position,
                    "desired_output_fields": ["data.synergies[].{synergy_champion_id,play,win}"]
                });
                let text = self
                    .transport
                    .call("lol_get_champion_synergies", params)
                    .await?;
                DraftData::Pairs(synergy(&text)?)
            }
        };
        self.drafts.insert(query, (Instant::now(), data.clone()));
        Ok(data)
    }
}

// Decode only the expected constructor and column order. Never interpret unknown rows as scores.
fn rows<T: DeserializeOwned>(
    text: &str,
    wrapper: &str,
    class: &str,
    columns: &str,
) -> Result<Vec<T>, Issue> {
    let declaration = format!("class {class}: {columns}");
    let payload = text
        .lines()
        .find_map(|line| line.strip_prefix(wrapper))
        .ok_or(Issue::Unavailable)?;
    let end = if wrapper.ends_with("Positions(") {
        "])))"
    } else {
        "]))"
    };
    let list = payload
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(end))
        .ok_or(Issue::Unavailable)?;
    if list.is_empty() {
        return Ok(vec![]);
    }
    if !text.lines().any(|line| line == declaration) {
        return Err(Issue::Unavailable);
    }
    let prefix = format!("{class}(");
    list.split("),")
        .map(|item| {
            let item = item.strip_prefix(&prefix).ok_or(Issue::Unavailable)?;
            let item = item.strip_suffix(')').unwrap_or(item);
            serde_json::from_str(&format!("[{item}]")).map_err(|_| Issue::Unavailable)
        })
        .collect()
}

fn meta(text: &str, position: &str) -> Result<Vec<Meta>, Issue> {
    let mut class = position.to_owned();
    class[..1].make_ascii_uppercase();
    type Row = (String, u64, u64, f64, f64, u8, u64, Option<u64>);
    let list = rows::<Row>(
        text,
        "LolListLaneMetaChampions(Data(Positions(",
        &class,
        "champion,play,win,pick_rate,ban_rate,tier,rank,rank_prev_patch",
    )?;
    let result: Vec<_> = list
        .into_iter()
        .filter_map(|(name, games, wins, pick, ban, tier, rank, previous)| {
            (games > 0
                && wins <= games
                && tier <= 5
                && rank > 0
                && (0.0..=1.0).contains(&pick)
                && (0.0..=1.0).contains(&ban))
            .then_some(Meta {
                name,
                games,
                wins,
                pick,
                ban,
                tier,
                rank,
                previous: previous.filter(|&p| p > 0),
            })
        })
        .collect();
    if result.is_empty() {
        return Err(Issue::NotFound);
    }
    Ok(result)
}

fn counters(text: &str) -> Result<Vec<Pair>, Issue> {
    let list = rows::<(u64, u64, f64)>(
        text,
        "LolGetChampionAnalysis(Data(",
        "WeakCounter",
        "champion_id,play,counter_win_rate",
    )?;
    Ok(list
        .into_iter()
        .filter_map(|(id, games, rate)| {
            (games > 0 && (0.0..=1.0).contains(&rate)).then_some(Pair { id, games, rate })
        })
        .collect())
}

fn synergy(text: &str) -> Result<Vec<Pair>, Issue> {
    let list = rows::<(u64, u64, u64)>(
        text,
        "LolGetChampionSynergies(Data(",
        "Synergie",
        "synergy_champion_id,play,win",
    )?;
    Ok(list
        .into_iter()
        .filter(|&(_, games, wins)| games > 0 && wins <= games)
        .map(|(id, games, wins)| Pair {
            id,
            games,
            rate: wins as f64 / games as f64,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checks_columns_and_win_perspective() {
        let text = "class WeakCounter: champion_id,play,counter_win_rate\nLolGetChampionAnalysis(Data([WeakCounter(245,400,0.55)]))";
        assert_eq!(counters(text).unwrap()[0].rate, 0.55);
        assert!(counters(&text.replace("counter_win_rate", "my_win_rate")).is_err());
        let pairs=synergy("class Synergie: synergy_champion_id,play,win\nLolGetChampionSynergies(Data([Synergie(1,100,51),Synergie(5,100,54)]))").unwrap();
        assert_eq!(pairs[1].rate, 0.54);
        let list=meta("class Mid: champion,play,win,pick_rate,ban_rate,tier,rank,rank_prev_patch\nLolListLaneMetaChampions(Data(Positions([Mid(\"Twisted Fate\",500,260,0.11,0,1,1,5),Mid(\"Vel'Koz\",300,147,0.06,0.02,2,2,null)])))","mid").unwrap();
        assert_eq!(list[0].previous, Some(5));
        assert_eq!(list[1].previous, None);
        assert_eq!(list[1].name, "Vel'Koz");
    }

    #[test]
    #[ignore = "requires live OP.GG"]
    fn draft_server() {
        tauri::async_runtime::block_on(async {
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(8))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap();
            let mut opgg = Opgg::new(client);
            for position in ["mid", "top", "jungle", "adc", "support"] {
                let query = serde_json::from_value(
                    json!({"patch":"test","kind":"meta","position":position}),
                )
                .unwrap();
                assert!(
                    matches!(opgg.draft(query).await.unwrap(),DraftData::Meta(list) if list.len()>10)
                );
            }
            for (position, champion, ally) in [
                ("mid", "Ahri", "jungle"),
                ("top", "Garen", "jungle"),
                ("jungle", "LeeSin", "mid"),
                ("adc", "Jinx", "support"),
                ("support", "Thresh", "adc"),
            ] {
                let query = serde_json::from_value(
                    json!({"patch":"test","kind":"analysis","position":position,"champion":champion}),
                ).unwrap();
                let data = opgg
                    .draft(query)
                    .await
                    .unwrap_or_else(|e| panic!("{champion}: {e:?}"));
                let data = serde_json::to_value(data).unwrap();
                assert!(data["core_items"]["ids"][0].is_number(), "{champion}");
                assert!(
                    data["runes"]["primary_rune_names"][0].is_string(),
                    "{champion}"
                );
                assert!(
                    data["weak_counters"][0]["champion_id"].is_number(),
                    "{champion}"
                );
                assert!(
                    data["synergies"][ally][0]["synergy_champion_id"].is_number(),
                    "{champion}"
                );
            }
            for query in [
                json!({"patch":"test","kind":"counters","position":"top","champion":"Renekton"}),
                json!({"patch":"test","kind":"synergy","lane":"jungle","position":"top","champion":"Viego"}),
            ] {
                assert!(
                    matches!(opgg.draft(serde_json::from_value(query).unwrap()).await.unwrap(),DraftData::Pairs(list) if !list.is_empty())
                );
            }
        });
    }
}
