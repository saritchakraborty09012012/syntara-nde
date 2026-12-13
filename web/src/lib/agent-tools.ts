/* Bridge to the desktop shell's agent tool commands (track 4b).

   Inside the Tauri shell these invoke Rust commands in
   `desktop/src-tauri/src/agent_tools.rs`; every filesystem path is scoped
   there to the project root the caller passes. In a plain `syntara web`
   session `agentToolsAvailable()` is false and the agent loop reports an
   honest `tools_not_bound` interruption instead of pretending to act. */

import { invoke } from "@tauri-apps/api/core"

export interface FileReadResult {
  path: string
  content: string
  size: number
  truncated: boolean
}

export interface DirEntryInfo {
  name: string
  kind: "dir" | "file" | "symlink" | "other"
  size: number | null
}

export interface DirListResult {
  path: string
  entries: DirEntryInfo[]
  truncated: boolean
}

export interface FileWriteResult {
  path: string
  bytes: number
}

export interface FileEditResult {
  path: string
  replaced: number
  bytes: number
}

export interface GrepMatch {
  path: string
  line: number
  text: string
}

export interface GrepResult {
  matches: GrepMatch[]
  truncated: boolean
}

export interface GlobResult {
  paths: string[]
  truncated: boolean
}

export interface ProcRunResult {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  truncated: boolean
  durationMs: number
}

/** True inside the desktop shell (same probe the download bridge uses). */
export function agentToolsAvailable(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
}

export const agentFsRead = (root: string, path: string): Promise<FileReadResult> =>
  invoke<FileReadResult>("fs_read", { root, path })

export const agentFsList = (root: string, path?: string): Promise<DirListResult> =>
  invoke<DirListResult>("fs_list", { root, path: path ?? null })

export const agentFsWrite = (root: string, path: string, content: string): Promise<FileWriteResult> =>
  invoke<FileWriteResult>("fs_write", { root, path, content })

/** Exact-snippet edit; Rust refuses an empty or ambiguous `oldString`. */
export const agentFsEdit = (
  root: string,
  path: string,
  oldString: string,
  newString: string,
  replaceAll = false,
): Promise<FileEditResult> =>
  invoke<FileEditResult>("fs_edit", { root, path, oldString, newString, replaceAll })

export interface GrepOptions {
  path?: string
  include?: string
  maxResults?: number
  caseSensitive?: boolean
}

/** Literal substring search (the shell has no regex dependency). */
export const agentFsGrep = (root: string, pattern: string, options: GrepOptions = {}): Promise<GrepResult> =>
  invoke<GrepResult>("fs_grep", {
    root,
    pattern,
    path: options.path ?? null,
    include: options.include ?? null,
    maxResults: options.maxResults ?? null,
    caseSensitive: options.caseSensitive ?? null,
  })

export const agentFsGlob = (root: string, pattern: string, maxResults?: number): Promise<GlobResult> =>
  invoke<GlobResult>("fs_glob", { root, pattern, maxResults: maxResults ?? null })

/** argv array only — the Rust side never involves a shell. */
export const agentProcRun = (root: string, argv: string[], timeoutS?: number): Promise<ProcRunResult> =>
  invoke<ProcRunResult>("proc_run", { root, argv, timeoutS: timeoutS ?? null, cwd: null })

export const agentTodoGet = (): Promise<string[]> => invoke<string[]>("todo_get")

export const agentTodoSet = (items: string[]): Promise<string[]> =>
  invoke<string[]>("todo_set", { items })
