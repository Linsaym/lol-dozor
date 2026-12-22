use super::guide::{Build, champion_code};
use crate::riot::Issue;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};

const POSITIONS: [&str; 5] = ["top", "jungle", "mid", "adc", "support"];

pub fn arguments(champion: &str, position: &str) -> Result<Value, Issue> {
    let mut fields=[
        "data.core_items.{ids[],ids_names[],play,win}",
        "data.boots.{ids[],ids_names[],play,win}",
        "data.starter_items.{ids[],ids_names[],play,win}",
        "data.runes.{primary_page_name,primary_rune_names[],secondary_page_name,secondary_rune_names[]}",
        "data.fourth_items[].{ids[],ids_names[],play,win}",
        "data.skills.order[]",
        "data.weak_counters[].{champion_id,play,counter_win_rate}",
    ].map(str::to_owned).to_vec();
    for lane in POSITIONS {
        if lane != position {
            fields.push(format!(
                "data.synergies.{lane}[].{{synergy_champion_id,play,win}}"
            ));
        }
    }
    Ok(json!({
        "champion":champion_code(champion)?, "game_mode":"ranked",
        "position":position, "lang":"ru_RU", "desired_output_fields":fields
    }))
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Analysis {
    weak_counters: Option<Vec<Counter>>,
    synergies: Option<BTreeMap<String, Vec<Partner>>>,
    core_items: Option<Build>,
    starter_items: Option<Build>,
    boots: Option<Build>,
    fourth_items: Option<Vec<Build>>,
    runes: Option<Runes>,
    skills: Option<Skills>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Counter {
    champion_id: u64,
    play: u64,
    counter_win_rate: f64,
}

#[derive(Clone, Deserialize, Serialize)]
struct Partner {
    synergy_champion_id: u64,
    play: u64,
    win: u64,
}

#[derive(Clone, Deserialize, Serialize)]
struct Runes {
    primary_page_name: String,
    primary_rune_names: Vec<String>,
    secondary_page_name: String,
    secondary_rune_names: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Skills {
    order: Vec<String>,
}

// The tool reuses a single class for objects with identical columns (e.g. all
// synergy positions). Resolve fields by declaration, not by constructor name.
type Schema<'a> = HashMap<&'a str, Vec<&'a str>>;

fn expand(value: Value, schema: &Schema<'_>) -> Result<Value, Issue> {
    match value {
        Value::Array(values) => values
            .into_iter()
            .map(|v| expand(v, schema))
            .collect::<Result<Vec<_>, _>>()
            .map(Value::Array),
        Value::Object(object) if object.len() == 1 => {
            let (class, items) = object.into_iter().next().ok_or(Issue::Unavailable)?;
            let columns = schema.get(class.as_str()).ok_or(Issue::Unavailable)?;
            let Value::Array(values) = items else {
                return Err(Issue::Unavailable);
            };
            if values.len() != columns.len() {
                return Err(Issue::Unavailable);
            }
            let mut result = serde_json::Map::new();
            for (field, item) in columns.iter().zip(values) {
                result.insert((*field).to_owned(), expand(item, schema)?);
            }
            Ok(Value::Object(result))
        }
        Value::Object(_) => Err(Issue::Unavailable),
        other => Ok(other),
    }
}

pub(super) fn decode(text: &str, prefix: &str) -> Result<Value, Issue> {
    let schema: Schema = text
        .lines()
        .filter_map(|line| {
            let (class, fields) = line.strip_prefix("class ")?.split_once(": ")?;
            Some((class, fields.split(',').collect()))
        })
        .collect();
    let body = text
        .lines()
        .find(|line| line.starts_with(prefix))
        .ok_or(Issue::Unavailable)?;
    // Convert Name(a,b) into {"Name":[a,b]} outside quoted strings only.
    let mut output = String::with_capacity(body.len());
    let mut chars = body.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                output.push(c);
                while let Some(s) = chars.next() {
                    output.push(s);
                    if s == '\\' {
                        output.push(chars.next().ok_or(Issue::Unavailable)?);
                    } else if s == '"' {
                        break;
                    }
                }
            }
            'A'..='Z' => {
                let mut name = String::from(c);
                while let Some(n) = chars.next_if(|v| v.is_ascii_alphanumeric() || *v == '_') {
                    name.push(n);
                }
                if chars.next() != Some('(') || !schema.contains_key(name.as_str()) {
                    return Err(Issue::Unavailable);
                }
                output.push_str(&format!("{{\"{name}\":["));
            }
            ')' => output.push_str("]}"),
            other => output.push(other),
        }
    }
    let raw = serde_json::from_str(&output).map_err(|_| Issue::Unavailable)?;
    expand(raw, &schema)
}

pub fn parse(text: &str) -> Result<Analysis, Issue> {
    let mut result = decode(text, "LolGetChampionAnalysis(")?;
    let data: Analysis =
        serde_json::from_value(result["data"].take()).map_err(|_| Issue::Unavailable)?;
    if data.core_items.is_none() && data.runes.is_none() && data.weak_counters.is_none() {
        return Err(Issue::NotFound);
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolves_columns_skips_missing_sections_and_preserves_quoted_names() {
        let text = r#"class LolGetChampionAnalysis: data
class Data: weak_counters,core_items,synergies
class WeakCounter: play,champion_id,counter_win_rate
class CoreItems: ids,ids_names,play,win
class Synergies: mid,adc
class Mid: synergy_champion_id,play,win

LolGetChampionAnalysis(Data([WeakCounter(450,17,0.54)],CoreItems([10],["Меч (\"A\")"],95,55),Synergies([Mid(103,120,67)],[Mid(222,50,24)])))"#;
        let result = parse(text).unwrap();
        assert_eq!(
            serde_json::to_value(result.core_items.unwrap()).unwrap()["ids_names"][0],
            "Меч (\"A\")"
        );
        assert_eq!(result.weak_counters.unwrap()[0].champion_id, 17);
        assert_eq!(result.synergies.unwrap()["adc"][0].win, 24);
        assert!(parse(&text.replace("450,17", "450")).is_err());
    }
}
