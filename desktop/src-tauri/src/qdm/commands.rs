//! Tauri command surface for the ported QDM download engine.
//!
//! Command names, payloads and return types match QDM's `lib.rs` so the
//! engine-side contract stays identical to upstream.

use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};

use super::types::{
    AppConfig, DownloadItem, DownloadStatus, NewDownloadRequest, ProbeResult, StorageFile,
};
use crate::AppState;

// ── Config helpers ─────────────────────────────────────────────────────

/// Byte-range segments per download. The engine divides the file by this count,
/// so 0 is a division by zero and absurd values open hundreds of connections.
const MAX_SEGMENTS_MIN: u32 = 1;
const MAX_SEGMENTS_MAX: u32 = 64;
/// Simultaneous transfers.
const MAX_CONCURRENT_MIN: u32 = 1;
const MAX_CONCURRENT_MAX: u32 = 16;

/// Clamp a number that came from the UI or a hand-edited config file into
/// `min..=max`. The previous `as u64 as u32` casts silently truncated these
/// values (0 included), which could hand the engine an unusable setting.
fn clamp_count(value: u64, min: u32, max: u32) -> u32 {
    value.clamp(min as u64, max as u64) as u32
}

fn config_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .unwrap_or_default()
        .join("config.json")
}

pub fn default_config(app: &AppHandle) -> AppConfig {
    AppConfig {
        // Deviation from QDM: model files land in a dedicated folder inside
        // app data instead of the user's Downloads directory, so queued
        // multi-file downloads need no per-file save dialog.
        download_dir: app
            .path()
            .app_data_dir()
            .unwrap_or_default()
            .join("models")
            .to_string_lossy()
            .to_string(),
        max_concurrent_downloads: 3,
        max_segments_per_download: 8,
        speed_limit: 0,
        // Syntara renders progress in its own UI; no OS notifications.
        show_notifications: false,
        minimize_to_tray: true,
        start_with_windows: false,
        theme: "dark".to_string(),
        ytdlp_path: String::new(),
        ytdlp_browser: "chrome".to_string(),
    }
}

pub fn load_config(app: &AppHandle) -> AppConfig {
    let path = config_path(app);
    if let Ok(content) = std::fs::read_to_string(&path) {
        if let Ok(stored) = serde_json::from_str::<serde_json::Value>(&content) {
            let defaults = default_config(app);
            return AppConfig {
                download_dir: stored["downloadDir"]
                    .as_str()
                    .unwrap_or(&defaults.download_dir)
                    .to_string(),
                max_concurrent_downloads: clamp_count(
                    stored["maxConcurrentDownloads"]
                        .as_u64()
                        .unwrap_or(defaults.max_concurrent_downloads as u64),
                    MAX_CONCURRENT_MIN,
                    MAX_CONCURRENT_MAX,
                ),
                max_segments_per_download: clamp_count(
                    stored["maxSegmentsPerDownload"]
                        .as_u64()
                        .unwrap_or(defaults.max_segments_per_download as u64),
                    MAX_SEGMENTS_MIN,
                    MAX_SEGMENTS_MAX,
                ),
                speed_limit: stored["speedLimit"]
                    .as_u64()
                    .unwrap_or(defaults.speed_limit),
                show_notifications: stored["showNotifications"]
                    .as_bool()
                    .unwrap_or(defaults.show_notifications),
                minimize_to_tray: stored["minimizeToTray"]
                    .as_bool()
                    .unwrap_or(defaults.minimize_to_tray),
                start_with_windows: stored["startWithWindows"]
                    .as_bool()
                    .unwrap_or(defaults.start_with_windows),
                theme: stored["theme"]
                    .as_str()
                    .unwrap_or(&defaults.theme)
                    .to_string(),
                ytdlp_path: stored["ytdlpPath"]
                    .as_str()
                    .unwrap_or(&defaults.ytdlp_path)
                    .to_string(),
                ytdlp_browser: stored["ytdlpBrowser"]
                    .as_str()
                    .unwrap_or(&defaults.ytdlp_browser)
                    .to_string(),
            };
        }
    }
    default_config(app)
}

pub fn save_config(app: &AppHandle, config: &AppConfig) {
    let path = config_path(app);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).ok();
    }
    if let Ok(json) = serde_json::to_string_pretty(config) {
        std::fs::write(&path, json).ok();
    }
}

// ── Download commands ──────────────────────────────────────────────────

#[tauri::command]
pub async fn download_add(
    state: State<'_, AppState>,
    request: NewDownloadRequest,
) -> Result<DownloadItem, String> {
    state.engine.add_download(request).await
}

#[tauri::command]
pub async fn download_start(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<DownloadItem>, String> {
    Ok(state.engine.start_download(&id).await)
}

#[tauri::command]
pub async fn download_pause(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<DownloadItem>, String> {
    Ok(state.engine.pause_download(&id).await)
}

#[tauri::command]
pub async fn download_resume(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<DownloadItem>, String> {
    Ok(state.engine.resume_download(&id).await)
}

#[tauri::command]
pub async fn download_cancel(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    Ok(state.engine.cancel_download(&id).await)
}

#[tauri::command]
pub async fn download_remove(
    state: State<'_, AppState>,
    id: String,
    delete_file: bool,
) -> Result<bool, String> {
    Ok(state.engine.remove_download(&id, delete_file).await)
}

#[tauri::command]
pub async fn download_retry(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<DownloadItem>, String> {
    Ok(state.engine.retry_download(&id).await)
}

#[tauri::command]
pub async fn download_get_all(state: State<'_, AppState>) -> Result<Vec<DownloadItem>, String> {
    Ok(state.engine.get_all_downloads().await)
}

/// Completed downloads whose file vanished from disk; the UI strikes those
/// rows through but never removes them.
#[tauri::command]
pub async fn download_missing_files(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    Ok(state.engine.missing_file_ids().await)
}

/// Files currently in the model storage folder, newest first. This is the
/// source of truth behind the UI's "Installed" view: a row or an import only
/// proves metadata exists, this proves the bytes are on disk.
///
/// Hidden files and names of transfers that have not completed are skipped —
/// an assembling checkpoint writes its final name before it is finished, and
/// that must not show up as an installed model yet. A missing folder is not
/// an error: a fresh install has nothing to list.
#[tauri::command]
pub async fn storage_list_files(state: State<'_, AppState>) -> Result<Vec<StorageFile>, String> {
    let dir = state.engine.config.lock().await.download_dir.clone();
    let unfinished: std::collections::HashSet<String> = {
        let engine_state = state.engine.state.lock().await;
        engine_state
            .downloads
            .values()
            .filter(|item| item.status != DownloadStatus::Completed)
            .map(|item| item.file_name.clone())
            .collect()
    };
    match tokio::fs::read_dir(&dir).await {
        Ok(mut entries) => {
            let mut files: Vec<StorageFile> = Vec::new();
            loop {
                match entries.next_entry().await {
                    Ok(Some(entry)) => {
                        // A file can vanish (or a dangling link fail to
                        // resolve) between iteration and stat — skip it
                        // instead of failing the whole listing.
                        let Ok(meta) = entry.metadata().await else {
                            continue;
                        };
                        if !meta.is_file() {
                            continue;
                        }
                        let name = entry.file_name().to_string_lossy().to_string();
                        if name.starts_with('.')
                            || name.contains(".part")
                            || unfinished.contains(&name)
                        {
                            continue;
                        }
                        let modified_ms = meta
                            .modified()
                            .ok()
                            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|elapsed| elapsed.as_millis() as u64)
                            .unwrap_or(0);
                        files.push(StorageFile {
                            name,
                            bytes: meta.len(),
                            modified_ms,
                        });
                    }
                    Ok(None) => break,
                    Err(err) => {
                        return Err(format!("Could not read the model storage folder: {err}"));
                    }
                }
            }
            files.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
            Ok(files)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(err) => Err(format!("Could not read the model storage folder: {err}")),
    }
}

#[tauri::command]
pub async fn download_open_file(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    Ok(state.engine.open_file(&id).await)
}

#[tauri::command]
pub async fn download_open_folder(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    Ok(state.engine.open_folder(&id).await)
}

#[tauri::command]
pub async fn download_pause_all(state: State<'_, AppState>) -> Result<(), String> {
    state.engine.pause_all().await;
    Ok(())
}

#[tauri::command]
pub async fn download_resume_all(state: State<'_, AppState>) -> Result<(), String> {
    state.engine.resume_all().await;
    Ok(())
}

#[tauri::command]
pub async fn download_probe(
    state: State<'_, AppState>,
    url: String,
    headers: Option<std::collections::HashMap<String, String>>,
) -> Result<ProbeResult, String> {
    Ok(match state.engine.probe_url(&url, headers.as_ref()).await {
        Ok(result) => result,
        Err(e) => ProbeResult {
            file_size: -1,
            resumable: false,
            file_name: String::new(),
            final_url: url,
            error: Some(e),
        },
    })
}

#[tauri::command]
pub async fn download_provide_auth(
    state: State<'_, AppState>,
    id: String,
    username: String,
    password: String,
) -> Result<bool, String> {
    Ok(state.engine.provide_auth(&id, &username, &password).await)
}

// ── Config commands ────────────────────────────────────────────────────

#[tauri::command]
pub async fn config_get(state: State<'_, AppState>) -> Result<AppConfig, String> {
    Ok(state.engine.config.lock().await.clone())
}

#[tauri::command]
pub async fn config_set(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    config: serde_json::Value,
) -> Result<AppConfig, String> {
    let current = state.engine.config.lock().await.clone();
    let new_config = AppConfig {
        download_dir: config["downloadDir"]
            .as_str()
            .unwrap_or(&current.download_dir)
            .to_string(),
        max_concurrent_downloads: clamp_count(
            config["maxConcurrentDownloads"]
                .as_u64()
                .unwrap_or(current.max_concurrent_downloads as u64),
            MAX_CONCURRENT_MIN,
            MAX_CONCURRENT_MAX,
        ),
        max_segments_per_download: clamp_count(
            config["maxSegmentsPerDownload"]
                .as_u64()
                .unwrap_or(current.max_segments_per_download as u64),
            MAX_SEGMENTS_MIN,
            MAX_SEGMENTS_MAX,
        ),
        speed_limit: config["speedLimit"].as_u64().unwrap_or(current.speed_limit),
        show_notifications: config["showNotifications"]
            .as_bool()
            .unwrap_or(current.show_notifications),
        minimize_to_tray: config["minimizeToTray"]
            .as_bool()
            .unwrap_or(current.minimize_to_tray),
        start_with_windows: config["startWithWindows"]
            .as_bool()
            .unwrap_or(current.start_with_windows),
        theme: config["theme"]
            .as_str()
            .unwrap_or(&current.theme)
            .to_string(),
        ytdlp_path: config["ytdlpPath"]
            .as_str()
            .unwrap_or(&current.ytdlp_path)
            .to_string(),
        ytdlp_browser: config["ytdlpBrowser"]
            .as_str()
            .unwrap_or(&current.ytdlp_browser)
            .to_string(),
    };
    drop(current);
    state.engine.update_config(new_config.clone()).await;
    // Wake the queue processor: a raised `maxConcurrentDownloads` may admit
    // queued downloads immediately (update_config also notifies; this keeps
    // the command layer's contract explicit).
    state.engine.queue_notify.notify_one();
    save_config(&app_handle, &new_config);
    Ok(new_config)
}

// ── Dialog command ─────────────────────────────────────────────────────

#[tauri::command]
pub async fn dialog_select_folder(app_handle: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::{DialogExt, FilePath};
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<FilePath>>();
    app_handle.dialog().file().pick_folder(move |path| {
        tx.send(path).ok();
    });
    Ok(rx.await.ok().flatten().map(|p| format!("{}", p)))
}

/// Pick a model file that already lives on this disk, for the
/// "connect an existing model -> copy or move" flow. The extension filter is
/// a convenience for the picker, not a check: `library_import` reads the
/// file's real metadata and refuses anything that is not one.
#[tauri::command]
pub async fn dialog_select_model_file(app_handle: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::{DialogExt, FilePath};
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<FilePath>>();
    app_handle
        .dialog()
        .file()
        .add_filter(
            "Model files",
            &[
                "gguf",
                "safetensors",
                "ggml",
                "bin",
                "pt",
                "pth",
                "ckpt",
                "onnx",
            ],
        )
        .pick_file(move |path| {
            tx.send(path).ok();
        });
    Ok(rx.await.ok().flatten().map(|p| format!("{}", p)))
}
