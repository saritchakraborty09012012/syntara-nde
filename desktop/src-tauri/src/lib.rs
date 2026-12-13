// `host` is public so the contract tests in tests/ can exercise it as an
// integration target (unit-test harnesses cannot embed the comctl32 v6
// manifest; see build.rs and Cargo.toml `[lib] test`).
pub mod host;
// `library` is public for the same reason as `host`: tests/host_contract.rs
// pins the inspect argv and the JSON mapping as an integration target.
pub mod library;
// `agent_tools` is public for the same reason: tests/agent_tools_contract.rs
// pins the path scoping, caps and process rules as an integration target.
pub mod agent_tools;
// `storage` is public for the same reason: tests/storage_contract.rs pins the
// volume recommendation and the 20 GB space rules as an integration target.
mod qdm;
pub mod storage;

use std::sync::{Arc, Mutex};
use tauri::Manager;

/// Shared Tauri state. The download engine is QDM's, see `qdm::mod` for the
/// port notes and upstream attribution; the local host process is ours
/// (see `host`).
pub struct AppState {
    pub engine: Arc<qdm::DownloadEngine>,
    pub host: Mutex<host::HostProcess>,
}

// The host commands live in `host` (not here): a `#[tauri::command] pub fn`
// at the crate root collides with the macro `#[macro_export]` the attribute
// generates (`E0255: __cmd__* defined multiple times`).

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            host::host_status,
            host::host_start,
            host::host_stop,
            host::host_logs,
            library::library_inspect,
            library::library_import,
            storage::storage_list_volumes,
            agent_tools::fs_read,
            agent_tools::fs_list,
            agent_tools::fs_write,
            agent_tools::fs_edit,
            agent_tools::fs_grep,
            agent_tools::fs_glob,
            agent_tools::proc_run,
            agent_tools::todo_get,
            agent_tools::todo_set,
            qdm::commands::download_add,
            qdm::commands::download_start,
            qdm::commands::download_pause,
            qdm::commands::download_resume,
            qdm::commands::download_cancel,
            qdm::commands::download_remove,
            qdm::commands::download_retry,
            qdm::commands::download_get_all,
            qdm::commands::download_missing_files,
            qdm::commands::download_open_file,
            qdm::commands::download_open_folder,
            qdm::commands::download_pause_all,
            qdm::commands::download_resume_all,
            qdm::commands::download_probe,
            qdm::commands::download_provide_auth,
            qdm::commands::config_get,
            qdm::commands::config_set,
            qdm::commands::dialog_select_folder,
            qdm::commands::dialog_select_model_file,
            qdm::commands::storage_list_files,
        ])
        .setup(|app| {
            use tauri::Manager;
            use tauri::menu::{MenuBuilder, MenuItemBuilder};
            use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

            let config = qdm::commands::load_config(app.handle());
            let engine = qdm::DownloadEngine::new(config, app.handle().clone());
            // App start: spawn the hidden local host (plan 1d). With no
            // model configured this records an honest `no_model` status
            // instead of guessing; `host_start` retries once one is chosen.
            let host_process = host::start(&app.handle(), None, None);
            app.manage(AppState {
                engine,
                host: Mutex::new(host_process),
            });
            app.manage(agent_tools::AgentTodo::default());

            let show = MenuItemBuilder::with_id("show", "Show Syntara").build(app)?;
            let quit = MenuItemBuilder::with_id("quit", "Quit Syntara").build(app)?;
            let menu = MenuBuilder::new(app).items(&[&show, &quit]).build()?;

            let mut builder = TrayIconBuilder::with_id("syntara-tray")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(window) = tray.app_handle().get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                builder = builder.icon(icon);
            }
            builder.build(app)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build the Syntara desktop app")
        .run(|app, event| {
            // No orphan host processes: kill the python child whenever the
            // app exits (window close, tray quit, crash-window teardown).
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut host) = state.host.lock() {
                        host.shutdown();
                    }
                }
            }
        })
}
