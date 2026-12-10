fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "client_snapshot",
            "set_auto_accept",
            "key_status",
            "save_key",
            "check_key",
            "player_stats",
            "account_profile",
            "open_reference",
        ]),
    ))
    .expect("failed to build Tauri resources");
}
