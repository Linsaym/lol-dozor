mod analysis;
mod scores;
pub use scores::{Game, Score};
mod draft;
mod guide;
mod transport;

use crate::riot::{Issue, Rank};
pub use draft::{DraftData, DraftQuery};
pub use guide::{Guide, Matchup};
use reqwest::Client;
use serde_json::json;
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use transport::Transport;

fn region(platform: &str) -> Result<&'static str, Issue> {
    let region = match platform {
        "ru" => "RU",
        "euw1" => "EUW",
        "eun1" => "EUNE",
        "na1" => "NA",
        "kr" => "KR",
        "jp1" => "JP",
        "br1" => "BR",
        "la1" => "LAN",
        "la2" => "LAS",
        "oc1" => "OCE",
        "tr1" => "TR",
        "me1" => "ME",
        "ph2" | "sg2" | "th2" => "SG",
        "tw2" => "TW",
        "vn2" => "VN",
        _ => return Err(Issue::UnsupportedRegion),
    };
    Ok(region)
}

type ProfileKey = (&'static str, String, String, bool);

pub struct Opgg {
    transport: Transport,
    ranks: HashMap<ProfileKey, (Instant, Option<Rank>)>,
    guides: HashMap<Matchup, (Instant, Guide)>,
    drafts: HashMap<DraftQuery, (Instant, DraftData)>,
}

impl Opgg {
    pub fn new(client: Client) -> Self {
        Self {
            transport: Transport::new(client),
            ranks: HashMap::new(),
            guides: HashMap::new(),
            drafts: HashMap::new(),
        }
    }

    pub async fn rank(
        &mut self,
        platform: &str,
        name: &str,
        tag: &str,
        flex: bool,
    ) -> Result<Option<Rank>, Issue> {
        let region = region(platform)?;
        let key = (region, name.to_owned(), tag.to_owned(), flex);
        self.ranks
            .retain(|_, (time, _)| time.elapsed() < Duration::from_secs(900));
        if let Some((_, rank)) = self.ranks.get(&key) {
            return Ok(rank.clone());
        }
        let text = self
            .transport
            .call(
                "lol_get_summoner_profile",
                json!({
                    "region":region,"game_name":name,"tag_line":tag,"lang":"ru_RU",
                    "desired_output_fields":["data.summoner.league_stats[].{game_type,win,lose}",
                      "data.summoner.league_stats[].tier_info.{tier,division,lp}"]
                }),
            )
            .await?;
        let rank = parse_rank(&text, flex)?;
        if let Ok(other) = parse_rank(&text, !flex) {
            self.ranks.insert(
                (region, name.to_owned(), tag.to_owned(), !flex),
                (Instant::now(), other),
            );
        }
        self.ranks.insert(key, (Instant::now(), rank.clone()));
        Ok(rank)
    }

    pub async fn guide(&mut self, query: Matchup) -> Result<Guide, Issue> {
        self.guides
            .retain(|_, (time, _)| time.elapsed() < Duration::from_secs(12 * 3600));
        if let Some((_, guide)) = self.guides.get(&query) {
            return Ok(guide.clone());
        }
        let text = self
            .transport
            .call("lol_get_lane_matchup_guide", query.arguments()?)
            .await?;
        let guide = query.parse(&text)?;
        self.guides.insert(query, (Instant::now(), guide.clone()));
        Ok(guide)
    }
}

// The profile tool encodes the requested fields as positional constructors.
// Only decode this exact schema. A change in column order must not swap wins and losses.
fn parse_rank(text: &str, flex: bool) -> Result<Option<Rank>, Issue> {
    let mut lines = text.lines();
    for declaration in [
        "class LolGetSummonerProfile: data",
        "class Data: summoner",
        "class Summoner: league_stats",
        "class LeagueStat: game_type,tier_info,win,lose",
        "class TierInfo: tier,division,lp",
    ] {
        if lines.next() != Some(declaration) {
            return Err(Issue::Unavailable);
        }
    }
    let body = lines
        .find(|line| !line.is_empty())
        .and_then(|line| line.strip_prefix("LolGetSummonerProfile(Data(Summoner("))
        .and_then(|line| line.strip_suffix(")))"))
        .ok_or(Issue::Unavailable)?;
    let arrays = body
        .replace("LeagueStat(", "[")
        .replace("TierInfo(", "[")
        .replace(')', "]");
    type Tier = (Option<String>, Option<u64>, Option<u64>);
    type Entry = (String, Option<Tier>, Option<u64>, Option<u64>);
    let rows: Vec<Entry> = serde_json::from_str(&arrays).map_err(|_| Issue::Unavailable)?;
    let queue = if flex { "FLEXRANKED" } else { "SOLORANKED" };
    let Some((_, info, wins, losses)) = rows.into_iter().find(|row| row.0 == queue) else {
        return Ok(None);
    };
    let Some((Some(tier), division, lp)) = info else {
        return Ok(None);
    };
    let division = match tier.as_str() {
        "MASTER" | "GRANDMASTER" | "CHALLENGER" => "",
        "IRON" | "BRONZE" | "SILVER" | "GOLD" | "PLATINUM" | "EMERALD" | "DIAMOND" => {
            match division {
                Some(1) => "I",
                Some(2) => "II",
                Some(3) => "III",
                Some(4) => "IV",
                _ => return Err(Issue::Unavailable),
            }
        }
        "UNRANKED" => return Ok(None),
        _ => return Err(Issue::Unavailable),
    };
    Ok(Some(Rank {
        tier,
        division: division.to_owned(),
        lp: lp.ok_or(Issue::Unavailable)?,
        wins: wins.ok_or(Issue::Unavailable)?,
        losses: losses.ok_or(Issue::Unavailable)?,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    const PROFILE: &str = r#"class LolGetSummonerProfile: data
class Data: summoner
class Summoner: league_stats
class LeagueStat: game_type,tier_info,win,lose
class TierInfo: tier,division,lp

LolGetSummonerProfile(Data(Summoner([LeagueStat("SOLORANKED",TierInfo("DIAMOND",1,75),448,371),LeagueStat("FLEXRANKED",TierInfo(null,null,null),null,null),LeagueStat("ARENA",TierInfo(null,null,null),null,null)])))"#;
    #[test]
    fn distinguishes_queues_and_missing_data() {
        let rank = parse_rank(PROFILE, false).unwrap().unwrap();
        assert_eq!(
            (rank.division.as_str(), rank.lp, rank.wins, rank.losses),
            ("I", 75, 448, 371)
        );
        assert!(parse_rank(PROFILE, true).unwrap().is_none());
        let flex = PROFILE.replace("null,null,null),null,null", r#""MASTER",1,210),50,32"#);
        assert!(
            parse_rank(&flex, true)
                .unwrap()
                .unwrap()
                .division
                .is_empty()
        );
        assert!(parse_rank(&PROFILE.replace("win,lose", "lose,win"), false).is_err());
        assert!(parse_rank(&PROFILE.replace("448", "null"), false).is_err());
    }

    #[test]
    #[ignore = "requires live OP.GG"]
    fn public_server() {
        tauri::async_runtime::block_on(async {
            let client = Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(8))
                .build()
                .unwrap();
            let mut opgg = Opgg::new(client);
            let query=serde_json::from_value(json!({"champion":"Ahri","opponent":"Zed","championId":103,"opponentId":238,"position":"mid","patch":"test"})).unwrap();
            let guide = opgg.guide(query).await.unwrap();
            let data = serde_json::to_value(guide).unwrap();
            assert!(data["games"].as_u64().unwrap() > 0);
            assert!(data["core"][0]["ids"].is_array());
            assert!(data["runes"][0].is_string());
            opgg.rank("kr", "Hide on bush", "KR1", false).await.unwrap();
            assert_eq!(opgg.ranks.len(), 1);
        });
    }
}
