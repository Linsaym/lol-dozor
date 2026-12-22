mod log;

use super::{
    CHAMP_SELECT_SESSION, Lockfile, PICKABLE_CHAMPIONS, champion_id, current_lcu, draft_actions,
    draft_bans, lcu_request,
};
use log::PreparationLog;
use reqwest::{Client, Method};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeSet, path::PathBuf, time::Duration};
use tokio::sync::watch;

const READY_CHECK: &str = "/lol-matchmaking/v1/ready-check";
const READY_CHECK_ACCEPT: &str = "/lol-matchmaking/v1/ready-check/accept";
const BANNABLE_CHAMPIONS: &str = "/lol-champ-select/v1/bannable-champion-ids";
const GRID_CHAMPIONS: &str = "/lol-champ-select/v1/all-grid-champions";

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparationSettings {
    auto_accept: bool,
    picks: [Option<u64>; 3],
    bans: [Option<u64>; 3],
    #[serde(default)]
    diagnostics: bool,
}

impl PreparationSettings {
    fn enabled(&self) -> bool {
        self.auto_accept || self.draft_enabled()
    }

    fn draft_enabled(&self) -> bool {
        self.picks.iter().chain(&self.bans).any(Option::is_some)
    }
}

fn ready_check_pending(check: &Value) -> bool {
    check["state"] == "InProgress" && check["playerResponse"] == "None"
}

pub async fn prepare_matches(
    client: Client,
    mut settings: watch::Receiver<PreparationSettings>,
    log_path: PathBuf,
) {
    let mut pending_selection = None;
    let mut log = PreparationLog::new(log_path);
    while settings
        .wait_for(|settings| settings.enabled() || settings.diagnostics || log.enabled())
        .await
        .is_ok()
    {
        let current = *settings.borrow();
        log.set_enabled(current.diagnostics);
        if !current.enabled() && !log.enabled() {
            pending_selection = None;
            continue;
        }
        if log.enabled() {
            log.record(
                "settings",
                json!({
                    "autoAccept": current.auto_accept, "picks": current.picks, "bans": current.bans
                }),
            );
        }
        let mut interval = 1;
        if let Some((lock, phase)) = current_lcu(&client).await {
            if phase == "InProgress" {
                interval = 5;
            }
            let current = *settings.borrow();
            log.set_enabled(current.diagnostics);
            log.phase(phase.as_str().unwrap_or("Unknown"));
            if phase != "ChampSelect" || !current.draft_enabled() {
                pending_selection = None;
            }
            match phase.as_str() {
                Some("ReadyCheck") if current.auto_accept => {
                    if let Some(check) = read_json(&client, &lock, READY_CHECK, &mut log).await
                        && ready_check_pending(&check)
                        && settings.borrow().auto_accept
                    {
                        let response =
                            lcu_request(&client, &lock, Method::POST, READY_CHECK_ACCEPT)
                                .send()
                                .await;
                        log.http("accept_match", Value::Null, &response);
                    }
                }
                Some("ChampSelect") if current.draft_enabled() || log.enabled() => {
                    let _ = complete_draft_action(
                        &client,
                        &lock,
                        &settings,
                        &mut pending_selection,
                        &mut log,
                    )
                    .await;
                }
                _ => {}
            }
        } else {
            pending_selection = None;
            log.phase("Disconnected");
            interval = 3;
        }
        tokio::time::sleep(Duration::from_secs(interval)).await;
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum ActionKind {
    Pick,
    Ban,
}

impl ActionKind {
    fn priorities(self, settings: &PreparationSettings) -> &[Option<u64>] {
        match self {
            Self::Pick => &settings.picks,
            Self::Ban => &settings.bans,
        }
    }

    fn availability_path(self) -> &'static str {
        match self {
            Self::Pick => PICKABLE_CHAMPIONS,
            Self::Ban => BANNABLE_CHAMPIONS,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct DraftAction {
    id: u64,
    cell: u64,
    kind: ActionKind,
    game_id: Option<u64>,
}

fn active_action(session: &Value) -> Option<(DraftAction, i64)> {
    if session["isSpectating"] == true || session["timer"]["phase"] != "BAN_PICK" {
        return None;
    }
    let cell = session["localPlayerCellId"].as_u64()?;
    if !session["myTeam"]
        .as_array()?
        .iter()
        .any(|player| player["cellId"] == cell)
    {
        return None;
    }
    draft_actions(session)
        .filter(|action| {
            action["actorCellId"] == cell
                && action["isAllyAction"] != false
                && action["isInProgress"] == true
                && action["completed"] == false
        })
        .find_map(|action| {
            let kind = match action["type"].as_str()? {
                "pick" => ActionKind::Pick,
                "ban" => ActionKind::Ban,
                _ => return None,
            };
            Some((
                DraftAction {
                    id: action["id"].as_u64()?,
                    cell,
                    kind,
                    game_id: session["gameId"].as_u64(),
                },
                action["championId"].as_i64()?,
            ))
        })
}

fn unavailable_champions(session: &Value, action: DraftAction) -> BTreeSet<u64> {
    let block_picked = action.kind == ActionKind::Ban || session["allowDuplicatePicks"] != true;
    let mut unavailable = draft_bans(session).collect::<BTreeSet<_>>();
    unavailable.extend(
        draft_actions(session)
            .filter(|entry| {
                entry["completed"] == true
                    && (entry["type"] == "ban" || (block_picked && entry["type"] == "pick"))
            })
            .filter_map(|entry| champion_id(&entry["championId"])),
    );
    if action.kind == ActionKind::Ban {
        unavailable.extend(
            session["myTeam"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|player| player["cellId"] != action.cell)
                .flat_map(|player| [&player["championId"], &player["championPickIntent"]])
                .filter_map(champion_id),
        );
    }
    unavailable
}

fn preferred_champion(
    session: &Value,
    action: DraftAction,
    selected: i64,
    available: &BTreeSet<u64>,
    settings: &PreparationSettings,
) -> Option<u64> {
    let unavailable = unavailable_champions(session, action);
    let selectable = |id: &u64| available.contains(id) && !unavailable.contains(id);
    let preferred = action
        .kind
        .priorities(settings)
        .iter()
        .flatten()
        .copied()
        .find(selectable)?;
    if selected != 0 {
        return (action.kind == ActionKind::Pick && u64::try_from(selected) == Ok(preferred))
            .then_some(preferred);
    }
    if action.kind == ActionKind::Pick
        && let Some(player) = session["myTeam"]
            .as_array()?
            .iter()
            .find(|player| player["cellId"] == action.cell)
        && [&player["championId"], &player["championPickIntent"]]
            .into_iter()
            .filter_map(champion_id)
            .any(|id| id != preferred && selectable(&id))
    {
        return None;
    }
    Some(preferred)
}

fn grid_ban_candidates(grid: &Value) -> Option<BTreeSet<u64>> {
    Some(
        grid.as_array()?
            .iter()
            .filter(|row| {
                let selection = &row["selectionStatus"];
                row["disabled"] == false
                    && selection["isBanned"] == false
                    && selection["pickedByOtherOrBanned"] != true
                    && (selection["pickIntented"] != true || selection["pickIntentedByMe"] == true)
            })
            .filter_map(|row| champion_id(&row["id"]))
            .collect(),
    )
}

async fn draft_availability(
    client: &Client,
    lock: &Lockfile,
    kind: ActionKind,
    log: &mut PreparationLog,
) -> Option<BTreeSet<u64>> {
    let response = read_json(client, lock, kind.availability_path(), log).await;
    let ids = response.as_ref().and_then(Value::as_array);
    let use_grid = kind == ActionKind::Ban && ids.is_none_or(Vec::is_empty);
    let available: Option<BTreeSet<u64>> = if use_grid {
        read_json(client, lock, GRID_CHAMPIONS, log)
            .await
            .as_ref()
            .and_then(grid_ban_candidates)
    } else {
        ids.map(|ids| ids.iter().filter_map(champion_id).collect())
    };
    if log.enabled() {
        log.record("availability", json!({
            "kind": kind, "source": if use_grid { GRID_CHAMPIONS } else { kind.availability_path() },
            "idsReturned": ids.map(Vec::len), "availableCount": available.as_ref().map(BTreeSet::len)
        }));
    }
    available
}

async fn read_json(
    client: &Client,
    lock: &Lockfile,
    path: &'static str,
    log: &mut PreparationLog,
) -> Option<Value> {
    let response = lcu_request(client, lock, Method::GET, path).send().await;
    log.http(path, Value::Null, &response);
    let result = response
        .ok()?
        .error_for_status()
        .ok()?
        .json::<Value>()
        .await;
    if result.is_err() && log.enabled() {
        log.record("invalid_json", json!({"path": path}));
    }
    result.ok()
}

#[derive(Clone, Copy)]
struct PendingSelection {
    action: DraftAction,
    champion: u64,
}

impl PendingSelection {
    fn ready(
        self,
        session: &Value,
        turn: (DraftAction, i64),
        settings: &PreparationSettings,
    ) -> bool {
        self.action
            .kind
            .priorities(settings)
            .contains(&Some(self.champion))
            && turn.0 == self.action
            && u64::try_from(turn.1) == Ok(self.champion)
            && !unavailable_champions(session, self.action).contains(&self.champion)
    }
}

async fn complete_draft_action(
    client: &Client,
    lock: &Lockfile,
    settings: &watch::Receiver<PreparationSettings>,
    pending_selection: &mut Option<PendingSelection>,
    log: &mut PreparationLog,
) -> Option<()> {
    let session = read_json(client, lock, CHAMP_SELECT_SESSION, log).await?;
    let turn = active_action(&session);
    if log.enabled() {
        log.record(
            "draft_turn",
            json!({
                "phase": session["timer"]["phase"].as_str(),
                "localCell": session["localPlayerCellId"].as_i64(),
                "spectating": session["isSpectating"].as_bool(),
                "action": turn.map(|(action, selected)| json!({
                    "id": action.id, "kind": action.kind, "selected": selected
                })),
            }),
        );
    }
    let Some(turn @ (action, selected)) = turn else {
        *pending_selection = None;
        return None;
    };
    let current = *settings.borrow();
    if let Some(pending) = *pending_selection {
        let ready = pending.ready(&session, turn, &current);
        if log.enabled() {
            log.record("pending_selection", json!({
                "actionId": pending.action.id, "champion": pending.champion,
                "sameTurn": pending.action == action, "reportedChampion": selected,
                "configured": pending.action.kind.priorities(&current).contains(&Some(pending.champion)),
                "blockedByDraft": unavailable_champions(&session, pending.action).contains(&pending.champion),
                "ready": ready,
            }));
        }
        if ready {
            confirm_selection(client, lock, action, pending.champion, log).await?;
            *pending_selection = None;
            return Some(());
        }
        *pending_selection = None;
    }
    if action.kind == ActionKind::Ban && selected != 0 {
        log.record(
            "draft_decision",
            json!({"actionId": action.id, "reason": "ban_already_selected"}),
        );
        return None;
    }
    if action.kind.priorities(&current).iter().all(Option::is_none) {
        log.record(
            "draft_decision",
            json!({"actionId": action.id, "reason": "no_active_priorities"}),
        );
        return None;
    }
    let available = draft_availability(client, lock, action.kind, log).await?;
    // Recheck the turn after reading availability in case the player has acted meanwhile.
    let session = read_json(client, lock, CHAMP_SELECT_SESSION, log).await?;
    if active_action(&session) != Some(turn) {
        log.record(
            "draft_decision",
            json!({"actionId": action.id, "reason": "turn_changed"}),
        );
        return None;
    }
    let current = *settings.borrow();
    let champion = preferred_champion(&session, action, selected, &available, &current);
    if log.enabled() {
        let blocked = unavailable_champions(&session, action);
        let candidates = action.kind.priorities(&current).iter().flatten().map(|id| {
            json!({"champion": id, "inClientList": available.contains(id), "blockedByDraft": blocked.contains(id)})
        }).collect::<Vec<_>>();
        log.record(
            "draft_decision",
            json!({
                "actionId": action.id, "kind": action.kind, "selected": selected,
                "candidates": candidates, "chosen": champion,
            }),
        );
    }
    let champion = champion?;
    if u64::try_from(selected) == Ok(champion) {
        return confirm_selection(client, lock, action, champion, log).await;
    }
    select_champion(client, lock, action, champion, log).await?;
    *pending_selection = Some(PendingSelection { action, champion });
    Some(())
}

async fn select_champion(
    client: &Client,
    lock: &Lockfile,
    action: DraftAction,
    champion: u64,
    log: &mut PreparationLog,
) -> Option<()> {
    let path = format!("{CHAMP_SELECT_SESSION}/actions/{}", action.id);
    let response = lcu_request(client, lock, Method::PATCH, &path)
        .json(&json!({"championId": champion}))
        .send()
        .await;
    log.http(
        "select_champion",
        json!({"kind": action.kind, "actionId": action.id, "champion": champion}),
        &response,
    );
    response.ok()?.error_for_status().ok()?;
    Some(())
}

async fn confirm_selection(
    client: &Client,
    lock: &Lockfile,
    action: DraftAction,
    champion: u64,
    log: &mut PreparationLog,
) -> Option<()> {
    let path = format!("{CHAMP_SELECT_SESSION}/actions/{}/complete", action.id);
    let response = lcu_request(client, lock, Method::POST, &path).send().await;
    log.http(
        "confirm_selection",
        json!({"kind": action.kind, "actionId": action.id, "champion": champion}),
        &response,
    );
    response.ok()?.error_for_status().ok()?;
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_accept_requires_an_active_unanswered_ready_check() {
        for (state, response, pending) in [
            ("InProgress", Some("None"), true),
            ("InProgress", Some("Accepted"), false),
            ("InProgress", Some("Declined"), false),
            ("InProgress", None, false),
            ("PartyNotReady", Some("None"), false),
            ("Invalid", Some("None"), false),
        ] {
            let check = json!({"state": state, "playerResponse": response});
            assert_eq!(ready_check_pending(&check), pending, "{check}");
        }
        assert!(!ready_check_pending(&Value::Null));
    }

    fn draft(kind: &str) -> Value {
        json!({
            "timer": {"phase": "BAN_PICK"},
            "localPlayerCellId": 0,
            "myTeam": [{"cellId": 0}, {"cellId": 1, "championPickIntent": 103}],
            "bans": {"myTeamBans": [89]},
            "actions": [[{"actorCellId": 0, "id": 4, "type": kind, "isAllyAction": true,
                "isInProgress": true, "completed": false, "championId": 0}],
                [{"actorCellId": 5, "type": "pick", "completed": true, "championId": 51}]]
        })
    }

    #[test]
    fn draft_action_requires_the_local_players_open_turn() {
        let session = draft("pick");
        let (action, selected) = active_action(&session).unwrap();
        assert_eq!((action.id, selected), (4, 0));
        for (key, value) in [
            ("actorCellId", json!(1)),
            ("isAllyAction", json!(false)),
            ("type", json!("vote")),
            ("completed", json!(true)),
            ("isInProgress", json!(false)),
        ] {
            let mut session = session.clone();
            session["actions"][0][0][key] = value;
            assert_eq!(active_action(&session), None, "{key}");
        }
        let mut planning = session.clone();
        planning["timer"]["phase"] = json!("PLANNING");
        assert_eq!(active_action(&planning), None);
        let mut spectator = session;
        spectator["isSpectating"] = json!(true);
        assert_eq!(active_action(&spectator), None);
    }

    #[test]
    fn pick_uses_the_first_available_priority_and_respects_manual_intent() {
        let mut session = draft("pick");
        let (action, selected) = active_action(&session).unwrap();
        let settings = PreparationSettings {
            picks: [Some(89), Some(51), Some(222)],
            ..PreparationSettings::default()
        };
        let available = BTreeSet::from([51, 222, 89, 266]);
        assert_eq!(
            preferred_champion(&session, action, selected, &available, &settings),
            Some(222)
        );
        assert_eq!(
            preferred_champion(
                &session,
                action,
                selected,
                &BTreeSet::from([266]),
                &settings
            ),
            None
        );
        session["myTeam"][0]["championPickIntent"] = json!(266);
        assert_eq!(
            preferred_champion(&session, action, selected, &available, &settings),
            None
        );
        assert_eq!(
            preferred_champion(&session, action, 266, &available, &settings),
            None
        );
        session["myTeam"][0]["championPickIntent"] = json!(222);
        assert_eq!(
            preferred_champion(&session, action, 222, &available, &settings),
            Some(222)
        );
        session["myTeam"][0]["championPickIntent"] = json!(89);
        assert_eq!(
            preferred_champion(&session, action, selected, &available, &settings),
            Some(222)
        );
        session["allowDuplicatePicks"] = json!(true);
        assert_eq!(
            preferred_champion(&session, action, selected, &available, &settings),
            Some(51)
        );
    }

    #[test]
    fn ban_uses_its_own_priorities_and_skips_an_ally_intent() {
        let session = draft("ban");
        let (action, selected) = active_action(&session).unwrap();
        let settings = PreparationSettings {
            picks: [Some(266), None, None],
            bans: [Some(103), Some(25), Some(53)],
            ..PreparationSettings::default()
        };
        assert_eq!(
            preferred_champion(
                &session,
                action,
                selected,
                &BTreeSet::from([266, 53, 103, 25]),
                &settings
            ),
            Some(25)
        );
        assert_eq!(
            preferred_champion(
                &session,
                action,
                selected,
                &BTreeSet::from([266, 53, 103]),
                &settings
            ),
            Some(53)
        );
        assert_eq!(
            preferred_champion(&session, action, -1, &BTreeSet::from([25]), &settings),
            None
        );
        let pick_only = PreparationSettings {
            bans: [None; 3],
            ..settings
        };
        assert_eq!(
            preferred_champion(
                &session,
                action,
                selected,
                &BTreeSet::from([266, 53]),
                &pick_only
            ),
            None
        );
    }

    #[test]
    fn ban_grid_includes_unowned_champions_and_excludes_blocked_entries() {
        let grid = json!([
            {"id": 12, "disabled": false, "owned": false, "selectionStatus": {"isBanned": false}},
            {"id": 78, "disabled": true, "selectionStatus": {"isBanned": false}},
            {"id": 53, "disabled": false, "selectionStatus": {"isBanned": true}},
            {"id": 103, "disabled": false, "selectionStatus": {"isBanned": false, "pickIntented": true}},
            {"id": 25, "disabled": false, "selectionStatus": {"isBanned": false, "pickedByOtherOrBanned": true}},
            {"id": -1, "disabled": false, "selectionStatus": {"isBanned": false}}
        ]);
        assert_eq!(grid_ban_candidates(&grid), Some(BTreeSet::from([12])));
    }

    #[test]
    fn simultaneous_ban_confirms_the_selection_from_the_same_draft() {
        let mut session = json!({
            "gameId": 100,
            "hasSimultaneousBans": true,
            "localPlayerCellId": 8,
            "timer": {"phase": "BAN_PICK"},
            "myTeam": [{"cellId": 7}, {"cellId": 8, "championPickIntent": 131}],
            "actions": [
                [{"actorCellId": 8, "id": 8, "type": "ban", "completed": false,
                  "isInProgress": true, "isAllyAction": true, "championId": 0}],
                [{"actorCellId": 8, "id": 16, "type": "pick", "completed": false,
                  "isInProgress": false, "isAllyAction": true, "championId": 131}]
            ]
        });
        let settings = PreparationSettings {
            bans: [Some(12), Some(78), None],
            ..PreparationSettings::default()
        };
        let (action, selected) = active_action(&session).unwrap();
        let champion = preferred_champion(
            &session,
            action,
            selected,
            &BTreeSet::from([12, 78]),
            &settings,
        )
        .unwrap();
        assert_eq!(action.kind, ActionKind::Ban);
        assert_eq!(champion, 12);
        let pending = PendingSelection { action, champion };
        let ready = |session: &Value, settings: &PreparationSettings| {
            pending.ready(session, active_action(session).unwrap(), settings)
        };
        assert!(!ready(&session, &settings));

        session["actions"][0][0]["championId"] = json!(12);
        assert!(ready(&session, &settings));
        assert!(!ready(&session, &PreparationSettings::default()));
        session["myTeam"][0]["championPickIntent"] = json!(12);
        assert!(!ready(&session, &settings));
        session["myTeam"][0]["championPickIntent"] = json!(0);

        session["actions"][0][0]["championId"] = json!(78);
        assert!(!ready(&session, &settings));
        session["actions"][0][0]["championId"] = json!(12);
        session["gameId"] = json!(101);
        assert!(!ready(&session, &settings));
    }
}
