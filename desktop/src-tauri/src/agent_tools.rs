//! Phase 4b: the agent's tools as desktop commands.
//!
//! The model proposes a tool call in `web/src/lib/agent/loop.ts`; the webview
//! executes it here, inside the desktop shell, scoped to one project root
//! folder chosen by the user. Safety rules (AGENTS 25/60/68):
//!
//! - every filesystem path is resolved UNDER the project root: absolute
//!   paths, `..`, drive prefixes and symlink escapes are refused;
//! - `proc_run` never touches a shell: it takes an argv array, drains both
//!   pipes on threads (no pipe-buffer deadlock), kills on timeout and caps
//!   how much output it keeps;
//! - the UI additionally gates `fs_write`/`proc_run` with a once/always/deny
//!   prompt (see `web/src/lib/agent/permissions.ts`); this module enforces
//!   the structural limits that must hold regardless of that prompt.
//!
//! Commands are `pub` and the module is exposed from `lib.rs` so the
//! contract tests in `tests/agent_tools_contract.rs` can exercise the pure
//! bodies as an integration target (unit-test harnesses cannot embed the
//! comctl32 v6 manifest; see build.rs and Cargo.toml `[lib] test`).

use std::ffi::OsString;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

/// Text returned by `fs_read` stops here (256 KiB) — enough for source
/// files; larger ones come back `truncated` instead of bloating context.
pub const READ_MAX_BYTES: u64 = 256 * 1024;
/// `fs_write` refuses bigger payloads outright (1 MiB).
pub const WRITE_MAX_BYTES: usize = 1024 * 1024;
/// `fs_list` reports at most this many entries per folder.
pub const LIST_MAX_ENTRIES: usize = 500;
/// Default `proc_run` wall-clock budget; callers may lower it, never raise
/// it past `PROC_TIMEOUT_MAX_S`.
pub const PROC_TIMEOUT_DEFAULT_S: u64 = 60;
pub const PROC_TIMEOUT_MAX_S: u64 = 300;
/// Per-stream output kept from a child process (64 KiB); beyond that the
/// stream keeps being drained but the excess is dropped and flagged.
pub const PROC_OUTPUT_CAP: usize = 64 * 1024;
/// In-memory todo list limits.
pub const TODO_MAX_ITEMS: usize = 200;
pub const TODO_MAX_CHARS: usize = 2000;
/// `fs_grep` returns at most this many matching lines by default.
pub const GREP_MAX_RESULTS: usize = 200;
/// Callers may raise `max_results` up to this hard cap.
pub const GREP_RESULTS_LIMIT: usize = 1000;
/// Files larger than this are skipped by `fs_grep` (2 MiB): a search should
/// never pull a huge generated or vendored file into memory.
pub const GREP_MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// One matched line is cut to this many characters so minified files cannot
/// bloat the model context.
pub const GREP_MAX_LINE_CHARS: usize = 400;
/// `fs_glob` returns at most this many paths by default.
pub const GLOB_MAX_RESULTS: usize = 500;
/// Callers may raise `max_results` up to this hard cap.
pub const GLOB_RESULTS_LIMIT: usize = 2000;
/// Recursive walks stop after this many directory entries.
pub const WALK_MAX_ENTRIES: usize = 50_000;
/// Recursive walks never descend deeper than this many folders.
pub const WALK_MAX_DEPTH: usize = 64;
/// Folders no coding-agent search should ever walk into.
const SKIP_DIRS: &[&str] = &[".git", "node_modules", "target"];

// ------------------------------------------------------------ path scoping

/// Resolve `relative` inside `root`, refusing anything that could escape:
/// absolute/rooted paths, `..`, drive prefixes, and symlinked ancestors
/// whose canonical target leaves the root.
pub fn resolve_under(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let rel = Path::new(relative);
    if rel.is_absolute() || rel.has_root() {
        return Err(format!(
            "path '{relative}' is absolute — give a path inside the project folder"
        ));
    }
    for component in rel.components() {
        match component {
            Component::Normal(_) | Component::CurDir => {}
            _ => {
                return Err(format!(
                    "path '{relative}' escapes the project folder — stay inside it"
                ));
            }
        }
    }

    let root_canon = fs::canonicalize(root)
        .map_err(|e| format!("project folder '{}' is not readable: {e}", root.display()))?;
    let mut existing = root_canon.join(rel);
    let mut tail: Vec<OsString> = Vec::new();
    loop {
        match fs::canonicalize(&existing) {
            Ok(canonical) => {
                if !canonical.starts_with(&root_canon) {
                    return Err(format!(
                        "path '{relative}' resolves outside the project folder (symbolic link?)"
                    ));
                }
                let mut out = canonical;
                for part in tail.iter().rev() {
                    out.push(part);
                }
                return Ok(out);
            }
            Err(_) => match (existing.file_name(), existing.parent()) {
                (Some(name), Some(parent)) => {
                    tail.push(name.to_os_string());
                    existing = parent.to_path_buf();
                }
                _ => {
                    return Err(format!(
                        "path '{relative}' does not exist inside the project folder"
                    ));
                }
            },
        }
    }
}

// ----------------------------------------------------------------- fs_read

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRead {
    /// The path as the caller gave it (relative, for the UI).
    pub path: String,
    pub content: String,
    /// Full file size in bytes on disk.
    pub size: u64,
    /// True when only the first `READ_MAX_BYTES` were returned.
    pub truncated: bool,
}

/// Read a UTF-8 text file under `root`. Binary and non-UTF-8 files are
/// refused with an honest reason rather than lossy garbage in the context.
pub fn read_file(root: &Path, relative: &str, max_bytes: u64) -> Result<FileRead, String> {
    let target = resolve_under(root, relative)?;
    let meta = fs::metadata(&target)
        .map_err(|_| format!("no file at '{relative}' inside the project folder"))?;
    if meta.is_dir() {
        return Err(format!(
            "'{relative}' is a folder — use fs_list to look inside it"
        ));
    }
    let mut file =
        fs::File::open(&target).map_err(|e| format!("could not open '{relative}': {e}"))?;
    let mut buffer = Vec::new();
    file.by_ref()
        .take(max_bytes + 1)
        .read_to_end(&mut buffer)
        .map_err(|e| format!("could not read '{relative}': {e}"))?;
    let truncated = buffer.len() as u64 > max_bytes;
    if truncated {
        buffer.truncate(max_bytes as usize);
    }
    if buffer.contains(&0) {
        return Err(format!(
            "'{relative}' looks like a binary file (NUL byte) — fs_read only serves text"
        ));
    }
    let content = String::from_utf8(buffer).map_err(|_| {
        format!("'{relative}' is not valid UTF-8 text — fs_read only serves text files")
    })?;
    Ok(FileRead {
        path: relative.to_string(),
        content,
        size: meta.len(),
        truncated,
    })
}

// ----------------------------------------------------------------- fs_list

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryInfo {
    pub name: String,
    /// `dir` | `file` | `symlink` | `other`
    pub kind: String,
    /// Byte size for files; null for folders.
    pub size: Option<u64>,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirList {
    pub path: String,
    pub entries: Vec<DirEntryInfo>,
    /// True when more entries exist than `max_entries` allowed.
    pub truncated: bool,
}

/// List one folder under `root`; folders sort before files, then by name.
pub fn list_dir(root: &Path, relative: &str, max_entries: usize) -> Result<DirList, String> {
    let target = resolve_under(root, relative)?;
    let meta = fs::metadata(&target)
        .map_err(|_| format!("no folder at '{relative}' inside the project folder"))?;
    if !meta.is_dir() {
        return Err(format!("'{relative}' is a file — use fs_read to open it"));
    }
    let read = fs::read_dir(&target).map_err(|e| format!("could not list '{relative}': {e}"))?;
    let mut entries: Vec<DirEntryInfo> = Vec::new();
    let mut truncated = false;
    for entry in read {
        let entry = match entry {
            Ok(entry) => entry,
            Err(e) => return Err(format!("could not list '{relative}': {e}")),
        };
        if entries.len() >= max_entries {
            truncated = true;
            continue;
        }
        let file_type = entry.file_type().ok();
        let (kind, size) = match &file_type {
            Some(t) if t.is_dir() => ("dir", None),
            Some(t) if t.is_symlink() => ("symlink", None),
            Some(t) if t.is_file() => ("file", entry.metadata().ok().map(|m| m.len())),
            Some(_) => ("other", None),
            None => ("other", None),
        };
        entries.push(DirEntryInfo {
            name: entry.file_name().to_string_lossy().into_owned(),
            kind: kind.to_string(),
            size,
        });
    }
    entries.sort_by(|a, b| {
        let a_dir = a.kind == "dir";
        let b_dir = b.kind == "dir";
        b_dir.cmp(&a_dir).then_with(|| a.name.cmp(&b.name))
    });
    Ok(DirList {
        path: relative.to_string(),
        entries,
        truncated,
    })
}

// ---------------------------------------------------------------- fs_write

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileWrite {
    pub path: String,
    pub bytes: usize,
}

/// Create-or-overwrite a UTF-8 text file under `root` (parent folders are
/// created as needed).
pub fn write_file(
    root: &Path,
    relative: &str,
    content: &str,
    max_bytes: usize,
) -> Result<FileWrite, String> {
    if relative.trim().is_empty() {
        return Err("a target path is required".to_string());
    }
    if content.len() > max_bytes {
        return Err(format!(
            "refusing to write {} bytes — the limit is {max_bytes}",
            content.len()
        ));
    }
    let target = resolve_under(root, relative)?;
    if target.is_dir() {
        return Err(format!("'{relative}' is a folder — give a file path"));
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("could not create the folder for '{relative}': {e}"))?;
    }
    fs::write(&target, content.as_bytes())
        .map_err(|e| format!("could not write '{relative}': {e}"))?;
    Ok(FileWrite {
        path: relative.to_string(),
        bytes: content.len(),
    })
}

// ---------------------------------------------------------------- fs_edit

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEdit {
    pub path: String,
    /// Number of replacements performed (1 unless `replace_all`).
    pub replaced: usize,
    /// Size of the file after the edit.
    pub bytes: usize,
}

/// Serializes temp-file names so two concurrent edits cannot collide.
static EDIT_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Replace one exact snippet in a text file under `root`, refusing ambiguous
/// or oversized edits. A missing `old_string` is almost always a stale read
/// by the model, so the message tells it to read the file again.
pub fn edit_file(
    root: &Path,
    relative: &str,
    old_string: &str,
    new_string: &str,
    replace_all: bool,
    max_read: u64,
    max_write: usize,
) -> Result<FileEdit, String> {
    if old_string.is_empty() {
        return Err("old_string must not be empty — give the exact text to replace".to_string());
    }
    let target = resolve_under(root, relative)?;
    if target.is_dir() {
        return Err(format!("'{relative}' is a folder — give a file path"));
    }
    let read = read_file(root, relative, max_read)?;
    if read.truncated {
        return Err(format!(
            "'{relative}' is larger than the {max_read}-byte edit cap — edit a smaller file"
        ));
    }
    let count = read.content.matches(old_string).count();
    if count == 0 {
        return Err(format!(
            "old_string was not found in '{relative}' — read the file and copy the exact text"
        ));
    }
    if count > 1 && !replace_all {
        return Err(format!(
            "old_string appears {count} times in '{relative}' — add surrounding context or set replace_all"
        ));
    }
    let replaced = if replace_all { count } else { 1 };
    let updated = if replace_all {
        read.content.replace(old_string, new_string)
    } else {
        read.content.replacen(old_string, new_string, 1)
    };
    if updated.len() > max_write {
        return Err(format!(
            "refusing to write {} bytes — the limit is {max_write}",
            updated.len()
        ));
    }
    write_atomic(&target, updated.as_bytes())?;
    Ok(FileEdit {
        path: relative.to_string(),
        replaced,
        bytes: updated.len(),
    })
}

/// Write through a sibling temp file and rename into place, so an interrupted
/// edit never leaves a half-written source file behind.
fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("'{}' has no parent folder", target.display()))?;
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string());
    let unique = EDIT_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp = parent.join(format!(
        ".{name}.syntara-edit-{}-{unique}",
        std::process::id()
    ));
    if let Err(e) = fs::write(&temp, bytes) {
        let _ = fs::remove_file(&temp);
        return Err(format!(
            "could not write the temporary file for '{name}': {e}"
        ));
    }
    if let Err(e) = fs::rename(&temp, target) {
        let _ = fs::remove_file(&temp);
        return Err(format!("could not replace '{name}': {e}"));
    }
    Ok(())
}

// --------------------------------------------------------------- fs_grep

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepMatch {
    pub path: String,
    /// 1-based line number.
    pub line: usize,
    /// The matching line, trimmed to `GREP_MAX_LINE_CHARS`.
    pub text: String,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepResult {
    pub matches: Vec<GrepMatch>,
    /// True when more lines matched than `max_results` allowed.
    pub truncated: bool,
}

/// Walk `relative_dir` under `root`, searching text files for a literal
/// substring. Skips VCS/dependency/build folders, symlinks, binary files and
/// files over `max_file_bytes`; returns at most `max_results` lines.
#[allow(clippy::too_many_arguments)]
pub fn grep_tree(
    root: &Path,
    pattern: &str,
    relative_dir: &str,
    include: Option<&str>,
    max_results: usize,
    case_sensitive: bool,
    max_file_bytes: u64,
) -> Result<GrepResult, String> {
    if pattern.is_empty() {
        return Err("pattern must not be empty — give text to search for".to_string());
    }
    let start = resolve_under(root, relative_dir)?;
    let needle = if case_sensitive {
        pattern.to_string()
    } else {
        pattern.to_lowercase()
    };
    let mut matches: Vec<GrepMatch> = Vec::new();
    let mut truncated = false;
    let completed = walk_tree(&start, &mut |abs, rel, is_dir| {
        if is_dir {
            return true;
        }
        if let Some(include) = include {
            let include = include.trim();
            if !include.is_empty() {
                let name = rel.rsplit('/').next().unwrap_or(rel);
                if !glob_match(include, rel) && !glob_match(include, name) {
                    return true;
                }
            }
        }
        let meta = match fs::metadata(abs) {
            Ok(meta) => meta,
            Err(_) => return true,
        };
        if !meta.is_file() || meta.len() > max_file_bytes {
            return true;
        }
        let bytes = match fs::read(abs) {
            Ok(bytes) => bytes,
            Err(_) => return true,
        };
        // A NUL byte is the cheapest reliable binary marker; non-UTF-8 text
        // is skipped for the same reason fs_read refuses it.
        if bytes.contains(&0) {
            return true;
        }
        let content = match String::from_utf8(bytes) {
            Ok(content) => content,
            Err(_) => return true,
        };
        for (index, line) in content.lines().enumerate() {
            let haystack = if case_sensitive {
                line.to_string()
            } else {
                line.to_lowercase()
            };
            if !haystack.contains(&needle) {
                continue;
            }
            if matches.len() >= max_results {
                truncated = true;
                return false;
            }
            matches.push(GrepMatch {
                path: rel.to_string(),
                line: index + 1,
                text: truncate_line(line),
            });
        }
        true
    });
    if !completed {
        // Either the result cap or the scan cap stopped the walk; either way
        // there may be more matches than were returned.
        truncated = true;
    }
    Ok(GrepResult { matches, truncated })
}

fn truncate_line(line: &str) -> String {
    if line.chars().count() <= GREP_MAX_LINE_CHARS {
        return line.to_string();
    }
    let mut shown: String = line.chars().take(GREP_MAX_LINE_CHARS).collect();
    shown.push('…');
    shown
}

// --------------------------------------------------------------- fs_glob

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobResult {
    /// Project-relative paths using `/` separators; folders end with `/`.
    pub paths: Vec<String>,
    /// True when more paths matched than `max_results` allowed.
    pub truncated: bool,
}

/// Match every path under `root` against a glob. `*` and `?` stay within one
/// folder segment, `**` spans folders. Symlinks and VCS/dependency/build
/// folders are skipped for the same reasons `fs_grep` skips them.
pub fn glob_tree(root: &Path, pattern: &str, max_results: usize) -> Result<GlobResult, String> {
    if pattern.trim().is_empty() {
        return Err("pattern must not be empty — give a glob such as **/*.ts".to_string());
    }
    let start = resolve_under(root, "")?;
    let mut paths: Vec<String> = Vec::new();
    let mut truncated = false;
    let completed = walk_tree(&start, &mut |_abs, rel, is_dir| {
        if !glob_match(pattern, rel) {
            return true;
        }
        if paths.len() >= max_results {
            truncated = true;
            return false;
        }
        paths.push(if is_dir {
            format!("{rel}/")
        } else {
            rel.to_string()
        });
        true
    });
    if !completed {
        truncated = true;
    }
    paths.sort();
    Ok(GlobResult { paths, truncated })
}

/// Match one glob segment (`*` and `?`) against one path segment.
pub fn match_segment(pattern: &str, text: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let text: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star: Option<usize> = None;
    let mut mark = 0usize;
    while ti < text.len() {
        if pi < pattern.len() && (pattern[pi] == '?' || pattern[pi] == text[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < pattern.len() && pattern[pi] == '*' {
            star = Some(pi);
            mark = ti;
            pi += 1;
        } else if let Some(star_index) = star {
            // Backtrack one character and let the star absorb it.
            pi = star_index + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }
    while pi < pattern.len() && pattern[pi] == '*' {
        pi += 1;
    }
    pi == pattern.len()
}

/// Match a `/`-separated relative path against a glob pattern. `**` matches
/// zero or more whole folders, so `**/*.ts` matches both `app.ts` and
/// `src/deep/app.ts`. Backslashes are normalised to `/`.
pub fn glob_match(pattern: &str, path: &str) -> bool {
    let pattern = pattern.replace('\\', "/");
    let path = path.replace('\\', "/");
    let pattern: Vec<&str> = pattern.split('/').filter(|part| !part.is_empty()).collect();
    let path: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
    match_segments(&pattern, &path)
}

fn match_segments(pattern: &[&str], segments: &[&str]) -> bool {
    let Some((head, rest)) = pattern.split_first() else {
        return segments.is_empty();
    };
    if *head == "**" {
        return (0..=segments.len()).any(|skip| match_segments(rest, &segments[skip..]));
    }
    let Some((first, tail)) = segments.split_first() else {
        return false;
    };
    match_segment(*head, *first) && match_segments(rest, tail)
}

/// Walk `start` depth-first, calling `visit(absolute, relative, is_dir)`.
/// Returning `false` stops the walk. Unreadable entries are skipped, and the
/// walk itself is bounded by `WALK_MAX_ENTRIES` and `WALK_MAX_DEPTH`. Returns
/// `true` when the whole tree was visited, `false` when a bound stopped it.
fn walk_tree<F>(start: &Path, visit: &mut F) -> bool
where
    F: FnMut(&Path, &str, bool) -> bool,
{
    let mut scanned = 0usize;
    let mut stack: Vec<(PathBuf, String, usize)> = vec![(start.to_path_buf(), String::new(), 0)];
    while let Some((dir, rel_dir, depth)) = stack.pop() {
        let read = match fs::read_dir(&dir) {
            Ok(read) => read,
            Err(_) => continue,
        };
        for entry in read {
            scanned += 1;
            if scanned > WALK_MAX_ENTRIES {
                return false;
            }
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => continue,
            };
            let file_type = match entry.file_type() {
                Ok(file_type) => file_type,
                Err(_) => continue,
            };
            // Never follow symlinks: they can escape the root or loop forever.
            if file_type.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let is_dir = file_type.is_dir();
            if is_dir && SKIP_DIRS.iter().any(|skip| name.eq_ignore_ascii_case(skip)) {
                continue;
            }
            let rel = if rel_dir.is_empty() {
                name
            } else {
                format!("{rel_dir}/{name}")
            };
            let abs = entry.path();
            if is_dir && depth + 1 <= WALK_MAX_DEPTH {
                stack.push((abs.clone(), rel.clone(), depth + 1));
            }
            if !visit(&abs, &rel, is_dir) {
                return false;
            }
        }
    }
    true
}

// ---------------------------------------------------------------- proc_run

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcRun {
    /// null when the child died from a signal (or never started cleanly).
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    /// True when the timeout fired and the child was killed.
    pub timed_out: bool,
    /// True when output beyond `cap` was drained but not kept.
    pub truncated: bool,
    pub duration_ms: u64,
}

/// Drain a pipe into at most `cap` bytes: keep reading so the child never
/// blocks on a full pipe, but stop storing once the cap is reached.
/// (Public for tests/agent_tools_contract.rs.)
pub fn drain_capped<R: Read>(mut reader: R, cap: usize) -> (Vec<u8>, bool) {
    let mut kept = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if kept.len() < cap {
                    let take = (cap - kept.len()).min(n);
                    kept.extend_from_slice(&chunk[..take]);
                    if take < n {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
            Err(_) => break,
        }
    }
    (kept, truncated)
}

fn has_path_separator(program: &str) -> bool {
    program.contains('/') || program.contains('\\') || program.ends_with(':')
}

/// Run one argv array to completion with a hard timeout — never through a
/// shell. `cwd` must already be inside the project root (callers use
/// `resolve_under`). Path-like program names are resolved under `root`;
/// bare names go through the OS search path (`git`, `python`, ...).
pub fn run_process(
    argv: &[String],
    cwd: &Path,
    root: &Path,
    timeout: Duration,
    cap: usize,
) -> Result<ProcRun, String> {
    let program = argv
        .first()
        .map(String::as_str)
        .filter(|p| !p.trim().is_empty())
        .ok_or_else(|| "argv must start with a program".to_string())?;
    let program_path = if has_path_separator(program) {
        let resolved = resolve_under(root, program)?;
        if !resolved.is_file() {
            return Err(format!(
                "no executable at '{program}' inside the project folder"
            ));
        }
        resolved
    } else {
        PathBuf::from(program)
    };

    let mut command = Command::new(program_path);
    command
        .args(&argv[1..])
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(crate::host::CREATE_NO_WINDOW);
    }

    let started = Instant::now();
    let mut child = command.spawn().map_err(|e| {
        format!("could not start '{program}': {e} (checked the PATH and the project folder)")
    })?;
    let out_pipe = child.stdout.take();
    let err_pipe = child.stderr.take();
    let out_thread = std::thread::spawn(move || {
        out_pipe
            .map(|pipe| drain_capped(pipe, cap))
            .unwrap_or_default()
    });
    let err_thread = std::thread::spawn(move || {
        err_pipe
            .map(|pipe| drain_capped(pipe, cap))
            .unwrap_or_default()
    });

    let deadline = started + timeout;
    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code(),
            Ok(None) if Instant::now() >= deadline => {
                timed_out = true;
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            Err(e) => return Err(format!("waiting for '{program}' failed: {e}")),
        }
    };
    let (stdout, out_truncated) = out_thread.join().unwrap_or_default();
    let (stderr, err_truncated) = err_thread.join().unwrap_or_default();
    Ok(ProcRun {
        exit_code,
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
        timed_out,
        truncated: out_truncated || err_truncated,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

// -------------------------------------------------------------------- todo

/// In-memory todo list for the agent UI (pure part, unit-tested).
pub fn sanitize_todo(items: Vec<String>) -> Vec<String> {
    items
        .into_iter()
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty())
        .map(|item| {
            if item.chars().count() > TODO_MAX_CHARS {
                item.chars().take(TODO_MAX_CHARS).collect()
            } else {
                item
            }
        })
        .take(TODO_MAX_ITEMS)
        .collect()
}

/// Managed Tauri state: one todo list per running app session.
#[derive(Default)]
pub struct AgentTodo(pub Mutex<Vec<String>>);

// ------------------------------------------------- argument sanitizing

/// Clamp the caller's timeout into the allowed window.
pub fn clamp_timeout(timeout_s: Option<u64>) -> Duration {
    let seconds = timeout_s
        .unwrap_or(PROC_TIMEOUT_DEFAULT_S)
        .clamp(1, PROC_TIMEOUT_MAX_S);
    Duration::from_secs(seconds)
}

/// Clamp a caller-supplied result cap into the allowed window.
pub fn clamp_max_results(value: Option<usize>, default: usize, max: usize) -> usize {
    value.unwrap_or(default).clamp(1, max)
}

// ---------------------------------------------------------------- commands

#[tauri::command]
pub async fn fs_read(root: String, path: String) -> Result<FileRead, String> {
    let root = PathBuf::from(root);
    tauri::async_runtime::spawn_blocking(move || read_file(&root, &path, READ_MAX_BYTES))
        .await
        .map_err(|e| format!("fs_read failed: {e}"))?
}

#[tauri::command]
pub async fn fs_list(root: String, path: Option<String>) -> Result<DirList, String> {
    let root = PathBuf::from(root);
    let path = path.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || list_dir(&root, &path, LIST_MAX_ENTRIES))
        .await
        .map_err(|e| format!("fs_list failed: {e}"))?
}

#[tauri::command]
pub async fn fs_write(root: String, path: String, content: String) -> Result<FileWrite, String> {
    let root = PathBuf::from(root);
    tauri::async_runtime::spawn_blocking(move || {
        write_file(&root, &path, &content, WRITE_MAX_BYTES)
    })
    .await
    .map_err(|e| format!("fs_write failed: {e}"))?
}

#[tauri::command]
pub async fn fs_edit(
    root: String,
    path: String,
    old_string: String,
    new_string: String,
    replace_all: Option<bool>,
) -> Result<FileEdit, String> {
    let root = PathBuf::from(root);
    let replace_all = replace_all.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        edit_file(
            &root,
            &path,
            &old_string,
            &new_string,
            replace_all,
            READ_MAX_BYTES,
            WRITE_MAX_BYTES,
        )
    })
    .await
    .map_err(|e| format!("fs_edit failed: {e}"))?
}

#[tauri::command]
pub async fn fs_grep(
    root: String,
    pattern: String,
    path: Option<String>,
    include: Option<String>,
    max_results: Option<usize>,
    case_sensitive: Option<bool>,
) -> Result<GrepResult, String> {
    let root = PathBuf::from(root);
    let dir = path.unwrap_or_default();
    let include = include.filter(|value| !value.trim().is_empty());
    let max_results = clamp_max_results(max_results, GREP_MAX_RESULTS, GREP_RESULTS_LIMIT);
    let case_sensitive = case_sensitive.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        grep_tree(
            &root,
            &pattern,
            &dir,
            include.as_deref(),
            max_results,
            case_sensitive,
            GREP_MAX_FILE_BYTES,
        )
    })
    .await
    .map_err(|e| format!("fs_grep failed: {e}"))?
}

#[tauri::command]
pub async fn fs_glob(
    root: String,
    pattern: String,
    max_results: Option<usize>,
) -> Result<GlobResult, String> {
    let root = PathBuf::from(root);
    let max_results = clamp_max_results(max_results, GLOB_MAX_RESULTS, GLOB_RESULTS_LIMIT);
    tauri::async_runtime::spawn_blocking(move || glob_tree(&root, &pattern, max_results))
        .await
        .map_err(|e| format!("fs_glob failed: {e}"))?
}

#[tauri::command]
pub async fn proc_run(
    root: String,
    argv: Vec<String>,
    timeout_s: Option<u64>,
    cwd: Option<String>,
) -> Result<ProcRun, String> {
    let root = PathBuf::from(root);
    let timeout = clamp_timeout(timeout_s);
    tauri::async_runtime::spawn_blocking(move || {
        // The working directory is itself a scoped path: a model cannot
        // point cwd outside the project even if root is valid.
        let cwd_rel = cwd.unwrap_or_default();
        let cwd = resolve_under(&root, &cwd_rel)?;
        if !cwd.is_dir() {
            return Err(format!("working folder '{cwd_rel}' does not exist"));
        }
        run_process(&argv, &cwd, &root, timeout, PROC_OUTPUT_CAP)
    })
    .await
    .map_err(|e| format!("proc_run failed: {e}"))?
}

#[tauri::command]
pub async fn todo_get(app: AppHandle) -> Result<Vec<String>, String> {
    let state = app.state::<AgentTodo>();
    let items = state
        .0
        .lock()
        .map_err(|_| "the todo list is locked by another call".to_string())?;
    Ok(items.clone())
}

#[tauri::command]
pub async fn todo_set(app: AppHandle, items: Vec<String>) -> Result<Vec<String>, String> {
    let state = app.state::<AgentTodo>();
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "the todo list is locked by another call".to_string())?;
    *guard = sanitize_todo(items);
    Ok(guard.clone())
}

// The crate disables the lib test harness (see Cargo.toml `[lib] test`: it
// cannot embed the comctl32 v6 manifest), so `cargo test --lib` cannot run
// these; `cargo check --all-targets` still type-checks them. The runnable
// contract-style tests live in tests/agent_tools_contract.rs.
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segment_wildcards_stay_inside_one_folder() {
        assert!(match_segment("*.rs", "main.rs"));
        assert!(match_segment("main.?s", "main.rs"));
        assert!(match_segment("*", "anything"));
        assert!(match_segment("a*b*c", "axxbxxc"));
        assert!(!match_segment("*.rs", "main.ts"));
        assert!(!match_segment("a?c", "abbc"));
        assert!(!match_segment("main.rs", "main.rs "));
    }

    #[test]
    fn double_star_spans_folders() {
        assert!(glob_match("**/*.ts", "app.ts"));
        assert!(glob_match("**/*.ts", "src/app.ts"));
        assert!(glob_match("**/*.ts", "src/deep/app.ts"));
        assert!(glob_match("src/**/*.rs", "src/main.rs"));
        assert!(glob_match("src/**/*.rs", "src/deep/mod.rs"));
        assert!(glob_match("**/test?.py", "a/b/test1.py"));
        assert!(!glob_match("src/*.rs", "src/deep/mod.rs"));
        assert!(glob_match("src/*.rs", "src/main.rs"));
        assert!(!glob_match("**/*.ts", "src/app.tsx"));
    }

    #[test]
    fn glob_normalises_windows_separators() {
        assert!(glob_match(r"src\**\*.rs", "src/deep/mod.rs"));
        assert!(glob_match("src/**/*.rs", r"src\deep\mod.rs"));
    }

    #[test]
    fn long_lines_are_cut_for_the_model() {
        let short = "x".repeat(GREP_MAX_LINE_CHARS);
        assert_eq!(truncate_line(&short).chars().count(), GREP_MAX_LINE_CHARS);
        let long = "x".repeat(GREP_MAX_LINE_CHARS + 20);
        let shown = truncate_line(&long);
        assert_eq!(shown.chars().count(), GREP_MAX_LINE_CHARS + 1);
        assert!(shown.ends_with('…'));
    }

    #[test]
    fn result_caps_are_clamped_into_the_window() {
        assert_eq!(clamp_max_results(None, 200, 1000), 200);
        assert_eq!(clamp_max_results(Some(0), 200, 1000), 1);
        assert_eq!(clamp_max_results(Some(5000), 200, 1000), 1000);
    }
}
