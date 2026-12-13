use chrono::Utc;
use futures::StreamExt;
use reqwest::header;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::types::*;

// ── Constants ────────────────────────────────────────────────────────────────

/// How long a segment can go without receiving data before it is considered stalled.
const SEGMENT_STALL_TIMEOUT: Duration = Duration::from_secs(30);

/// Maximum number of times a failed segment is retried before giving up.
const SEGMENT_MAX_RETRIES: u32 = 5;

/// Total deadline for a capability probe (HEAD / `Range: bytes=0-0`). Probes
/// have no stall watchdog and `add_download` awaits them, so they keep an
/// explicit bound that segment downloads deliberately do not have.
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

// ── Helpers ──────────────────────────────────────────────────────────────────

/// Returns true if the URL contains CDN-signed parameters that commonly expire.
fn is_signed_url(url: &str) -> bool {
    let lower = url.to_lowercase();
    // AWS S3 pre-signed: X-Amz-Expires or X-Amz-Date
    // Azure SAS: se= (signed expiry)
    // CloudFront: Expires= signed cookies
    lower.contains("x-amz-expires")
        || lower.contains("x-amz-credential")
        || lower.contains("x-amz-date")
        || lower.contains("&se=")
        || lower.contains("?se=")
        || lower.contains("&expires=")
        || lower.contains("?expires=")
        || lower.contains("x-goog-signature") // GCS signed
}

/// Classify an `io::Error` for surfacing to the user (and for the retry
/// decision in `is_retryable_segment_error`).
///
/// Disk-full (ENOSPC / ERROR_DISK_FULL) and permission-denied write failures
/// are *not* transient: retrying re-downloads bytes that still cannot be
/// stored, so they get a stable `disk_full:` / `permission_denied:` prefix
/// that the retry classifier treats as non-retryable, plus a message that
/// says what the user should do about it.
fn io_error_string(e: &std::io::Error) -> String {
    let lower = e.to_string().to_lowercase();
    // ENOSPC=28 (POSIX), ERROR_DISK_FULL=112 / ERROR_HANDLE_DISK_FULL=39 (Windows)
    let disk_full = matches!(e.raw_os_error(), Some(28 | 112 | 39))
        || lower.contains("no space left")
        || lower.contains("not enough space");
    if disk_full {
        return format!("disk_full: not enough free disk space ({})", e);
    }
    // EACCES=13 (POSIX), ERROR_ACCESS_DENIED=5 (Windows)
    let permission_denied = e.kind() == std::io::ErrorKind::PermissionDenied
        || lower.contains("permission denied")
        || lower.contains("access is denied");
    if permission_denied {
        return format!("permission_denied: access denied writing file ({})", e);
    }
    e.to_string()
}

fn is_retryable_segment_error(e: &str) -> bool {
    if e == "cancelled" || e == "link_expired" || e.starts_with("auth_required:") {
        return false;
    }
    // Disk-full / permission-denied write failures cannot succeed on retry
    // until the user frees space or fixes permissions (see `io_error_string`).
    if e.starts_with("disk_full:") || e.starts_with("permission_denied:") {
        return false;
    }
    // Parse "HTTP <status>" errors — only retry specific server-side codes.
    // `StatusCode`'s Display is "503 Service Unavailable", so take the leading
    // numeric token instead of parsing the whole rest of the string.
    if let Some(code_str) = e.strip_prefix("HTTP ") {
        let code: u16 = code_str
            .split_whitespace()
            .next()
            .and_then(|token| token.parse().ok())
            .unwrap_or(0);
        return matches!(code, 408 | 429 | 500 | 502 | 503 | 504);
    }
    // Network / IO errors (connection reset, timeout, DNS) → retryable
    true
}

/// Parse the total file size from a `Content-Range: bytes 0-0/12345` header.
fn parse_content_range_total(value: &str) -> i64 {
    value
        .rsplit('/')
        .next()
        .and_then(|s| s.trim().parse::<i64>().ok())
        .unwrap_or(-1)
}

/// Parse the start offset from a `Content-Range: bytes 1234-5678/9012` header.
/// Returns `None` when the header is missing or not in the expected form, so
/// callers can refuse to append to a partial file they cannot vouch for.
fn parse_content_range_start(value: &str) -> Option<u64> {
    let rest = value.trim().strip_prefix("bytes")?.trim_start();
    let range = rest.split('/').next()?.trim();
    let start = range.split('-').next()?.trim();
    start.parse::<u64>().ok()
}

// ── Helpers ─────────────────────────────────────────────────────────────────

fn category_subfolder_name(cat: &DownloadCategory) -> &'static str {
    match cat {
        DownloadCategory::Videos => "Video",
        DownloadCategory::Music => "Music",
        DownloadCategory::Documents => "Documents",
        DownloadCategory::Compressed => "Compressed",
        DownloadCategory::Programs => "Programs",
        DownloadCategory::Other | DownloadCategory::All => "Other",
    }
}

fn get_category(file_name: &str) -> DownloadCategory {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    match ext.as_str() {
        "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" | "xz" | "zst" | "cab" | "iso" | "img" => {
            DownloadCategory::Compressed
        }
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "rtf" | "csv"
        | "epub" | "mobi" => DownloadCategory::Documents,
        "mp3" | "flac" | "wav" | "aac" | "ogg" | "wma" | "m4a" | "opus" => DownloadCategory::Music,
        "mp4" | "mkv" | "avi" | "mov" | "wmv" | "flv" | "webm" | "m4v" | "ts" | "m3u8" => {
            DownloadCategory::Videos
        }
        "exe" | "msi" | "dmg" | "deb" | "rpm" | "appimage" | "apk" | "app" => {
            DownloadCategory::Programs
        }
        _ => DownloadCategory::Other,
    }
}

fn generate_id() -> String {
    Uuid::new_v4().to_string().replace('-', "")[..16].to_string()
}

/// A download id is 16 hex chars — see `generate_id`. Ids double as directory
/// names under the state folder, so anything else (a path separator, `..`, an
/// absolute path) must be rejected before it reaches a filesystem call.
fn is_valid_download_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Longest filename we will hand to the filesystem, in bytes. Windows counts
/// bytes (UTF-16 code units, really) against a 255 limit per component.
const MAX_FILENAME_BYTES: usize = 255;

/// Cut `s` to at most `max_bytes` bytes without splitting a UTF-8 character.
fn truncate_on_char_boundary(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_string()
}

/// Windows refuses to create files whose stem is a reserved device name,
/// and silently strips trailing dots/spaces. Both cases would make the name
/// we recorded diverge from the name that ends up on disk.
fn is_windows_reserved_stem(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    if stem.is_empty() {
        return false;
    }
    let upper = stem.to_ascii_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }
    // COM1..COM9 / LPT1..LPT9 (COM0 and LPT0 are ordinary names).
    if (upper.starts_with("COM") || upper.starts_with("LPT")) && upper.len() == 4 {
        if let Some(digit) = upper.as_bytes().get(3) {
            return digit.is_ascii_digit() && *digit != b'0';
        }
    }
    false
}

fn sanitize_filename(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| {
            if "<>:\"/\\|?*".contains(c) || (c as u32) < 32 {
                '_'
            } else {
                c
            }
        })
        .collect();
    let s = s.trim().to_string();
    // Truncate on a char boundary: `&s[..n]` panics in the middle of a
    // multi-byte character, which any non-ASCII title can trigger.
    let s = truncate_on_char_boundary(&s, MAX_FILENAME_BYTES);
    // Trailing dots/spaces are dropped by Windows, so strip them ourselves.
    let s = s
        .trim_end_matches(|c: char| c == '.' || c == ' ')
        .to_string();
    if s.is_empty() {
        return "download".to_string();
    }
    if is_windows_reserved_stem(&s) {
        return format!("_{}", s);
    }
    s
}

/// Return a filename that does not collide with existing files in `dir`.
/// If `name` is "video.mp4" and it exists, tries "video_1.mp4", "video_2.mp4", …
fn unique_filename(dir: &str, name: &str) -> String {
    let path = Path::new(dir).join(name);
    if !path.exists() {
        return name.to_string();
    }
    let stem = Path::new(name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(name);
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    for i in 1..=999 {
        let candidate = if ext.is_empty() {
            format!("{}_{}", stem, i)
        } else {
            format!("{}_{}.{}", stem, i, ext)
        };
        if !Path::new(dir).join(&candidate).exists() {
            return candidate;
        }
    }
    name.to_string()
}

fn get_filename_from_url(url_str: &str) -> String {
    if let Ok(parsed) = url::Url::parse(url_str) {
        let path = parsed.path();
        if let Some(name) = path.split('/').next_back() {
            if !name.is_empty() {
                let decoded = urlencoding::decode(name).unwrap_or_else(|_| name.into());
                return sanitize_filename(&decoded);
            }
        }
        // Check query params
        for (k, v) in parsed.query_pairs() {
            if k == "filename" || k == "file" || k == "name" {
                return sanitize_filename(&v);
            }
        }
    }
    format!("download_{}", Utc::now().timestamp())
}

fn get_filename_from_headers(headers: &reqwest::header::HeaderMap, url: &str) -> String {
    if let Some(cd) = headers.get("content-disposition") {
        if let Ok(cd_str) = cd.to_str() {
            // RFC5987: filename*=UTF-8''encoded%20name
            if let Some(pos) = cd_str.to_lowercase().find("filename*") {
                let rest = &cd_str[pos..];
                if let Some(eq) = rest.find('=') {
                    let val = rest[eq + 1..].trim();
                    // Strip encoding prefix like UTF-8''
                    let name_enc = if let Some(idx) = val.find("''") {
                        &val[idx + 2..]
                    } else {
                        val
                    };
                    let name_enc = name_enc.split(';').next().unwrap_or("").trim();
                    let name_enc = name_enc.trim_matches('"').trim_matches('\'');
                    if let Ok(decoded) = urlencoding::decode(name_enc) {
                        if !decoded.is_empty() {
                            return sanitize_filename(&decoded);
                        }
                    }
                }
            }
            // Simple filename="..."
            if let Some(pos) = cd_str.to_lowercase().find("filename=") {
                let rest = &cd_str[pos + 9..].trim_start_matches(' ');
                let name = if rest.starts_with('"') {
                    rest[1..].split('"').next().unwrap_or("")
                } else {
                    rest.split(';').next().unwrap_or("").trim()
                };
                if !name.is_empty() {
                    return sanitize_filename(name);
                }
            }
        }
    }
    get_filename_from_url(url)
}

// ── Engine state ─────────────────────────────────────────────────────────────

pub struct DownloadEngine {
    pub state: Arc<Mutex<EngineState>>,
    pub config: Arc<Mutex<AppConfig>>,
    pub app_handle: AppHandle,
    pub client: reqwest::Client,
    pub db_path: PathBuf,
    pub queue_notify: Arc<tokio::sync::Notify>,
    /// Serialises `downloads.json` writers. Snapshot serialisation happens
    /// under the state lock, but the write itself happens after releasing it,
    /// so without this mutex two concurrent saves could interleave onto the
    /// same live file (see `save_state`'s tmp+rename dance).
    pub save_mutex: Arc<Mutex<()>>,
}

/// Snapshot taken atomically at reservation time (see `reserve_start`), so the
/// runner never has to re-read the item — and never has to bail out (leaking
/// its concurrency slot) if the item was removed in between.
struct ReservedStart {
    token: CancellationToken,
    url: String,
    headers: Option<HashMap<String, String>>,
    resumable: bool,
    segments: Vec<DownloadSegment>,
    speed_limit: u64,
}

enum ReserveOutcome {
    Reserved(Box<ReservedStart>),
    /// No free concurrency slot; the item was queued by `reserve_start`.
    SlotFull,
    /// A runner for this id is already live (winding down or running); it is
    /// the only runner allowed to clear the guard, in its finalize path.
    AlreadyRunning,
    NotFound,
}

impl DownloadEngine {
    pub fn new(config: AppConfig, app_handle: AppHandle) -> Arc<Self> {
        // Deviation from QDM: state lives in the app data dir, not inside the
        // download dir, so changing the model storage folder never orphans the
        // resume data of an in-flight download.
        let db_path = app_handle
            .path()
            .app_data_dir()
            .unwrap_or_default()
            .join("qdm");
        std::fs::create_dir_all(&db_path).ok();

        let engine = Arc::new(Self {
            state: Arc::new(Mutex::new(EngineState {
                downloads: HashMap::new(),
                active_tokens: HashMap::new(),
                pending_queue: Vec::new(),
                active_count: 0,
            })),
            config: Arc::new(Mutex::new(config)),
            app_handle,
            client: reqwest::Client::builder()
                .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
                .redirect(reqwest::redirect::Policy::limited(10))
                // Idle timeout per read, NOT a total request deadline: reqwest's
                // `.timeout()` covers the whole request including the body, so a
                // perfectly healthy multi-GB segment that happens to run longer
                // than 60 s would be aborted (and its `.part` progress discarded
                // by the retry path). `read_timeout` only fires when a single
                // read stalls, which is what we actually want to detect.
                .read_timeout(Duration::from_secs(60))
                .connect_timeout(Duration::from_secs(15))
                // Force HTTP/1.1: avoids HTTP/2 multiplexing all segments over one TCP
                // connection, which defeats the purpose of parallel byte-range requests.
                .http1_only()
                // Tune connection pool for multi-segment downloads
                .pool_max_idle_per_host(16)
                .pool_idle_timeout(Duration::from_secs(90))
                .tcp_keepalive(Duration::from_secs(30))
                .tcp_nodelay(true)
                .connection_verbose(false)
                .build()
                .expect("Failed to build HTTP client"),
            db_path,
            queue_notify: Arc::new(tokio::sync::Notify::new()),
            save_mutex: Arc::new(Mutex::new(())),
        });

        // Load saved state synchronously
        let resume_ids = engine.load_state_sync();

        // Deviation from QDM: transfers that were running when the app last
        // closed pick up again on their own instead of waiting for a manual
        // Resume, so a shutdown or reboot never strands a download.
        if !resume_ids.is_empty() {
            let eng_resume = Arc::clone(&engine);
            tauri::async_runtime::spawn(async move {
                for id in resume_ids {
                    eng_resume.resume_download(&id).await;
                }
            });
        }

        // Spawn background queue processor.
        //
        // The processor reserves the concurrency slot *synchronously* via
        // `reserve_start` (which sets the status to Downloading and increments
        // `active_count` under the same state lock that checks the limit)
        // before spawning the runner. Previously it only peeked at
        // `active_count` and spawned a detached task that reserved the slot
        // later, so one pass could drain the whole queue past the limit
        // before any spawned task got scheduled.
        let eng = Arc::clone(&engine);
        tauri::async_runtime::spawn(async move {
            loop {
                eng.queue_notify.notified().await;
                loop {
                    // Prune stale queue entries (removed items, or items whose
                    // intent was already fulfilled by a direct start) and pick
                    // the next candidate. Paused/Failed/Stopped entries are
                    // deferred start intents recorded while an old runner was
                    // still winding down (see `start_download_inner`); they are
                    // only eligible once that runner releases its slot, which
                    // `reserve_start` enforces via the active-token guard.
                    let candidate = {
                        let mut state = eng.state.lock().await;
                        // Snapshot statuses first: the retain closure cannot
                        // also borrow `state.downloads` through the guard.
                        let statuses: HashMap<String, DownloadStatus> = state
                            .downloads
                            .iter()
                            .map(|(item_id, item)| (item_id.clone(), item.status.clone()))
                            .collect();
                        state.pending_queue.retain(|id| {
                            matches!(
                                statuses.get(id),
                                Some(
                                    DownloadStatus::Queued
                                        | DownloadStatus::Paused
                                        | DownloadStatus::Failed
                                        | DownloadStatus::Stopped
                                )
                            )
                        });
                        state.pending_queue.first().cloned()
                    };
                    let Some(next_id) = candidate else { break };

                    match eng.reserve_start(&next_id).await {
                        ReserveOutcome::Reserved(reserved) => {
                            let engine2 = Arc::clone(&eng);
                            tauri::async_runtime::spawn(async move {
                                engine2.run_reserved_download(next_id, *reserved).await;
                            });
                        }
                        // Slot full, or the candidate's previous runner is
                        // still winding down: stop here and wait for the
                        // release notification from `finalize_download`.
                        ReserveOutcome::SlotFull | ReserveOutcome::AlreadyRunning => break,
                        // Item vanished between picking and reserving; the
                        // retain above prunes it on the next iteration.
                        ReserveOutcome::NotFound => continue,
                    }
                }
            }
        });

        engine
    }

    /// Restores persisted downloads. Items that were mid-flight when the app
    /// last exited are downgraded to Paused (as QDM does) and their ids are
    /// returned so `new` can resume them automatically.
    fn load_state_sync(&self) -> Vec<String> {
        let mut previously_active = Vec::new();
        let state_file = self.db_path.join("downloads.json");
        // A missing file is a fresh install; anything else failing to read or
        // parse must be visible, not silently treated as "no history".
        let content = match std::fs::read_to_string(&state_file) {
            Ok(content) => content,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return previously_active,
            Err(e) => {
                log::warn!(
                    "[qdm] failed to read saved downloads from {}: {}",
                    state_file.display(),
                    e
                );
                return previously_active;
            }
        };
        match serde_json::from_str::<Vec<DownloadItem>>(&content) {
            Ok(mut items) => {
                // Use try_lock since we're in a sync context during setup
                match self.state.try_lock() {
                    Ok(mut state) => {
                        for item in &mut items {
                            if item.status == DownloadStatus::Downloading
                                || item.status == DownloadStatus::Assembling
                            {
                                previously_active.push(item.id.clone());
                                item.status = DownloadStatus::Paused;
                                item.speed = 0.0;
                                item.eta = 0;
                            }
                            state.downloads.insert(item.id.clone(), item.clone());
                        }
                    }
                    Err(e) => {
                        log::warn!(
                            "[qdm] could not lock engine state while loading {}: {}",
                            state_file.display(),
                            e
                        );
                    }
                }
            }
            Err(e) => {
                log::warn!(
                    "[qdm] failed to parse saved downloads in {}: {}; history not loaded",
                    state_file.display(),
                    e
                );
            }
        }
        previously_active
    }

    pub async fn save_state(&self) {
        // Serialise writers with `save_mutex`: the snapshot is taken under the
        // state lock, but the write happens after releasing it, so concurrent
        // saves could otherwise interleave onto the same live file.
        let _save_guard = self.save_mutex.lock().await;

        // Serialise while holding the lock, then release it before the I/O so
        // we don't block the tokio worker pool on a disk write.
        let json = {
            let state = self.state.lock().await;
            let items: Vec<&DownloadItem> = state.downloads.values().collect();
            match serde_json::to_string_pretty(&items) {
                Ok(json) => Some(json),
                Err(e) => {
                    log::warn!("[qdm] failed to serialise downloads state: {}", e);
                    None
                }
            }
        };
        let Some(json) = json else { return };

        // Write to a sibling temp file, flush it to disk, then rename over the
        // target: a crash mid-write can no longer truncate `downloads.json`,
        // and readers only ever see the old or the new complete file.
        let state_file = self.db_path.join("downloads.json");
        let tmp_file = self.db_path.join("downloads.json.tmp");
        let mut file = match tokio::fs::File::create(&tmp_file).await {
            Ok(file) => file,
            Err(e) => {
                log::warn!("[qdm] failed to write {}: {}", tmp_file.display(), e);
                return;
            }
        };
        if let Err(e) = file.write_all(json.as_bytes()).await {
            log::warn!("[qdm] failed to write {}: {}", tmp_file.display(), e);
            return;
        }
        if let Err(e) = file.sync_all().await {
            log::warn!("[qdm] failed to sync {}: {}", tmp_file.display(), e);
            return;
        }
        drop(file);
        if let Err(e) = tokio::fs::rename(&tmp_file, &state_file).await {
            log::warn!(
                "[qdm] failed to replace {} with {}: {}",
                tmp_file.display(),
                state_file.display(),
                e
            );
        }
    }

    pub fn emit<S: serde::Serialize + Clone>(&self, event: &str, payload: S) {
        self.app_handle.emit(event, payload).ok();
    }

    // ── URL Probe ─────────────────────────────────────────────────────────

    pub async fn probe_url(
        &self,
        url: &str,
        extra_headers: Option<&HashMap<String, String>>,
    ) -> Result<ProbeResult, String> {
        // First attempt: HEAD request (lightweight, no body)
        match self.probe_via_head(url, extra_headers).await {
            Ok(probe) if probe.file_size > 0 || probe.resumable => return Ok(probe),
            _ => {}
        }
        // Fallback: some CDNs (CloudFront, S3 signed URLs) reject HEAD with 403/405.
        // Send GET Range:bytes=0-0 instead — 206 response confirms resumability.
        self.probe_via_range_get(url, extra_headers).await
    }

    async fn probe_via_head(
        &self,
        url: &str,
        extra_headers: Option<&HashMap<String, String>>,
    ) -> Result<ProbeResult, String> {
        let mut req = self.client.head(url);
        if let Some(hdrs) = extra_headers {
            for (k, v) in hdrs {
                req = req.header(k.as_str(), v.as_str());
            }
        }

        let response = req
            .timeout(PROBE_TIMEOUT)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = response.status();

        if status.is_redirection() {
            if let Some(location) = response.headers().get("location") {
                if let Ok(new_url) = location.to_str() {
                    let absolute = url::Url::parse(url)
                        .and_then(|base| base.join(new_url))
                        .map(|u| u.to_string())
                        .unwrap_or_else(|_| new_url.to_string());
                    return Box::pin(self.probe_url(&absolute, extra_headers)).await;
                }
            }
        }

        if status.is_client_error() || status.is_server_error() {
            return Err(format!("HTTP {}", status));
        }

        let file_size = response
            .headers()
            .get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(-1);

        let resumable = response
            .headers()
            .get("accept-ranges")
            .and_then(|v| v.to_str().ok())
            .map(|v| v == "bytes")
            .unwrap_or(false)
            && file_size > 0;

        let file_name = get_filename_from_headers(response.headers(), url);
        let final_url = response.url().to_string();

        Ok(ProbeResult {
            file_size,
            resumable,
            file_name,
            final_url,
            error: None,
        })
    }

    async fn probe_via_range_get(
        &self,
        url: &str,
        extra_headers: Option<&HashMap<String, String>>,
    ) -> Result<ProbeResult, String> {
        let mut req = self.client.get(url).header("Range", "bytes=0-0");
        if let Some(hdrs) = extra_headers {
            for (k, v) in hdrs {
                req = req.header(k.as_str(), v.as_str());
            }
        }

        let response = req
            .timeout(PROBE_TIMEOUT)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = response.status();

        // 206 = server honours ranges; anything else means non-resumable
        let resumable = status.as_u16() == 206;

        // Content-Range: bytes 0-0/TOTAL — extract TOTAL
        let file_size = response
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .map(parse_content_range_total)
            .unwrap_or_else(|| {
                // Fallback: Content-Length from a 200 response
                response
                    .headers()
                    .get(header::CONTENT_LENGTH)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.parse::<i64>().ok())
                    .unwrap_or(-1)
            });

        let file_name = get_filename_from_headers(response.headers(), url);
        let final_url = response.url().to_string();

        Ok(ProbeResult {
            file_size,
            resumable,
            file_name,
            final_url,
            error: None,
        })
    }

    // ── Add Download ──────────────────────────────────────────────────────

    pub async fn add_download(
        self: &Arc<Self>,
        request: NewDownloadRequest,
    ) -> Result<DownloadItem, String> {
        // Reject relative URLs — reqwest can't request them and they indicate
        // a misclassified web resource (JS, audio notification, etc.)
        if !request.url.starts_with("http://") && !request.url.starts_with("https://") {
            return Err(format!("Relative URL rejected: {}", &request.url));
        }

        let mut file_size = -1i64;
        let mut resumable = false;

        // Always sanitize the filename — it may come from a tab title containing
        // Windows-invalid characters like `|`, `:`, `?`, etc.
        let mut file_name = sanitize_filename(
            &request
                .file_name
                .clone()
                .unwrap_or_else(|| get_filename_from_url(&request.url)),
        );

        match self.probe_url(&request.url, request.headers.as_ref()).await {
            Ok(probe) => {
                file_size = probe.file_size;
                resumable = probe.resumable;
                if request.file_name.is_none() && !probe.file_name.is_empty() {
                    file_name = sanitize_filename(&probe.file_name);
                }
            }
            Err(e) => log::warn!("Probe failed for {}: {}", &request.url, e),
        }

        let (base_save_path, max_segs) = {
            let config = self.config.lock().await;
            (
                request
                    .save_path
                    .clone()
                    .unwrap_or_else(|| config.download_dir.clone()),
                request
                    .max_segments
                    .unwrap_or(config.max_segments_per_download),
            )
        };

        // Route into category subfolder (only when using the default download dir).
        // Use two separate joins to guarantee OS-native path separators.
        let category = get_category(&file_name);
        let save_path = if request.save_path.is_none() {
            PathBuf::from(&base_save_path)
                .join("QDM")
                .join(category_subfolder_name(&category))
                .to_string_lossy()
                .to_string()
        } else {
            base_save_path
        };

        std::fs::create_dir_all(&save_path).ok();

        // Ensure the filename is unique within the save directory
        file_name = unique_filename(&save_path, &file_name);

        // Strip Cookie from the persisted headers so expired session cookies
        // never survive an app restart.  The cookie is kept in `runtime_cookie`
        // (a #[serde(skip)] field) and re-injected into the segment request at
        // download time.
        let (item_headers, runtime_cookie) = {
            let mut hdrs = request.headers.clone().unwrap_or_default();
            let cookie = hdrs.remove("Cookie").or_else(|| hdrs.remove("cookie"));
            let opt = if hdrs.is_empty() { None } else { Some(hdrs) };
            (opt, cookie)
        };

        let item = DownloadItem {
            id: generate_id(),
            url: request.url.clone(),
            file_name: file_name.clone(),
            file_size,
            downloaded: 0,
            progress: 0.0,
            speed: 0.0,
            eta: 0,
            status: DownloadStatus::Queued,
            category: get_category(&file_name),
            date_added: Utc::now().to_rfc3339(),
            date_completed: None,
            save_path,
            resumable,
            segments: Vec::new(),
            max_segments: max_segs,
            error: None,
            headers: item_headers,
            runtime_cookie,
            runtime_auth: None,
            source_page_url: request.source_page_url.clone(),
            ytdlp_quality: request.ytdlp_quality.clone(),
            ytdlp_cookies: request.ytdlp_cookies.clone(),
        };

        let id = item.id.clone();
        {
            let mut state = self.state.lock().await;
            state.downloads.insert(id.clone(), item.clone());
        }
        self.save_state().await;
        self.emit("download:added", &item);

        let auto_start = request.auto_start.unwrap_or(true);
        if auto_start {
            let engine = Arc::clone(self);
            tauri::async_runtime::spawn(async move {
                engine.start_download_inner(id).await;
            });
        }

        Ok(item)
    }

    // ── Start Download ────────────────────────────────────────────────────

    pub async fn start_download(self: &Arc<Self>, id: &str) -> Option<DownloadItem> {
        let item = {
            let state = self.state.lock().await;
            state.downloads.get(id).cloned()
        };

        if item.is_none() {
            return None;
        }
        let item = item.unwrap();
        if item.status == DownloadStatus::Downloading {
            return Some(item);
        }

        let engine = Arc::clone(self);
        let id_owned = id.to_string();
        tauri::async_runtime::spawn(async move {
            engine.start_download_inner(id_owned).await;
        });

        let state = self.state.lock().await;
        state.downloads.get(id).cloned()
    }

    /// Atomically decide whether `id` may start now, queue it, or refuse.
    ///
    /// The concurrency check, the status transition to Downloading, the
    /// `active_count` increment, the run-guard insertion, and the runner
    /// snapshot all happen in ONE state-lock critical section. Previously the
    /// start path read `active_count`, unlocked, and incremented it later, so
    /// simultaneous starts all saw a free slot and blew past the limit. The
    /// run guard is the presence of an entry in `active_tokens` (same lock,
    /// so checked and set atomically with the transition): a second runner
    /// for the same id is refused while the first is live, and only that
    /// runner's finalize path may remove the entry, so a pause-then-quick-
    /// resume can never run two writers over the same `.part` files.
    async fn reserve_start(&self, id: &str) -> ReserveOutcome {
        let (max_concurrent, speed_limit) = {
            let config = self.config.lock().await;
            // A persisted/configured 0 would queue everything forever.
            (config.max_concurrent_downloads.max(1), config.speed_limit)
        };

        let mut state = self.state.lock().await;

        if state.active_tokens.contains_key(id) {
            return ReserveOutcome::AlreadyRunning;
        }

        // Read `active_count` before borrowing the item mutably (the guard
        // borrows as a whole through DerefMut). The lock is held continuously,
        // so this is still one atomic decision.
        if state.active_count >= max_concurrent {
            // No free slot: queue atomically in the same critical section.
            // Safe to flip the status to Queued here because no runner is
            // live for this id (guard checked above), so no finalize path
            // can observe this transition mid-wind-down.
            match state.downloads.get_mut(id) {
                Some(item) => item.status = DownloadStatus::Queued,
                None => return ReserveOutcome::NotFound,
            }
            if !state.pending_queue.contains(&id.to_string()) {
                state.pending_queue.push(id.to_string());
            }
            return ReserveOutcome::SlotFull;
        }

        // Transition + snapshot in one scoped mutable borrow of the item;
        // the bookkeeping fields are updated after the borrow ends.
        let snapshot = match state.downloads.get_mut(id) {
            Some(item) => {
                if item.segments.is_empty() {
                    item.segments = Self::init_segments(item);
                }
                item.status = DownloadStatus::Downloading;
                item.error = None;
                // Re-inject runtime-only auth headers (Cookie, Authorization)
                // so segments can authenticate. These fields are
                // #[serde(skip)] and are never written to downloads.json.
                let mut hdrs = item.headers.clone().unwrap_or_default();
                if let Some(cookie) = &item.runtime_cookie {
                    hdrs.insert("Cookie".to_string(), cookie.clone());
                }
                if let Some(auth) = &item.runtime_auth {
                    hdrs.insert("Authorization".to_string(), auth.clone());
                }
                let headers = if hdrs.is_empty() { None } else { Some(hdrs) };
                Some((
                    item.url.clone(),
                    headers,
                    item.resumable,
                    item.segments.clone(),
                ))
            }
            None => None,
        };
        let Some((url, headers, resumable, segments)) = snapshot else {
            return ReserveOutcome::NotFound;
        };

        state.active_count += 1;
        state.pending_queue.retain(|queued| queued != id);
        let token = CancellationToken::new();
        state.active_tokens.insert(id.to_string(), token.clone());

        ReserveOutcome::Reserved(Box::new(ReservedStart {
            token,
            url,
            headers,
            resumable,
            segments,
            speed_limit,
        }))
    }

    async fn start_download_inner(self: Arc<Self>, id: String) {
        // `id` is used as a directory name under the state folder; refuse
        // anything that is not one of our generated ids before any fs call.
        if !is_valid_download_id(&id) {
            log::warn!(
                "[qdm] refusing to start download with malformed id: {:?}",
                id
            );
            return;
        }

        match self.reserve_start(&id).await {
            ReserveOutcome::Reserved(reserved) => {
                self.run_reserved_download(id, *reserved).await;
            }
            ReserveOutcome::SlotFull | ReserveOutcome::NotFound => {
                // SlotFull: `reserve_start` already queued the item, and the
                // queue processor wakes when a slot frees. NotFound: nothing
                // to do.
            }
            ReserveOutcome::AlreadyRunning => {
                // A previous runner for this id is still winding down (e.g. a
                // resume issued right after a pause). Do not start a second
                // runner and do not touch the item status — the old runner's
                // finalize reads Paused/Stopped to decide its outcome, and
                // flipping it to Queued would make it mark the item Failed.
                // Record a deferred start intent instead; the processor
                // retries once the old runner releases its slot (which
                // notifies the queue).
                let mut state = self.state.lock().await;
                if state.downloads.contains_key(&id) && !state.pending_queue.contains(&id) {
                    state.pending_queue.push(id);
                }
            }
        }
    }

    /// Run one download whose slot, run guard, cancel token, and snapshot were
    /// reserved atomically by `reserve_start`. Always ends in
    /// `finalize_download`, the sole owner of the guard/slot release.
    async fn run_reserved_download(self: Arc<Self>, id: String, reserved: ReservedStart) {
        let ReservedStart {
            token: cancel_token,
            url,
            headers,
            resumable,
            segments,
            speed_limit,
        } = reserved;

        self.emit("download:started", serde_json::json!({ "id": &id }));

        let temp_dir = self.db_path.join(&id);
        if let Err(e) = std::fs::create_dir_all(&temp_dir) {
            log::warn!(
                "[qdm] failed to create temp dir {}: {}",
                temp_dir.display(),
                e
            );
        }

        // Progress reporting task
        let engine_prog = Arc::clone(&self);
        let id_prog = id.clone();
        let cancel_prog = cancel_token.clone();
        let prog_handle = tauri::async_runtime::spawn(async move {
            let mut last_bytes = 0u64;
            let mut last_time = Instant::now();
            let mut speed_ema = 0f64;

            loop {
                tokio::select! {
                    _ = cancel_prog.cancelled() => break,
                    _ = tokio::time::sleep(Duration::from_millis(500)) => {}
                }

                let (downloaded, file_size, status, segs, state_progress, state_eta) = {
                    let state = engine_prog.state.lock().await;
                    match state.downloads.get(&id_prog) {
                        Some(item) => (
                            item.downloaded,
                            item.file_size,
                            item.status.clone(),
                            item.segments.clone(),
                            item.progress,
                            item.eta,
                        ),
                        None => break,
                    }
                };

                if status != DownloadStatus::Downloading {
                    break;
                }

                let elapsed = last_time.elapsed().as_secs_f64();
                if elapsed > 0.0 {
                    let instant_speed = (downloaded.saturating_sub(last_bytes)) as f64 / elapsed;
                    speed_ema = if speed_ema > 0.0 {
                        0.3 * instant_speed + 0.7 * speed_ema
                    } else {
                        instant_speed
                    };
                    speed_ema = speed_ema.max(0.0);
                }
                last_bytes = downloaded;
                last_time = Instant::now();

                // If file_size is known, calculate progress from bytes; otherwise use
                // whatever the yt-dlp stdout task already wrote into state.
                let (progress, eta) = if file_size > 0 {
                    let prog = ((downloaded as f64 / file_size as f64) * 100.0)
                        .min(100.0)
                        .floor();
                    let eta = if speed_ema > 0.0 {
                        ((file_size as u64).saturating_sub(downloaded) as f64 / speed_ema).ceil()
                            as i64
                    } else {
                        0
                    };
                    (prog, eta)
                } else {
                    (state_progress, state_eta)
                };

                // Update item with calculated speed; only override progress/eta when
                // file_size is known (otherwise yt-dlp's own progress values are correct).
                {
                    let mut state = engine_prog.state.lock().await;
                    if let Some(item) = state.downloads.get_mut(&id_prog) {
                        item.speed = speed_ema;
                        if file_size > 0 {
                            item.progress = progress;
                            item.eta = eta;
                        }
                    }
                }

                let prog = DownloadProgress {
                    id: id_prog.clone(),
                    downloaded,
                    progress,
                    speed: speed_ema,
                    eta,
                    segments: segs,
                    status: DownloadStatus::Downloading,
                };
                engine_prog.emit("download:progress", &prog);
            }
        });

        // ── Segment resume validation ─────────────────────────────────────────
        // On app restart, a segment that was Downloading (state=1) when the app
        // crashed may have fewer bytes on disk than `seg.downloaded` records.
        // Truncate the in-memory counter to match the actual file size so the
        // byte-range request resumes from the right offset.
        let mut segments = segments;
        for seg in &mut segments {
            if seg.state == 1 {
                let part_path = temp_dir.join(format!("{}.part", seg.id));
                let actual = tokio::fs::metadata(&part_path)
                    .await
                    .map(|m| m.len())
                    .unwrap_or(0);
                if actual < seg.downloaded {
                    log::warn!(
                        "[{}] seg {} on-disk bytes ({}) < recorded ({}); resetting to {}",
                        id,
                        seg.id,
                        actual,
                        seg.downloaded,
                        actual
                    );
                    // Update both the local copy and the persistent state
                    seg.downloaded = actual;
                    let mut state = self.state.lock().await;
                    if let Some(item) = state.downloads.get_mut(&id) {
                        if let Some(s) = item.segments.iter_mut().find(|s| s.id == seg.id) {
                            s.downloaded = actual;
                        }
                    }
                }
            }
        }

        // Download all pending segments
        let pending_segs: Vec<DownloadSegment> =
            segments.into_iter().filter(|s| s.state != 2).collect();

        let results = self
            .run_segments(
                &id,
                pending_segs,
                &url,
                &headers,
                resumable,
                &temp_dir,
                &cancel_token,
                speed_limit,
            )
            .await;

        // Stop progress reporter
        cancel_token.cancel();
        prog_handle.await.ok();

        // `finalize_download` re-reads the current status itself (Paused /
        // Stopped / removed items keep or discard their parts accordingly),
        // releases this runner's guard and concurrency slot exactly once,
        // and notifies the queue processor. Segment writers have all
        // returned by now, so any cleanup it performs cannot race them.
        self.finalize_download(&id, results).await;
    }

    /// Run segments with IDM-style dynamic splitting.
    ///
    /// A mpsc channel carries completion signals back to the driver loop.
    /// On each completion `try_split_segment` is called: if the largest
    /// not-yet-started segment has ≥ 8 MB remaining it is halved and the
    /// second half is spawned as a new task immediately.
    /// Only NotStarted (state=0) segments are split, so byte ranges never
    /// overlap and the assembly step remains correct.
    async fn run_segments(
        &self,
        id: &str,
        segments: Vec<DownloadSegment>,
        url: &str,
        headers: &Option<HashMap<String, String>>,
        resumable: bool,
        temp_dir: &Path,
        cancel_token: &CancellationToken,
        speed_limit: u64,
    ) -> bool {
        // Channel: tasks send (seg_id, succeeded) on completion.
        // We keep `tx` alive for the duration of the driver loop so `rx.recv()`
        // never spuriously returns None; we exit via `pending_count == 0` instead.
        let (tx, mut rx) = tokio::sync::mpsc::channel::<(String, bool)>(64);
        let mut pending_count: usize = 0;

        // Captures for the inner spawn helper
        let client_ref = &self.client;
        let state_ref = &self.state;

        // Spawn a single segment task and increment pending_count
        macro_rules! spawn_one {
            ($seg:expr) => {{
                let seg: DownloadSegment = $seg;
                let client = client_ref.clone();
                let url_s = url.to_string();
                let hdrs = headers.clone();
                let td = temp_dir.to_path_buf();
                let ct = cancel_token.clone();
                let sa = Arc::clone(state_ref);
                let iid = id.to_string();
                let seg_id = seg.id.clone();
                let tx2 = tx.clone();

                tauri::async_runtime::spawn(async move {
                    let ok = download_segment_with_retry(
                        client,
                        url_s,
                        hdrs,
                        seg,
                        resumable,
                        td,
                        ct,
                        sa.clone(),
                        iid.clone(),
                        speed_limit,
                    )
                    .await;

                    let mut st = sa.lock().await;
                    if let Some(item) = st.downloads.get_mut(&iid) {
                        if let Some(s) = item.segments.iter_mut().find(|s| s.id == seg_id) {
                            match ok {
                                Ok(_) => s.state = 2,
                                Err(ref e) => {
                                    if s.state != 2 {
                                        s.state = 3;
                                    }
                                    // Preserve auth_required errors for finalize_download
                                    // to surface to the user; don't overwrite with a later
                                    // generic error.
                                    if item.error.is_none() {
                                        item.error = Some(e.clone());
                                    }
                                }
                            }
                        }
                    }
                    drop(st);
                    tx2.send((seg_id, ok.is_ok())).await.ok();
                });

                pending_count += 1;
            }};
        }

        // Start all initial segments
        for seg in segments {
            spawn_one!(seg);
        }

        // Driver loop — wait for completions and fire dynamic splits
        while pending_count > 0 {
            match rx.recv().await {
                None => break, // channel closed unexpectedly
                Some((_seg_id, _ok)) => {
                    pending_count -= 1;

                    // Try to grow parallelism by splitting the largest pending segment
                    let split = {
                        let mut st = self.state.lock().await;
                        st.downloads.get_mut(id).and_then(try_split_segment)
                    };
                    if let Some(new_seg) = split {
                        {
                            let mut st = self.state.lock().await;
                            if let Some(item) = st.downloads.get_mut(id) {
                                item.segments.push(new_seg.clone());
                            }
                        }
                        spawn_one!(new_seg);
                    }
                }
            }
        }

        let state = self.state.lock().await;
        state
            .downloads
            .get(id)
            .map(|item| item.segments.iter().all(|s| s.state == 2))
            .unwrap_or(false)
    }

    async fn finalize_download(&self, id: &str, all_done: bool) {
        // This runner owns the run guard (`active_tokens` entry) and one
        // concurrency slot until the very end of this function: they are
        // released exactly once, after all outcome/cleanup decisions, so no
        // new runner can start (or touch the same `.part` files) while this
        // one is still assembling or cleaning up, and a cancel/remove that
        // lands mid-finalize is re-checked at apply time below instead of
        // being overwritten. Segment writers have all returned before this
        // runs, so deleting the temp dir here cannot hit open handles.
        let temp_dir = self.db_path.join(id);
        let mut discard_temp_dir = false;
        let mut discard_output_path: Option<PathBuf> = None;

        let entry_status = {
            let state = self.state.lock().await;
            state.downloads.get(id).map(|i| i.status.clone())
        };
        match entry_status {
            // Removed while running, or cancelled: parts are discarded.
            None | Some(DownloadStatus::Stopped) => discard_temp_dir = true,
            // Paused: keep the parts so a resume can continue from them.
            Some(DownloadStatus::Paused) => {}
            Some(_) => {}
        }
        let proceed = matches!(
            entry_status,
            Some(
                DownloadStatus::Downloading
                    | DownloadStatus::Queued
                    | DownloadStatus::Failed
                    | DownloadStatus::Assembling
                    | DownloadStatus::Completed
            )
        );

        if proceed && all_done {
            // Assemble file. The item may have been removed after the entry
            // check above; snapshot as an Option instead of unwrapping.
            let snapshot = {
                let state = self.state.lock().await;
                state.downloads.get(id).map(|item| {
                    (
                        item.segments.clone(),
                        item.save_path.clone(),
                        item.file_name.clone(),
                        self.db_path.clone(),
                        item.file_size,
                    )
                })
            };

            if let Some((segments, save_path, file_name, db_path, file_size)) = snapshot {
                let temp_dir = db_path.join(id);
                let output_path = PathBuf::from(&save_path).join(&file_name);
                let expected_size = if file_size > 0 { Some(file_size) } else { None };

                let assemble_result = if segments.len() == 1 {
                    let seg = &segments[0];
                    let seg_file = temp_dir.join(format!("{}.part", seg.id));
                    // Size the finished part file must have: the probed total when
                    // known, otherwise the segment's own byte range. `0` means the
                    // length is unknown and there is nothing to verify against.
                    let expected_part = if file_size > 0 {
                        file_size as u64
                    } else if seg.length > 0 {
                        seg.length as u64
                    } else {
                        0
                    };
                    promote_single_segment(&seg_file, &output_path, expected_part).await
                } else {
                    {
                        let mut state = self.state.lock().await;
                        if let Some(item) = state.downloads.get_mut(id) {
                            item.status = DownloadStatus::Assembling;
                        }
                    }
                    self.emit_progress(id).await;
                    assemble_segments_verified(&segments, &temp_dir, &output_path, expected_size)
                        .await
                };

                let mut state = self.state.lock().await;
                if let Some(item) = state.downloads.get_mut(id) {
                    if item.status == DownloadStatus::Stopped {
                        // Cancelled while assembling: keep Stopped (don't overwrite
                        // with Completed/Failed) and discard parts + output below,
                        // once assembly file handles are closed.
                        item.speed = 0.0;
                        discard_temp_dir = true;
                        discard_output_path =
                            Some(PathBuf::from(&item.save_path).join(&item.file_name));
                        drop(state);
                    } else {
                        match assemble_result {
                            Ok(_) => {
                                item.status = DownloadStatus::Completed;
                                item.progress = 100.0;
                                item.speed = 0.0;
                                item.eta = 0;
                                item.date_completed = Some(Utc::now().to_rfc3339());
                                let completed_item = item.clone();
                                drop(state);
                                self.emit("download:completed", &completed_item);
                                if {
                                    let config = self.config.try_lock().ok();
                                    config.map(|c| c.show_notifications).unwrap_or(true)
                                } {
                                    self.emit(
                                        "download:notify",
                                        serde_json::json!({
                                            "title": "Download Complete",
                                            "body": completed_item.file_name
                                        }),
                                    );
                                }
                            }
                            Err(e) => {
                                item.status = DownloadStatus::Failed;
                                item.error = Some(e);
                                let id_str = item.id.clone();
                                let err = item.error.clone();
                                drop(state);
                                self.emit(
                                    "download:failed",
                                    serde_json::json!({ "id": id_str, "error": err }),
                                );
                            }
                        }
                    }
                } else {
                    // Item removed during assembly: discard its parts below.
                    // `remove_download` owns any output-file deletion.
                    discard_temp_dir = true;
                    drop(state);
                }
            } else {
                // Item removed before assembly could start.
                discard_temp_dir = true;
            }
        } else if proceed {
            let mut state = self.state.lock().await;
            if let Some(item) = state.downloads.get_mut(id) {
                if item.status == DownloadStatus::Stopped {
                    // Cancelled after the entry check above: keep Stopped and
                    // discard the parts below instead of marking Failed.
                    item.speed = 0.0;
                    discard_temp_dir = true;
                } else if item.status == DownloadStatus::Paused {
                    // Paused after the entry check: keep the parts for resume.
                } else {
                    // Preserve a specific error (e.g. "auth_required:Basic") that was
                    // set by the segment task, falling back to a generic message.
                    let specific_err = item.error.take();
                    let error_msg = specific_err
                        .clone()
                        .unwrap_or_else(|| "Some segments failed to download".to_string());
                    item.status = DownloadStatus::Failed;
                    item.error = Some(error_msg.clone());
                    let id_str = item.id.clone();
                    drop(state);
                    self.emit(
                        "download:failed",
                        serde_json::json!({ "id": id_str, "error": &error_msg }),
                    );
                    // Emit a dedicated event so the UI can show a credentials dialog
                    if error_msg.starts_with("auth_required:") {
                        let scheme = error_msg.trim_start_matches("auth_required:").to_string();
                        self.emit(
                            "download:auth_required",
                            serde_json::json!({
                                "id": id_str,
                                "scheme": scheme,
                            }),
                        );
                    }
                    // Emit a dedicated event so the UI can offer to re-open the source page
                    if error_msg == "link_expired" {
                        let source_page = {
                            let state = self.state.lock().await;
                            state
                                .downloads
                                .get(&id_str)
                                .and_then(|i| i.source_page_url.clone())
                        };
                        self.emit(
                            "download:link_expired",
                            serde_json::json!({
                                "id": id_str,
                                "sourcePageUrl": source_page,
                            }),
                        );
                    }
                }
            } else {
                // Item removed while the runner was winding down.
                discard_temp_dir = true;
                drop(state);
            }
        }

        if discard_temp_dir {
            remove_temp_dir_with_retry(&temp_dir, "finalize").await;
        }
        if let Some(output_path) = &discard_output_path {
            remove_file_with_retry(output_path, "finalize(cancelled during assembly)").await;
        }

        // Release the run guard and concurrency slot exactly once, here at
        // the end of finalize: presence of our token means this runner owns
        // them (no other runner could have reserved the id meanwhile).
        {
            let mut state = self.state.lock().await;
            if state.active_tokens.remove(id).is_some() {
                state.active_count = state.active_count.saturating_sub(1);
            }
        }
        // A slot just freed: wake the queue processor so queued items (and
        // deferred starts recorded while this runner was winding down) run.
        self.queue_notify.notify_one();

        self.save_state().await;
        self.emit_progress(id).await;
    }

    async fn emit_progress(&self, id: &str) {
        let state = self.state.lock().await;
        if let Some(item) = state.downloads.get(id) {
            let prog = DownloadProgress {
                id: item.id.clone(),
                downloaded: item.downloaded,
                progress: item.progress,
                speed: item.speed,
                eta: item.eta,
                segments: item.segments.clone(),
                status: item.status.clone(),
            };
            drop(state);
            self.emit("download:progress", &prog);
        }
    }

    fn init_segments(item: &DownloadItem) -> Vec<DownloadSegment> {
        if item.file_size <= 0 || !item.resumable {
            return vec![DownloadSegment {
                id: generate_id(),
                offset: 0,
                length: item.file_size,
                downloaded: 0,
                state: 0,
                speed: 0.0,
            }];
        }

        let min_seg_size = 512 * 1024u64; // 512 KB minimum per segment
        // Clamp at the point of use as well as in config handling: a persisted
        // item can carry max_segments = 0, which would divide by zero below.
        let max_segments = item.max_segments.clamp(1, 64) as u64;
        let seg_count = max_segments.min((item.file_size as u64 / min_seg_size).max(1)) as usize;
        let seg_size = item.file_size as u64 / seg_count as u64;

        (0..seg_count)
            .map(|i| {
                let offset = i as u64 * seg_size;
                let length = if i == seg_count - 1 {
                    item.file_size as u64 - offset
                } else {
                    seg_size
                } as i64;
                DownloadSegment {
                    id: generate_id(),
                    offset,
                    length,
                    downloaded: 0,
                    state: 0,
                    speed: 0.0,
                }
            })
            .collect()
    }

    // ── Pause / Resume / Cancel / Remove / Retry ──────────────────────────

    pub async fn pause_download(&self, id: &str) -> Option<DownloadItem> {
        let token = {
            let state = self.state.lock().await;
            state.active_tokens.get(id).cloned()
        };

        if let Some(token) = token {
            token.cancel();
        }

        let mut state = self.state.lock().await;
        // Remove from pending queue
        state.pending_queue.retain(|i| i != id);

        if let Some(item) = state.downloads.get_mut(id) {
            item.status = DownloadStatus::Paused;
            item.speed = 0.0;
            item.eta = 0;
            let item_clone = item.clone();
            drop(state);
            self.emit("download:paused", &item_clone);
            self.save_state().await;
            // Wake the queue processor: if this pause removed a queued item
            // (or the winding-down runner is about to free its slot), queued
            // work must be reconsidered instead of stalling forever.
            self.queue_notify.notify_one();
            Some(item_clone)
        } else {
            None
        }
    }

    pub async fn resume_download(self: &Arc<Self>, id: &str) -> Option<DownloadItem> {
        {
            let mut state = self.state.lock().await;
            if let Some(item) = state.downloads.get_mut(id) {
                if item.status != DownloadStatus::Paused && item.status != DownloadStatus::Failed {
                    return Some(item.clone());
                }
                // Reset failed segments
                for seg in &mut item.segments {
                    if seg.state == 3 {
                        seg.state = 0;
                    }
                }
            }
        }
        self.start_download(id).await
    }

    pub async fn cancel_download(&self, id: &str) -> bool {
        // Never derive a directory to delete from an unvalidated id.
        if !is_valid_download_id(id) {
            log::warn!("[qdm] refusing to cancel malformed id: {:?}", id);
            return false;
        }

        // Snapshot the token AND whether a runner is live, and apply the
        // Stopped transition, in one critical section. The live-check must
        // not be separated from the status set: a runner finalizing between
        // the two could already have passed its cleanup decision, and we'd
        // either delete under its writers or defer to a cleanup that will
        // never run.
        let (token, runner_live) = {
            let mut state = self.state.lock().await;
            let token = state.active_tokens.get(id).cloned();
            let runner_live = token.is_some();
            state.pending_queue.retain(|i| i != id);
            if let Some(item) = state.downloads.get_mut(id) {
                item.status = DownloadStatus::Stopped;
                item.speed = 0.0;
            }
            (token, runner_live)
        };

        if let Some(token) = token {
            token.cancel();
        }

        if !runner_live {
            // No runner: no writer holds the part files, so deleting now is
            // safe. (Doing this from the command thread while a runner is
            // live fails on Windows with ERROR_SHARING_VIOLATION and used to
            // be silently discarded, leaking multi-GB parts; the runner's
            // finalize path owns cleanup in that case, now that it re-checks
            // for Stopped when applying its outcome.)
            let temp_dir = self.db_path.join(id);
            remove_temp_dir_with_retry(&temp_dir, "cancel").await;
        }

        self.emit("download:cancelled", serde_json::json!({ "id": id }));
        self.save_state().await;
        // A cancelled queued/active item may leave the way clear for queued
        // work once its runner releases the slot (finalize also notifies).
        self.queue_notify.notify_one();
        true
    }

    pub async fn remove_download(&self, id: &str, delete_file: bool) -> bool {
        self.cancel_download(id).await;

        // Capture the output path and whether the runner is still live
        // (its token stays in `active_tokens` until its finalize path —
        // the sole owner of the guard/slot release — runs).
        let (file_path, runner_live) = {
            let state = self.state.lock().await;
            (
                state
                    .downloads
                    .get(id)
                    .map(|item| PathBuf::from(&item.save_path).join(&item.file_name)),
                state.active_tokens.contains_key(id),
            )
        };

        {
            let mut state = self.state.lock().await;
            state.downloads.remove(id);
            state.pending_queue.retain(|queued| queued != id);
            // Deliberately do NOT remove `active_tokens` here: clearing the
            // guard from the command thread would let a new runner start
            // while the old one still writes the same part files, and would
            // make the old runner's slot release a no-op (leaking the slot).
            // The runner's finalize removes it and deletes the temp dir
            // (it handles the now-missing item) once its tasks have returned
            // and closed their file handles.
        }

        if delete_file {
            if let Some(path) = file_path {
                if runner_live {
                    // The runner may still be assembling into this path.
                    // Wait for it to release the guard (its handles are
                    // closed by then), then delete — with the failure logged
                    // by the helper instead of silently discarded.
                    let state_arc = Arc::clone(&self.state);
                    let id_owned = id.to_string();
                    tauri::async_runtime::spawn(async move {
                        let exited =
                            wait_for_runner_exit(&state_arc, &id_owned, Duration::from_secs(600))
                                .await;
                        if !exited {
                            log::warn!(
                                "[qdm] timed out waiting for runner {} to exit before deleting {}",
                                id_owned,
                                path.display()
                            );
                        }
                        remove_file_with_retry(&path, "remove_download(delete_file)").await;
                    });
                } else {
                    remove_file_with_retry(&path, "remove_download(delete_file)").await;
                }
            }
        }

        self.emit("download:removed", serde_json::json!({ "id": id }));
        self.save_state().await;
        self.queue_notify.notify_one();
        true
    }

    pub async fn retry_download(self: &Arc<Self>, id: &str) -> Option<DownloadItem> {
        // `db_path.join(id)` is deleted below, so validate the id and require
        // that it names a download we actually know about.
        if !is_valid_download_id(id) {
            log::warn!("[qdm] refusing to retry malformed id: {:?}", id);
            return None;
        }
        // Atomically snapshot whether a runner is live. Retrying over a live
        // runner used to delete its `.part` dir and start a second runner
        // writing the same files; now a live runner is cancelled, marked
        // Paused (so its finalize keeps the outcome Stopped-safe and does
        // not mark Failed("cancelled")), and the reset + restart is deferred
        // to a waiter that runs only after that runner releases the guard.
        let (known, token) = {
            let mut state = self.state.lock().await;
            let known = state.downloads.contains_key(id);
            let token = if known {
                state.active_tokens.get(id).cloned()
            } else {
                None
            };
            if token.is_some() {
                state.pending_queue.retain(|queued| queued != id);
                if let Some(item) = state.downloads.get_mut(id) {
                    item.status = DownloadStatus::Paused;
                    item.speed = 0.0;
                    item.eta = 0;
                }
            }
            (known, token)
        };
        if !known {
            return None;
        }

        if let Some(token) = token {
            token.cancel();
            let engine = Arc::clone(self);
            let id_owned = id.to_string();
            tauri::async_runtime::spawn(async move {
                let exited =
                    wait_for_runner_exit(&engine.state, &id_owned, Duration::from_secs(600)).await;
                if !exited {
                    log::warn!(
                        "[qdm] retry of {} timed out waiting for the previous runner to exit; \
                         deferring the restart to the queue",
                        id_owned
                    );
                    // Still attempt the reset/start path below: `reserve_start`
                    // refuses while a runner is live and records a deferred
                    // intent instead of running a second writer.
                }
                // Runner exited (or timed out): its writers have returned and
                // closed their handles, and its finalize has already removed
                // the parts on the Stopped path; delete again best-effort in
                // case a paused finalize kept them.
                let temp_dir = engine.db_path.join(&id_owned);
                remove_temp_dir_with_retry(&temp_dir, "retry").await;
                {
                    let mut state = engine.state.lock().await;
                    if let Some(item) = state.downloads.get_mut(&id_owned) {
                        item.segments = Vec::new();
                        item.downloaded = 0;
                        item.progress = 0.0;
                        item.speed = 0.0;
                        item.eta = 0;
                        item.error = None;
                        item.date_completed = None;
                    }
                }
                let _ = engine.start_download(&id_owned).await;
            });
            let state = self.state.lock().await;
            return state.downloads.get(id).cloned();
        }

        {
            let mut state = self.state.lock().await;
            if let Some(item) = state.downloads.get_mut(id) {
                item.segments = Vec::new();
                item.downloaded = 0;
                item.progress = 0.0;
                item.error = None;
            }
        }

        let temp_dir = self.db_path.join(id);
        remove_temp_dir_with_retry(&temp_dir, "retry").await;

        self.start_download(id).await
    }

    pub async fn pause_all(&self) {
        // One critical section: drain the pending queue and pause everything
        // in it. Previously the queue was cleared without touching those
        // items, leaving them in `Queued` forever with nothing able to start
        // them again. Also pause every active download and collect the
        // tokens to cancel (cancelling after the lock is released).
        let (tokens, paused_items) = {
            let mut state = self.state.lock().await;
            let mut paused_items: Vec<DownloadItem> = Vec::new();

            let queued_ids: Vec<String> = state.pending_queue.drain(..).collect();
            for queued_id in &queued_ids {
                if let Some(item) = state.downloads.get_mut(queued_id) {
                    if item.status == DownloadStatus::Queued {
                        item.status = DownloadStatus::Paused;
                        item.speed = 0.0;
                        item.eta = 0;
                        paused_items.push(item.clone());
                    }
                }
            }

            let active_ids: Vec<String> = state
                .downloads
                .values()
                .filter(|d| d.status == DownloadStatus::Downloading)
                .map(|d| d.id.clone())
                .collect();
            let mut tokens: Vec<CancellationToken> = Vec::new();
            for active_id in &active_ids {
                if let Some(token) = state.active_tokens.get(active_id) {
                    tokens.push(token.clone());
                }
                if let Some(item) = state.downloads.get_mut(active_id) {
                    item.status = DownloadStatus::Paused;
                    item.speed = 0.0;
                    item.eta = 0;
                    paused_items.push(item.clone());
                }
            }
            (tokens, paused_items)
        };

        for token in tokens {
            token.cancel();
        }
        for item in &paused_items {
            self.emit("download:paused", item);
        }
        self.save_state().await;
        self.queue_notify.notify_one();
    }

    pub async fn resume_all(self: &Arc<Self>) {
        let paused_ids: Vec<String> = {
            let state = self.state.lock().await;
            state
                .downloads
                .values()
                .filter(|d| {
                    d.status == DownloadStatus::Paused || d.status == DownloadStatus::Failed
                })
                .map(|d| d.id.clone())
                .collect()
        };
        for id in paused_ids {
            self.start_download(&id).await;
        }
    }

    pub async fn get_all_downloads(&self) -> Vec<DownloadItem> {
        let state = self.state.lock().await;
        let mut items: Vec<DownloadItem> = state.downloads.values().cloned().collect();
        items.sort_by(|a, b| b.date_added.cmp(&a.date_added));
        items
    }

    /// Ids of completed downloads whose file is no longer at its save
    /// location (moved or deleted outside the app). The record itself is
    /// never touched here — the UI only strikes the row through — so the
    /// entry survives until the user explicitly deletes it.
    pub async fn missing_file_ids(&self) -> Vec<String> {
        let state = self.state.lock().await;
        state
            .downloads
            .iter()
            .filter(|(_, item)| item.status == DownloadStatus::Completed)
            .filter(|(_, item)| !Path::new(&item.save_path).join(&item.file_name).exists())
            .map(|(id, _)| id.clone())
            .collect()
    }

    pub async fn open_file(&self, id: &str) -> bool {
        let (save_path, file_name) = {
            let state = self.state.lock().await;
            match state.downloads.get(id) {
                Some(item) if item.status == DownloadStatus::Completed => {
                    (item.save_path.clone(), item.file_name.clone())
                }
                Some(item) => {
                    log::warn!(
                        "[open_file] id={} status={:?} — not completed, refusing",
                        id,
                        item.status
                    );
                    return false;
                }
                None => {
                    log::warn!("[open_file] id={} — not found in state", id);
                    return false;
                }
            }
        };
        let path = PathBuf::from(&save_path).join(&file_name);
        log::info!(
            "[open_file] id={} save_path={} file_name={} → full_path={}",
            id,
            save_path,
            file_name,
            path.display()
        );

        // If file not at expected location, try to find it by scanning the directory
        let path = if !path.exists() {
            log::warn!(
                "[open_file] file not found at '{}', scanning dir for stem",
                path.display()
            );
            let stem = Path::new(&file_name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&file_name);
            let found = std::fs::read_dir(&save_path).ok().and_then(|mut entries| {
                entries.find_map(|e| {
                    let e = e.ok()?;
                    let name = e.file_name();
                    let name_str = name.to_str()?;
                    if name_str.starts_with(stem) {
                        Some(e.path())
                    } else {
                        None
                    }
                })
            });
            match found {
                Some(p) => {
                    log::info!("[open_file] fallback found: {}", p.display());
                    p
                }
                None => {
                    log::warn!(
                        "[open_file] no matching file found in dir '{}' for stem '{}'",
                        save_path,
                        stem
                    );
                    path
                }
            }
        } else {
            log::info!("[open_file] file exists at expected path");
            path
        };

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            // cmd /c start "" "path" opens the file with its default app, handles spaces correctly
            let path_str = path.to_str().unwrap_or("").replace('"', "\"\"");
            let cmd_arg = format!("/c start \"\" \"{}\"", path_str);
            log::info!("[open_file] running: cmd.exe {}", cmd_arg);
            let ok = std::process::Command::new("cmd.exe")
                .creation_flags(0x08000000)
                .raw_arg(&cmd_arg)
                .spawn()
                .is_ok();
            log::info!("[open_file] spawn ok={}", ok);
            ok
        }
        #[cfg(target_os = "macos")]
        {
            let ok = std::process::Command::new("open")
                .arg(&path)
                .spawn()
                .is_ok();
            log::info!("[open_file] open spawn ok={}", ok);
            ok
        }
        #[cfg(target_os = "linux")]
        {
            let ok = std::process::Command::new("xdg-open")
                .arg(&path)
                .spawn()
                .is_ok();
            log::info!("[open_file] xdg-open spawn ok={}", ok);
            ok
        }
    }

    pub async fn open_folder(&self, id: &str) -> bool {
        let (save_path, file_name) = {
            let state = self.state.lock().await;
            match state.downloads.get(id) {
                Some(item) => (item.save_path.clone(), item.file_name.clone()),
                None => {
                    log::warn!("[open_folder] id={} — not found in state", id);
                    return false;
                }
            }
        };
        let file_path = PathBuf::from(&save_path).join(&file_name);
        log::info!(
            "[open_folder] id={} save_path={} file_name={} full_path={} exists={}",
            id,
            save_path,
            file_name,
            file_path.display(),
            file_path.exists()
        );

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            // raw_arg lets us put inner quotes around the path so Explorer handles spaces correctly
            let arg = if file_path.exists() {
                let p = file_path
                    .to_str()
                    .unwrap_or(&save_path)
                    .replace('"', "\"\"");
                format!("/select,\"{}\"", p)
            } else {
                // File not found — just open the folder
                log::warn!("[open_folder] file not found, opening folder only");
                format!("\"{}\"", save_path.replace('"', "\"\""))
            };
            log::info!("[open_folder] running: explorer.exe {}", arg);
            let ok = std::process::Command::new("explorer.exe")
                .creation_flags(0x08000000)
                .raw_arg(&arg)
                .spawn()
                .is_ok();
            log::info!("[open_folder] spawn ok={}", ok);
            return ok;
        }
        #[cfg(target_os = "macos")]
        {
            let ok = std::process::Command::new("open")
                .args(["-R", file_path.to_str().unwrap_or(&save_path)])
                .spawn()
                .is_ok();
            log::info!("[open_folder] open -R spawn ok={}", ok);
            return ok;
        }
        #[cfg(target_os = "linux")]
        {
            let ok = std::process::Command::new("xdg-open")
                .arg(&save_path)
                .spawn()
                .is_ok();
            log::info!("[open_folder] xdg-open spawn ok={}", ok);
            return ok;
        }
        #[allow(unreachable_code)]
        false
    }

    pub async fn update_config(&self, config: AppConfig) {
        {
            let mut c = self.config.lock().await;
            *c = config;
        }
        // A raised `max_concurrent_downloads` may admit queued items; wake
        // the processor so the change takes effect without waiting for the
        // next download to finish.
        self.queue_notify.notify_one();
    }

    /// Store user-provided credentials for a download that returned 401,
    /// reset all failed segments, and restart the download.
    pub async fn provide_auth(self: &Arc<Self>, id: &str, username: &str, password: &str) -> bool {
        use base64::Engine as _;
        let encoded =
            base64::engine::general_purpose::STANDARD.encode(format!("{}:{}", username, password));
        let auth_value = format!("Basic {}", encoded);

        {
            let mut state = self.state.lock().await;
            let runner_live = state.active_tokens.contains_key(id);
            if let Some(item) = state.downloads.get_mut(id) {
                item.runtime_auth = Some(auth_value);
                // If the failed runner is still winding down, leave the item
                // Paused (its finalize keeps Paused/Stopped outcomes instead
                // of marking Failed) and let the deferred-start intent in
                // `start_download_inner` restart it once the guard clears.
                // With no live runner, Queued + the direct start below is fine.
                item.status = if runner_live {
                    DownloadStatus::Paused
                } else {
                    DownloadStatus::Queued
                };
                item.error = None;
                // Reset all failed/incomplete segments so they retry from scratch
                for seg in &mut item.segments {
                    if seg.state != 2 {
                        seg.state = 0;
                        seg.downloaded = 0;
                    }
                }
            } else {
                return false;
            }
        }

        // Restart the download with the new credentials
        let engine = Arc::clone(self);
        let id_s = id.to_string();
        tauri::async_runtime::spawn(async move {
            engine.start_download_inner(id_s).await;
        });
        true
    }
}

/// Delete a download's temp (`.part`) directory, retrying briefly.
///
/// Callers must only invoke this when no segment writer holds files open
/// (no live runner, or after the runner's tasks have returned): on Windows a
/// delete under open handles fails with ERROR_SHARING_VIOLATION. The brief
/// retry covers the tail of handle release; a final failure is logged with
/// the path instead of being silently discarded (which used to leak GBs of
/// parts). A missing directory is success.
async fn remove_temp_dir_with_retry(path: &Path, context: &str) -> bool {
    if !path.exists() {
        return true;
    }
    const ATTEMPTS: u32 = 5;
    for attempt in 1..=ATTEMPTS {
        match tokio::fs::remove_dir_all(path).await {
            Ok(()) => return true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return true,
            Err(e) => {
                if attempt >= ATTEMPTS {
                    log::warn!(
                        "[qdm] failed to remove temp dir {} ({}): {}",
                        path.display(),
                        context,
                        e
                    );
                    return false;
                }
                log::debug!(
                    "[qdm] removing {} (attempt {}/{}) failed: {}; retrying",
                    path.display(),
                    attempt,
                    ATTEMPTS,
                    e
                );
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    }
    false
}

/// Delete a single file with the same brief-retry-and-log policy as
/// `remove_temp_dir_with_retry` (used for assembled output files).
async fn remove_file_with_retry(path: &Path, context: &str) -> bool {
    if !path.exists() {
        return true;
    }
    const ATTEMPTS: u32 = 5;
    for attempt in 1..=ATTEMPTS {
        match tokio::fs::remove_file(path).await {
            Ok(()) => return true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return true,
            Err(e) => {
                if attempt >= ATTEMPTS {
                    log::warn!(
                        "[qdm] failed to remove file {} ({}): {}",
                        path.display(),
                        context,
                        e
                    );
                    return false;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    }
    false
}

/// Wait until `id`'s runner releases its guard (removes its `active_tokens`
/// entry in finalize), or `timeout` elapses. Polling is deliberate: runners
/// are detached spawned tasks with no JoinHandle registry, and the guard is
/// the authoritative "no writer holds files open" signal.
async fn wait_for_runner_exit(
    state_arc: &Arc<Mutex<EngineState>>,
    id: &str,
    timeout: Duration,
) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        {
            let state = state_arc.lock().await;
            if !state.active_tokens.contains_key(id) {
                return true;
            }
        }
        if Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

// ── Segment downloader ────────────────────────────────────────────────────────

/// Retry wrapper: retries `download_segment_task` up to SEGMENT_MAX_RETRIES times
/// with exponential backoff (500 ms → 1 s → 2 s … capped at 30 s).
/// On each retry the segment's partial progress is reverted so the next attempt
/// starts fresh from an empty file, avoiding double-counting downloaded bytes.
async fn download_segment_with_retry(
    client: reqwest::Client,
    url: String,
    extra_headers: Option<HashMap<String, String>>,
    segment: DownloadSegment,
    resumable: bool,
    temp_dir: PathBuf,
    cancel_token: CancellationToken,
    state_arc: Arc<Mutex<EngineState>>,
    item_id: String,
    speed_limit: u64,
) -> Result<(), String> {
    let seg_file = temp_dir.join(format!("{}.part", segment.id));
    let mut delay_ms: u64 = 500;

    for attempt in 0..=SEGMENT_MAX_RETRIES {
        if attempt > 0 {
            // Revert any bytes counted in the previous failed attempt so the
            // progress counter stays accurate when we restart the segment.
            {
                let mut state = state_arc.lock().await;
                if let Some(item) = state.downloads.get_mut(&item_id) {
                    if let Some(s) = item.segments.iter_mut().find(|s| s.id == segment.id) {
                        item.downloaded = item.downloaded.saturating_sub(s.downloaded);
                        s.downloaded = 0;
                    }
                }
            }
            tokio::fs::remove_file(&seg_file).await.ok();

            tokio::select! {
                _ = cancel_token.cancelled() => return Err("cancelled".to_string()),
                _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => {}
            }
            delay_ms = (delay_ms * 2).min(30_000);
        }

        // Re-read the segment from state so the downloaded offset is accurate.
        let current_seg = {
            let state = state_arc.lock().await;
            state
                .downloads
                .get(&item_id)
                .and_then(|item| item.segments.iter().find(|s| s.id == segment.id))
                .cloned()
                .unwrap_or_else(|| DownloadSegment {
                    downloaded: 0,
                    ..segment.clone()
                })
        };

        match download_segment_task(
            client.clone(),
            url.clone(),
            extra_headers.clone(),
            current_seg,
            resumable,
            temp_dir.clone(),
            cancel_token.clone(),
            state_arc.clone(),
            item_id.clone(),
            speed_limit,
        )
        .await
        {
            Ok(()) => return Ok(()),
            Err(ref e) if e == "cancelled" => return Err(e.clone()),
            Err(e) => {
                if !is_retryable_segment_error(&e) || attempt >= SEGMENT_MAX_RETRIES {
                    return Err(e);
                }
                log::warn!(
                    "Segment {} attempt {}/{} failed: {}. Retrying in {}ms",
                    segment.id,
                    attempt + 1,
                    SEGMENT_MAX_RETRIES,
                    e,
                    delay_ms
                );
            }
        }
    }

    Err("max retries exceeded".to_string())
}

// ── Dynamic segment splitter ──────────────────────────────────────────────────

/// IDM-style dynamic splitter.
///
/// Finds the largest **not-yet-started** (state=0) segment that has at least
/// `MIN_SPLIT_BYTES * 2` bytes remaining, halves it, and returns a new segment
/// covering the second half.  Only NotStarted segments are touched so there is
/// no byte-range overlap with an already-running download.
///
/// The caller is responsible for:
/// 1. Pushing the returned segment into `item.segments`.
/// 2. Spawning a download task for it.
fn try_split_segment(item: &mut DownloadItem) -> Option<DownloadSegment> {
    const MIN_SPLIT_BYTES: u64 = 4 * 1024 * 1024; // 4 MB

    // Count how many segment slots are still available
    let used = item.segments.len() as u32;
    if used >= item.max_segments {
        return None;
    }

    // Find the not-yet-started segment with the most remaining bytes
    let (best_idx, remaining) = item
        .segments
        .iter()
        .enumerate()
        .filter(|(_, s)| s.state == 0 && s.length > 0)
        .map(|(i, s)| (i, (s.length as u64).saturating_sub(s.downloaded)))
        .max_by_key(|&(_, r)| r)?;

    if remaining < MIN_SPLIT_BYTES * 2 {
        return None;
    }

    let split_bytes = remaining / 2;
    let orig = &mut item.segments[best_idx];

    // Shrink the original segment to cover only its first half of remaining
    let new_end_of_orig = orig.offset + orig.downloaded + split_bytes;
    let new_seg_offset = new_end_of_orig;
    let new_seg_length = (orig.offset + orig.length as u64) - new_seg_offset;

    // Update original length
    orig.length = (orig.downloaded + split_bytes) as i64;

    Some(DownloadSegment {
        id: generate_id(),
        offset: new_seg_offset,
        length: new_seg_length as i64,
        downloaded: 0,
        state: 0,
        speed: 0.0,
    })
}

/// Core single-attempt segment download.  Includes a per-segment stall timer:
/// if no data is received for SEGMENT_STALL_TIMEOUT the task returns a
/// retryable error so the retry wrapper can restart it.
async fn download_segment_task(
    client: reqwest::Client,
    url: String,
    extra_headers: Option<HashMap<String, String>>,
    segment: DownloadSegment,
    resumable: bool,
    temp_dir: PathBuf,
    cancel_token: CancellationToken,
    state_arc: Arc<Mutex<EngineState>>,
    item_id: String,
    speed_limit: u64,
) -> Result<(), String> {
    let seg_file = temp_dir.join(format!("{}.part", segment.id));
    let already_downloaded = segment.downloaded;

    // Verify/fix partial file size against what is actually on disk
    let actual_downloaded = if already_downloaded > 0 && seg_file.exists() {
        let file_size = tokio::fs::metadata(&seg_file)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        file_size.min(already_downloaded)
    } else {
        0
    };

    // If segment already fully done, skip
    if segment.length > 0 && actual_downloaded >= segment.length as u64 {
        return Ok(());
    }

    // A Range header is only safe when the segment has a known length, and the
    // response must be validated against it before we append anything.
    let range_start = segment.offset + actual_downloaded;
    let requested_range = resumable && segment.length > 0;

    let mut req = client.get(&url);

    if let Some(hdrs) = &extra_headers {
        for (k, v) in hdrs {
            req = req.header(k.as_str(), v.as_str());
        }
    }

    if requested_range {
        let end = segment.offset + segment.length as u64 - 1;
        req = req.header("Range", format!("bytes={}-{}", range_start, end));
    }

    let response = req.send().await.map_err(|e| e.to_string())?;

    let status = response.status();
    // 401 Unauthorized — surface as a special error so the engine can emit
    // download:auth_required and prompt the user for credentials.
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err("auth_required:Basic".to_string());
    }
    // 403/410 on a CDN-signed URL — the link has likely expired.
    if (status == reqwest::StatusCode::FORBIDDEN || status == reqwest::StatusCode::GONE)
        && is_signed_url(&url)
    {
        return Err("link_expired".to_string());
    }
    if status.is_client_error() || status.is_server_error() {
        return Err(format!("HTTP {}", status));
    }

    // Validate the response before it can touch the part file. Appending is only
    // safe when the server confirms — with 206 + a matching Content-Range start —
    // that the body continues exactly where the bytes already on disk end.
    if requested_range {
        if status != reqwest::StatusCode::PARTIAL_CONTENT {
            return Err(format!(
                "Range request not honoured: HTTP {} (expected 206)",
                status
            ));
        }
        let content_range_start = response
            .headers()
            .get(header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_content_range_start);
        if content_range_start != Some(range_start) {
            return Err(format!(
                "Content-Range does not start at the requested offset {} (got {:?})",
                range_start, content_range_start
            ));
        }
    }

    // Append only in the validated-resume case above; otherwise (re)create the
    // part file so a body served from offset 0 can never be appended to stale
    // bytes left over from an earlier attempt.
    let file = if actual_downloaded > 0 && requested_range {
        tokio::fs::OpenOptions::new()
            .append(true)
            .open(&seg_file)
            .await
            .map_err(|e| io_error_string(&e))?
    } else {
        tokio::fs::File::create(&seg_file)
            .await
            .map_err(|e| io_error_string(&e))?
    };

    let mut writer = tokio::io::BufWriter::new(file);
    let mut stream = response.bytes_stream();

    // Speed throttle state
    let mut bytes_this_second = 0u64;
    let mut window_start = Instant::now();

    // Bytes received by *this* attempt, used to prove the segment completed.
    let mut written_this_attempt = 0u64;

    // Stall detection: reset on every received chunk
    let stall_sleep = tokio::time::sleep(SEGMENT_STALL_TIMEOUT);
    tokio::pin!(stall_sleep);

    loop {
        tokio::select! {
            _ = cancel_token.cancelled() => {
                writer.flush().await.ok();
                return Err("cancelled".to_string());
            }
            // No data for SEGMENT_STALL_TIMEOUT → retryable stall error
            _ = &mut stall_sleep => {
                writer.flush().await.ok();
                return Err("segment stalled (no data)".to_string());
            }
            chunk = stream.next() => {
                match chunk {
                    None => break,
                    Some(Err(e)) => {
                        writer.flush().await.ok();
                        return Err(e.to_string());
                    }
                    Some(Ok(data)) => {
                        // Reset stall timer on every successful chunk
                        stall_sleep.as_mut().reset(
                            tokio::time::Instant::now() + SEGMENT_STALL_TIMEOUT
                        );

                        let bytes = data.len() as u64;
                        writer
                            .write_all(&data)
                            .await
                            .map_err(|e| io_error_string(&e))?;
                        written_this_attempt += bytes;

                        {
                            let mut state = state_arc.lock().await;
                            if let Some(item) = state.downloads.get_mut(&item_id) {
                                item.downloaded += bytes;
                                if let Some(seg) = item.segments.iter_mut().find(|s| s.id == segment.id) {
                                    seg.downloaded += bytes;
                                }
                            }
                        }

                        // Speed throttling
                        if speed_limit > 0 {
                            bytes_this_second += bytes;
                            let elapsed_ms = window_start.elapsed().as_millis() as u64;

                            if elapsed_ms >= 1000 {
                                bytes_this_second = bytes;
                                window_start = Instant::now();
                            } else {
                                let allowed = speed_limit * elapsed_ms / 1000;
                                if bytes_this_second > allowed {
                                    let overshoot_ms =
                                        (bytes_this_second - allowed) * 1000 / speed_limit;
                                    let sleep_ms = overshoot_ms.min(500);
                                    tokio::time::sleep(Duration::from_millis(sleep_ms)).await;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    writer.flush().await.map_err(|e| io_error_string(&e))?;
    // Release the writer so the metadata read below sees the flushed bytes.
    drop(writer);

    // A stream that ends early is not success: without this check a truncated
    // part file would be renamed into place (single-segment downloads) or
    // looked like a finished segment, producing a corrupt "completed" file.
    if segment.length > 0 {
        let expected = segment.length as u64;
        let written_total = if actual_downloaded > 0 && requested_range {
            actual_downloaded + written_this_attempt
        } else {
            written_this_attempt
        };
        let on_disk = tokio::fs::metadata(&seg_file)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        if written_total != expected || on_disk != expected {
            return Err(format!(
                "incomplete segment: expected {} B, stream ended after {} B ({} B on disk)",
                expected, written_total, on_disk
            ));
        }
    }

    Ok(())
}

// ── File assembly ─────────────────────────────────────────────────────────────

/// Assemble segment `.part` files into the final output file.
/// Verifies each segment's size on disk before copying and checks the total
/// assembled size against `expected_size` (from Content-Length) when known.
async fn assemble_segments_verified(
    segments: &[DownloadSegment],
    temp_dir: &Path,
    output_path: &Path,
    expected_size: Option<i64>,
) -> Result<(), String> {
    let mut sorted = segments.to_vec();
    sorted.sort_by_key(|s| s.offset);

    // The assembly loop lives in `assemble_segments_inner` so its output
    // writer (and file handle) is dropped before the error path below
    // unlinks the partial output — on Windows an open handle blocks the
    // delete. Every error path then removes the partially written file under
    // its final name; previously only the total-size mismatch did, leaving
    // corrupt "finished" files behind.
    match assemble_segments_inner(&sorted, temp_dir, output_path, expected_size).await {
        Ok(()) => {
            remove_temp_dir_with_retry(temp_dir, "assemble").await;
            Ok(())
        }
        Err(e) => {
            // Inner writer dropped on return: safe to unlink partial output.
            if let Err(rm_err) = tokio::fs::remove_file(output_path).await {
                if rm_err.kind() != std::io::ErrorKind::NotFound {
                    log::warn!(
                        "[qdm] failed to remove partial output {} after assembly error: {}",
                        output_path.display(),
                        rm_err
                    );
                }
            }
            Err(e)
        }
    }
}

/// Inner assembly loop: the output writer lives and dies here, so every `Err`
/// return drops its handle before the caller unlinks the partial output.
async fn assemble_segments_inner(
    sorted: &[DownloadSegment],
    temp_dir: &Path,
    output_path: &Path,
    expected_size: Option<i64>,
) -> Result<(), String> {
    let output_file = tokio::fs::File::create(output_path)
        .await
        .map_err(|e| format!("Failed to create output file: {}", io_error_string(&e)))?;
    let mut writer = tokio::io::BufWriter::new(output_file);
    let mut total_bytes: u64 = 0;

    for seg in sorted {
        let seg_file = temp_dir.join(format!("{}.part", seg.id));

        if !seg_file.exists() {
            return Err(format!("Segment file missing: {}", seg.id));
        }

        // Verify each part's size before copying to catch truncated downloads
        if seg.length > 0 {
            let actual = tokio::fs::metadata(&seg_file)
                .await
                .map(|m| m.len())
                .unwrap_or(0);
            if actual != seg.length as u64 {
                return Err(format!(
                    "Segment {} size mismatch: expected {} B, got {} B",
                    seg.id, seg.length, actual
                ));
            }
        }

        let mut reader = tokio::fs::File::open(&seg_file)
            .await
            .map_err(|e| io_error_string(&e))?;
        let copied = tokio::io::copy(&mut reader, &mut writer)
            .await
            .map_err(|e| io_error_string(&e))?;
        total_bytes += copied;
    }

    writer.flush().await.map_err(|e| io_error_string(&e))?;

    // Final total-size sanity check
    if let Some(expected) = expected_size {
        if expected > 0 && total_bytes != expected as u64 {
            return Err(format!(
                "Assembly size mismatch: expected {} B, got {} B",
                expected, total_bytes
            ));
        }
    }
    Ok(())
}

/// Move a finished single-segment `.part` file to its final name.
///
/// The part's size is verified first: a stream that ended early used to be
/// renamed straight into place and reported as a completed download. Rename is
/// tried first (fast, same filesystem) and copy+delete is used when the part and
/// the destination live on different volumes.
async fn promote_single_segment(
    seg_file: &Path,
    output_path: &Path,
    expected_len: u64,
) -> Result<(), String> {
    let actual_len = tokio::fs::metadata(seg_file)
        .await
        .map(|m| m.len())
        .map_err(|_| format!("Segment file not found: {}", seg_file.display()))?;

    if expected_len > 0 && actual_len != expected_len {
        return Err(format!(
            "Segment {} size mismatch: expected {} B, got {} B",
            seg_file.display(),
            expected_len,
            actual_len
        ));
    }

    match tokio::fs::rename(seg_file, output_path).await {
        Ok(()) => Ok(()),
        Err(_) => {
            // Cross-volume fallback: copy, then clean the temp dir. A failed
            // copy may leave a partial file under the final name — remove it
            // (logging failures) so it is never mistaken for a complete file.
            if let Err(e) = tokio::fs::copy(seg_file, output_path).await {
                if let Err(rm_err) = tokio::fs::remove_file(output_path).await {
                    if rm_err.kind() != std::io::ErrorKind::NotFound {
                        log::warn!(
                            "[qdm] failed to remove partial output {} after promote copy error: {}",
                            output_path.display(),
                            rm_err
                        );
                    }
                }
                return Err(io_error_string(&e));
            }
            if let Some(td) = seg_file.parent().map(|p| p.to_path_buf()) {
                tauri::async_runtime::spawn(async move {
                    remove_temp_dir_with_retry(&td, "promote_single_segment").await;
                });
            }
            Ok(())
        }
    }
}

// ── Tests ─────────────────────────────────────────────────────────────────────
//
// Pure helpers only: the request/response paths need a live HTTP server, which
// belongs in an integration test rather than here.
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_filename_truncates_multibyte_without_panicking() {
        // 300 × 'é' = 600 bytes: a naive byte slice would land mid-character.
        let name = "é".repeat(300);
        let sanitized = sanitize_filename(&name);
        assert!(sanitized.len() <= MAX_FILENAME_BYTES);
        // Re-encoding proves the cut happened on a character boundary.
        assert_eq!(sanitized.chars().count(), sanitized.len() / 2);
    }

    #[test]
    fn sanitize_filename_strips_trailing_dots_and_spaces() {
        assert_eq!(sanitize_filename("report.pdf. "), "report.pdf");
        assert_eq!(sanitize_filename("   "), "download");
        assert_eq!(sanitize_filename("..."), "download");
    }

    #[test]
    fn sanitize_filename_escapes_windows_reserved_stems() {
        assert_eq!(sanitize_filename("CON"), "_CON");
        assert_eq!(sanitize_filename("nul.txt"), "_nul.txt");
        assert_eq!(sanitize_filename("COM1"), "_COM1");
        // Not reserved names: COM0, COM10, console.log
        assert_eq!(sanitize_filename("COM0"), "COM0");
        assert_eq!(sanitize_filename("COM10"), "COM10");
        assert_eq!(sanitize_filename("console.log"), "console.log");
    }

    #[test]
    fn download_ids_are_validated_before_any_filesystem_use() {
        assert!(is_valid_download_id(&generate_id()));
        assert!(!is_valid_download_id("../../boot"));
        assert!(!is_valid_download_id("0123456789abcde")); // 15 chars
        assert!(!is_valid_download_id("0123456789abcdeff")); // 17 chars
        assert!(!is_valid_download_id("0123456789ABCDEG")); // non-hex 'G'
    }

    #[test]
    fn http_status_display_is_parsed_for_retry_decisions() {
        assert!(is_retryable_segment_error("HTTP 503 Service Unavailable"));
        assert!(is_retryable_segment_error("HTTP 429 Too Many Requests"));
        assert!(is_retryable_segment_error("HTTP 408 Request Timeout"));
        assert!(!is_retryable_segment_error("HTTP 404 Not Found"));
        assert!(!is_retryable_segment_error("auth_required:Basic"));
        assert!(!is_retryable_segment_error("link_expired"));
        assert!(is_retryable_segment_error("connection reset by peer"));
    }

    #[test]
    fn disk_full_and_permission_errors_are_not_retryable() {
        // Retrying re-downloads bytes that cannot be stored; these must fail
        // fast with the actionable message produced by `io_error_string`.
        assert!(!is_retryable_segment_error(
            "disk_full: not enough free disk space (No space left on device (os error 28))"
        ));
        assert!(!is_retryable_segment_error(
            "permission_denied: access denied writing file (Permission denied (os error 13))"
        ));
    }

    #[test]
    fn io_errors_are_classified_by_kind_and_os_code() {
        // ENOSPC (28) / ERROR_DISK_FULL (112): raw codes are preserved even
        // where the OS message text differs between platforms.
        let full = io_error_string(&std::io::Error::from_raw_os_error(28));
        assert!(full.starts_with("disk_full:"), "got: {}", full);
        let full_win = io_error_string(&std::io::Error::from_raw_os_error(112));
        assert!(full_win.starts_with("disk_full:"), "got: {}", full_win);

        let denied = io_error_string(&std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "denied",
        ));
        assert!(denied.starts_with("permission_denied:"), "got: {}", denied);

        // Anything else stays a plain (retryable) message.
        let other = io_error_string(&std::io::Error::new(
            std::io::ErrorKind::ConnectionReset,
            "connection reset by peer",
        ));
        assert!(!other.starts_with("disk_full:"));
        assert!(!other.starts_with("permission_denied:"));
        assert!(is_retryable_segment_error(&other));
    }

    #[test]
    fn content_range_start_is_parsed_strictly() {
        assert_eq!(parse_content_range_start("bytes 0-0/1234"), Some(0));
        assert_eq!(parse_content_range_start("bytes 512-1023/1024"), Some(512));
        assert_eq!(parse_content_range_start("bytes */1024"), None);
        assert_eq!(parse_content_range_start("garbage"), None);
    }
}
