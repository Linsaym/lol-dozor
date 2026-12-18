fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "client_snapshot",
            "set_preparation",
            "show_preparation_log",
            "key_status",
            "save_key",
            "check_key",
            "scout_ranks",
            "opgg_rank",
            "opgg_matchup",
            "opgg_draft",
            "player_stats",
            "account_profile",
            "owned_champions",
            "open_reference",
        ]),
    ))
    .expect("failed to build Tauri resources");
}
