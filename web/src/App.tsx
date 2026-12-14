import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react"
import type { LucideIcon } from "lucide-react"
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BrainCircuit,
  Boxes,
  Check,
  ChevronDown,
  CircleHelp,
  Clock,
  Code2,
  Copy,
  Cpu,
  Database,
  Download,
  Eye,
  FileDown,
  FileUp,
  FolderOpen,
  Gauge,
  GitBranch,
  HardDrive,
  Link2,
  ListChecks,
  LoaderCircle,
  MemoryStick,
  MessageSquare,
  Mic,
  Moon,
  Package,
  PanelLeft,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Server,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react"
import { getHealth, listModels, streamChat, type ChatMessage, type HealthResponse, type StreamChatResult } from "@/lib/api"
import { createStreamedDownload, supportsSavePicker, type DownloadControl } from "@/lib/download"
import {
  addQdmDownload,
  cancelQdmDownload,
  friendlyQdmError,
  getQdmConfig,
  listenQdmEvents,
  listQdmDownloads,
  listStorageFiles,
  missingQdmFiles,
  pauseQdmDownload,
  pickQdmFolder,
  qdmAvailable,
  qdmStatusToTaskState,
  removeQdmDownload,
  resumeQdmDownload,
  setQdmConfig,
} from "@/lib/native-download"
import { installedEntries, installingGroups, type InstalledEntry, type InstallingGroup, type StorageFileEntry } from "@/lib/installed"
import { bestStarterModel, detectHardware, recommendationLabel, scoreModel } from "@/lib/model-hub"
import { formatBytes, formatEta } from "@/lib/format"
import { downloadPdf } from "@/lib/pdf"
import { activeRequests, supportsCacheSlots } from "@/lib/runtime"
import { checkForUpdate } from "@/lib/update-check"
import { Markdown } from "@/components/Markdown"
import { ModelFamilyPage } from "@/components/ModelFamilyPage"
import { HfModelSearch } from "@/components/HfModelSearch"
import { DownloadProgress, activeTasksFor } from "@/components/DownloadProgress"
import { catalogFileTarget, downloadableCheckpoints } from "@/lib/catalog-install"
import { hfResolveUrl, isSafeFileName, isSafeRepoId } from "@/lib/hf-search"
import { modelCatalog } from "@/lib/model-catalog"
import {
  clearState,
  createId,
  defaultState,
  loadState,
  makeBackup,
  markMissingFiles,
  restoreBackup,
  saveState,
  type AppSettings,
  type Conversation,
  type DownloadTask,
  type MemoryItem,
  type ModelMeta,
  type ProjectItem,
  type StoredMessage,
  type SyntaraState,
} from "@/lib/syntara-state"
import { ALL_VIEW_IDS, MODE_VIEWS, MODEL_TABS, parseHash, VIEW_LABELS, type ModelTab, type View } from "@/lib/routes"
import { listen } from "@tauri-apps/api/event"
import { hostBaseFromStatus, hostLogs, hostStart, hostStatus, dialogSelectModelFile, libraryImport, libraryInspect, storageListVolumes, waitHostReady, type HostLogTail, type ImportResult } from "@/lib/host-bridge"
import { CONSENT_VERSION, setupRequired, writeSetupRecord } from "@/lib/setup"
import { volumeRows, type VolumeRow } from "@/lib/storage-plan"
import { badgeLabel, groupComplete, metaFromInspect, pickInspectTarget } from "@/lib/inspect"
import { mergePickerOptions, type PickerRow } from "@/lib/picker"
import { APP_MODELS_URL, MODEL_DOWNLOAD_VALUE, openSitePage } from "@/lib/site"
import { extractArtifacts, FILE_BLOCK_HINT, stripArtifactBlocks } from "@/lib/artifacts"
import { shouldSuggestOtherMode } from "@/lib/mode-fit"
import { canContinue, CONTINUE_NUDGE, createDeltaBuffer, retryAfterOf, retryDecision, statusOf } from "@/lib/send"
import { FirstRunSetup } from "@/components/FirstRunSetup"
import { ContextMeter } from "@/components/ContextMeter"
import { StartupSplash, shouldShowSplash } from "@/components/StartupSplash"
import {
  AUTO_COMPACT_PERCENT,
  compactChatHistory,
  contextUsage,
  parseContextLimit,
  type ContextUsage,
} from "@/lib/context"
import { readGitBranch } from "@/lib/git-branch"
import { dictationLanguage, speechRecognitionSupported, startDictation, type DictationHandle } from "@/lib/voice"
import { runAgentLoop, type AgentEvent } from "@/lib/agent/loop"
import { compactSessionHistory, sessionHistoryTurns, sessionMessages } from "@/lib/agent/history"
import { agentToolsForMode, AGENT_TOOL_SPECS, SUBAGENT_TOOL_NAMES } from "@/lib/agent/tools"
import { createAgentExecutor } from "@/lib/agent/execute"
import { agentToolsAvailable } from "@/lib/agent-tools"
import type { GrantStore, PermissionDecision } from "@/lib/agent/permissions"
import {
  AGENT_MODES,
  AGENT_EFFORTS,
  createSession,
  createTurn,
  deleteSession as deleteStoredSession,
  effortPolicy,
  loadManifest,
  loadSession,
  modePolicy,
  parsePlanItems,
  saveSession,
  setActiveSession as setActiveStoredSession,
  suggestSessionTitle,
  titleFromTask,
  type AgentEffort,
  type AgentMode,
  type AgentSession,
  type AgentTurn,
} from "@/lib/agent/sessions"
import { validateLocalPreviewUrl } from "@/lib/agent/webfetch"
import { searchProjectFiles } from "@/lib/agent/file-search"
import { getConsoleLines, installConsoleRing } from "@/lib/console-ring"
import { AgentSessions } from "@/components/agent/AgentSessions"
import { AgentStage } from "@/components/agent/AgentStage"
import { AgentComposer } from "@/components/agent/AgentComposer"
import {
  AgentFolderDock,
  AgentPermissionPanel,
  AgentPlanPanel,
  AgentPreviewPanel,
  AgentProgressPanel,
  AgentQuestionPanel,
  type LastRunSummary,
} from "@/components/agent/AgentDocks"
import { AgentFolderBar } from "@/components/agent/AgentFolderBar"
import { ArtifactChips } from "@/components/ArtifactChips"
import { ModeFitNudge } from "@/components/ModeFitNudge"
import { cn } from "@/lib/utils"

const message = (role: ChatMessage["role"], content: string, images?: string[]): ChatMessage => {
  let id: string
  try { id = crypto.randomUUID() } catch { id = `m_${Date.now()}_${Math.random().toString(16).slice(2)}` }
  return images?.length ? { id, role, content, images } : { id, role, content }
}

type ThemeMode = AppSettings["theme"]

/* Sidebar menu (phase 3): Chat and Agent are no longer menu items — one
   Chat|Agent toggle above this list owns them, and VIEW_LABELS owns all
   wording so the menu, the topbar eyebrow and the document title can never
   drift apart. */
const NAV: Array<{ id: View; icon: typeof MessageSquare }> = [
  { id: "models", icon: Boxes },
  { id: "downloads", icon: Download },
  { id: "memory", icon: BrainCircuit },
  { id: "performance", icon: Gauge },
  { id: "developer", icon: Code2 },
  { id: "settings", icon: Settings2 },
]

/* Alt+1…9 jumps: the two modes first, then the menu. */
const SHORTCUT_VIEWS: View[] = [...MODE_VIEWS, ...NAV.map((item) => item.id)]

/* Hash parsing lives in lib/routes.ts (#models, #models/installing,
   #models/qwen-local, …); ALL_VIEW_IDS includes both modes even though
   they are reached through the toggle rather than the menu. */
const routeFromHash = (): { view: View; family: string | null; tab: ModelTab | null } =>
  parseHash(window.location.hash, ALL_VIEW_IDS)

const defaultAgent = {
  name: "Local Coding Agent",
  systemPrompt: "You are a careful local coding agent. Explain actions, request approval for risky operations, and keep changes inside the directory you are working in.",
  tools: ["filesystem", "terminal", "git", "tests"],
}

/* Phase 4c: the gated tools and how the project bar words them. web_fetch
   is gated because a URL can leak file contents (exfiltration channel). */
const GRANT_LABELS = [
  { tool: "fs_write", label: "Write files" },
  { tool: "proc_run", label: "Run processes" },
  { tool: "web_fetch", label: "Fetch web" },
] as const

/* First-run task suggestions in the agent stage's empty state. Kept short so
   two chips always fit side by side in the composer without scrolling. */
const AGENT_SUGGESTIONS = [
  "Audit this repo for risky spots",
  "Explain what this project does",
  "Why does a test fail? Fix it",
  "Plan refactoring the biggest module",
]

type RunMetrics = { kind: "chat" | "agent"; tokensPerSec: number; firstTokenMs: number; totalMs: number; tokens: number }

const helpItems: Array<{ q: string; a: string }> = [
  {
    q: "What is a runtime?",
    a: "A runtime is the local inference engine that loads a model and generates text. Syntara talks to it over a local OpenAI-compatible API. Start it from the desktop app or the `syntara serve` CLI; this dashboard is a client of that runtime, never a cloud.",
  },
  {
    q: "A model is not a runtime.",
    a: "Model files come in formats (GGUF, Safetensors, Hugging Face checkpoints) that different runtimes load differently. Check the model format and quantization against the runtime you have before installing a multi-gigabyte file.",
  },
  {
    q: "Where should my models live?",
    a: "On your own disk. The Downloads view streams files to a location you choose. Syntara never uploads your models or prompts anywhere by default.",
  },
  {
    q: "Why is my model slow?",
    a: "Usually CPU-only inference on a model larger than your memory budget. Re-run the GPU when available, prefer quantized builds (Q4–Q6), and watch the Performance view. A CPU fallback always works, it is just slower.",
  },
  {
    q: "How do I choose a compatible model?",
    a: "The Model Hub scores models against your detected hardware, but the score is guidance, not a guarantee. Confirm the format and quantization are loadable by your runtime before downloading.",
  },
  {
    q: "How do I remove a model?",
    a: "In Models, Detach removes the reference from your local hub. Delete removes its metadata. Files you already saved to disk are never auto-deleted by the web app.",
  },
  {
    q: "The runtime won't connect.",
    a: "Make sure a runtime is actually serving, that Settings → Local API base URL points at it (default http://127.0.0.1:8000/v1), and that no firewall blocks localhost. Runtimes bind to localhost by default for privacy.",
  },
]

/* A gated agent step must never wait forever: if the permission dock is
   hidden or the user walks away, resolve to the safe default after a
   bounded wait instead of leaving the run (and agentBusy) stuck. */
const AGENT_ASK_TIMEOUT_MS = 120_000

function withAskDeadline<T>(asked: Promise<T>, fallback: () => T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = window.setTimeout(() => resolve(fallback()), AGENT_ASK_TIMEOUT_MS)
    asked.then(
      (value) => { window.clearTimeout(timer); resolve(value) },
      () => { window.clearTimeout(timer); resolve(fallback()) },
    )
  })
}

function usePersistentState() {
  const [state, setState] = useState<SyntaraState>(() => loadState())
  const saveTimer = useRef<number | undefined>(undefined)
  useEffect(() => {
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => saveState(state), 150)
    return () => window.clearTimeout(saveTimer.current)
  }, [state])
  /* Track 2c: while tokens stream in every frame the trailing debounce
     never fires, so closing mid-generation would lose the tail of the
     answer. Flush synchronously when the page goes away, when the tab
     is hidden (mobile closes background tabs), and on unmount. */
  const stateRef = useRef(state)
  stateRef.current = state
  useEffect(() => {
    const flush = () => {
      window.clearTimeout(saveTimer.current)
      saveState(stateRef.current)
    }
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush()
    }
    window.addEventListener("pagehide", flush)
    window.addEventListener("beforeunload", flush)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      window.removeEventListener("pagehide", flush)
      window.removeEventListener("beforeunload", flush)
      document.removeEventListener("visibilitychange", onVisibility)
      flush()
    }
  }, [])
  return [state, setState] as const
}

export default function App() {
  const [state, setState] = usePersistentState()
  const [route, setRoute] = useState(() => routeFromHash())
  const view = route.view
  /* Captured as a const so narrowing flows into the ModelFamilyPage callback. */
  const familyId = route.family
  /* The Models hub is tabbed and each tab is a page of its own; a family URL
     or a plain hub URL both read as the default "all" tab. */
  const modelTab: ModelTab = route.tab ?? "all"
  const navigate = (target: View, family: string | null = null) => {
    const hash = family ? `${target}/${family}` : target
    setRoute({ view: target, family, tab: null })
    if (window.location.hash.replace(/^#\/?/, "") !== hash) window.location.hash = hash
  }
  const setView = (next: View) => navigate(next)
  const openFamily = (id: string) => navigate("models", id)
  const openModelTab = (tab: ModelTab) => {
    const segment = tab === "all" ? null : tab
    setRoute({ view: "models", family: null, tab: segment })
    const hash = segment ? `models/${segment}` : "models"
    if (window.location.hash.replace(/^#\/?/, "") !== hash) window.location.hash = hash
  }
  useEffect(() => {
    const sync = () => setRoute(routeFromHash())
    window.addEventListener("hashchange", sync)
    return () => window.removeEventListener("hashchange", sync)
  }, [])
  useEffect(() => {
    if (route.view === "models" && route.family) {
      const family = state.models.find((item) => item.id === route.family)
      document.title = family ? `${family.name} · Syntara` : "Model family · Syntara"
      return
    }
    if (route.view === "models" && route.tab && route.tab !== "all") {
      document.title = `${MODEL_TABS.find((tab) => tab.id === route.tab)?.label} models · Syntara`
      return
    }
    const label = VIEW_LABELS[route.view]
    document.title = label && route.view !== "chat" ? `${label} · Syntara` : "Syntara"
  }, [route, state.models])
  const [connected, setConnected] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [runtimeError, setRuntimeError] = useState("")
  /* One-click load (1e): which model the shell is starting and at which
     phase, so the card and Installed-tab buttons show live progress. */
  const [loadingModel, setLoadingModel] = useState<{ id: string; phase: string } | null>(null)
  const [models, setModels] = useState<string[]>([])
  const [draft, setDraft] = useState("")
  const [loading, setLoading] = useState(false)
  /* Send with no model → a callout points at the model chip instead of the
     button sitting dead; cleared on pick or after a few seconds. */
  const [chatModelNudge, setChatModelNudge] = useState(false)
  /* Mode-fit callout: a task that clearly belongs in the other mode asks
     before running — accept moves it over, stay runs it here. */
  const [modeSuggestion, setModeSuggestion] = useState<{ from: "chat" | "agent" } | null>(null)
  /* Track 2b - queue while busy: the ref is the synchronous source of
     truth for the flush paths, the state mirrors it for the chips. */
  type QueuedSend = { id: string; text: string; images: string[]; docs: Array<{ name: string; content: string; size?: number }>; conversationId: string | null }
  const [queued, setQueued] = useState<QueuedSend[]>([])
  const queuedRef = useRef<QueuedSend[]>([])
  /* What the send path is doing while it waits (retry notices, queued
     during a model load); cleared the moment a send starts or ends. */
  const [retryNote, setRetryNote] = useState("")
  const [thinking, setThinking] = useState(false)
  /* Redesign: the chat Setup panel (temperature / max-tokens / system
     prompt) was removed — kaam nahi. These defaults stay wired to sendAs
     and the composer hint. */
  /* 8192, not 4096: the agent writes files and emits tool-call JSON through
     this budget, and a 4096 cap truncates large arguments mid-string, which
     the parser then rejects as malformed until the repair limit is hit. */
  const [maxTokens] = useState(8192)
  const [temperature] = useState(0.7)
  const [query, setQuery] = useState("")
  const [modelSearch, setModelSearch] = useState("")
  const [selectedMemory, setSelectedMemory] = useState<MemoryItem | null>(null)
  const [memoryDraft, setMemoryDraft] = useState("")
  const [memorySearch, setMemorySearch] = useState("")
  const [agentPrompt, setAgentPrompt] = useState("")
  const [agentBusy, setAgentBusy] = useState(false)
  /* Agent sessions (phase 3): transcripts live in memory with per-session
     localStorage keys; a pending permission request blocks the run until
     the user answers. */
  const [agentSessions, setAgentSessions] = useState<AgentSession[]>(() => {
    const manifest = loadManifest()
    return manifest.entries
      .map((entry) => loadSession(entry.id))
      .filter((session): session is AgentSession => session !== null)
  })
  const [activeSessionId, setActiveSessionId] = useState<string | null>(() => {
    const manifest = loadManifest()
    if (manifest.activeId && manifest.entries.some((entry) => entry.id === manifest.activeId)) return manifest.activeId
    return manifest.entries[0]?.id ?? null
  })
  const [agentTodo, setAgentTodo] = useState<string[]>([])
  /* Local dev-server URL discovered in a proc_run result; the preview dock
     loads it in a sandboxed iframe. Cleared when the user closes the dock
     or switches sessions. */
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  /* Redesign Phase E: split panes. progressOpen/previewOpen toggle each
     pane; paneWidths feeds the CSS vars the grid + resizers use. Opening a
     pane closes the nav sidebar and sessions rail (remembered in
     sidebarRecall so closing all panes restores them); re-opening either
     sidebar while a pane is open renders it as an overlay with a backdrop. */
  const [progressOpen, setProgressOpen] = useState(true)
  const [previewOpen, setPreviewOpen] = useState(true)
  const [paneWidths, setPaneWidths] = useState({ progress: 300, preview: 330 })
  const [navOverlayOpen, setNavOverlayOpen] = useState(false)
  const [railOverlayOpen, setRailOverlayOpen] = useState(false)
  const sidebarRecall = useRef<{ navCollapsed: boolean; agentRailCollapsed: boolean } | null>(null)
  const [permissionAsk, setPermissionAsk] = useState<{ tool: string; args: Record<string, unknown> } | null>(null)
  const permissionResolver = useRef<((decision: PermissionDecision) => void) | null>(null)
  /* Phase 3 docks: plan review, pending question, preview reload nonce and
     the approval nudge popup. The question answer resolver mirrors the
     permission resolver (one pending prompt per run). */
  const [agentPlan, setAgentPlan] = useState<{ text: string } | null>(null)
  const [agentQuestion, setAgentQuestion] = useState<{ text: string; options: string[] } | null>(null)
  const questionResolver = useRef<((answer: string) => void) | null>(null)
  const [previewNonce, setPreviewNonce] = useState(0)
  const [approvalNudgeOpen, setApprovalNudgeOpen] = useState(false)
  const permissionAskCount = useRef(0)
  const previewUrlRef = useRef<string | null>(null)
  useEffect(() => {
    previewUrlRef.current = previewUrl
  }, [previewUrl])
  /* Capture this window's console for the console_read tool — installed
     once, wraps rather than replaces the original console methods. */
  useEffect(() => {
    installConsoleRing()
  }, [])
  /* Topbar chips: branch of the active project's git repo (desktop only,
     null elsewhere) and when chat auto-summary last folded the transcript. */
  const [gitBranch, setGitBranch] = useState<string | null>(null)
  const [lastCompactedAt, setLastCompactedAt] = useState<number | null>(null)
  /* Desktop-only startup splash, once per launch; the in-app reduced-motion
     setting suppresses it too (rendered as a condition below). */
  const [splashDone, setSplashDone] = useState(() => !shouldShowSplash())
  /* Voice typing (Web Speech API): `listening` drives the mic's pulse and
     the draft is rebuilt live from final + interim transcript chunks. */
  const [listening, setListening] = useState(false)
  const dictationRef = useRef<DictationHandle | null>(null)
  const dictationBaseRef = useRef("")
  /* Phase 5: in-app tail of the local host log (desktop shell only). */
  const [hostLog, setHostLog] = useState<HostLogTail | null>(null)
  const [hostLogBusy, setHostLogBusy] = useState(false)
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null)
  const [pendingImages, setPendingImages] = useState<string[]>([])
  const [pendingDocs, setPendingDocs] = useState<Array<{ name: string; content: string; size?: number }>>([])
  const [copied, setCopied] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const modelImportRef = useRef<HTMLInputElement>(null)
  const memoryImportRef = useRef<HTMLInputElement>(null)
  const backupRef = useRef<HTMLInputElement>(null)
  const messageRef = useRef<HTMLTextAreaElement>(null)
  const queryRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const downloadControls = useRef(new Map<string, DownloadControl>())
  /* Ids owned by the desktop engine's download queue (native rows never get a
     browser DownloadControl, so this set is what tells the controls apart). */
  const nativeDownloadIds = useRef(new Set<string>())
  /* A row can exist before its transfer materialises (the save picker is
     still open, the engine record is still being created). `pendingStarts`
     marks that window and `earlyIntent` records what Cancel/Delete asked for
     so the transfer honours it the moment it appears. */
  const pendingStarts = useRef(new Set<string>())
  const earlyIntent = useRef(new Map<string, "cancel" | "delete">())
  const storageDirRef = useRef("")
  const [storageDir, setStorageDir] = useState("")
  /* Contents of the model storage folder (desktop shell only) — the source
     of truth behind the Installed tab. `null` means the first listing has
     not come back yet, so the tab can show a loading state instead of
     pretending a fresh install has nothing installed. Browsers start at []
     because they can never list a folder. */
  const [storageFiles, setStorageFiles] = useState<StorageFileEntry[] | null>(() => (qdmAvailable() ? null : []))
  const refreshInstalledFiles = async () => {
    if (!qdmAvailable()) {
      setStorageFiles([])
      return
    }
    try {
      setStorageFiles(await listStorageFiles())
    } catch {
      /* Engine unreachable: keep whatever listing we already had. */
      setStorageFiles((current) => current ?? [])
    }
  }
  /* First run: the terms, then the model folder (setup.ts owns the rules,
      FirstRunSetup renders them). The record is versioned localStorage, so a
      terms change asks again instead of being accepted forever. */
  const [firstRunNeeded, setFirstRunNeeded] = useState(() =>
    typeof window === "undefined" ? false : setupRequired(window.localStorage),
  )
  const [firstRunRows, setFirstRunRows] = useState<VolumeRow[] | null>(null)
  const [firstRunError, setFirstRunError] = useState("")
  /* Connect an existing model: pick the file, choose copy or move, import. */
  const [connectPick, setConnectPick] = useState<string | null>(null)
  const [connectMode, setConnectMode] = useState<"copy" | "move">("copy")
  const [connectBusy, setConnectBusy] = useState(false)
  const [connectError, setConnectError] = useState("")
  const [connectResult, setConnectResult] = useState<ImportResult | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  /* Re-download warning: a model Syntara finished downloading before
     gets one confirmation instead of silently pulling gigabytes again. */
  const [redownload, setRedownload] = useState<{ modelId: string; name: string } | null>(null)
  const redownloadResolver = useRef<((approved: boolean) => void) | null>(null)
  const redownloadPending = useRef<Promise<boolean> | null>(null)
  /* Once the user explicitly approves a repeat, later files of the same
     install (multi-shard checkpoints queue N rows) must not re-ask. */
  const redownloadApproved = useRef(new Set<string>())
  const [dragging, setDragging] = useState(false)
  const [metrics, setMetrics] = useState<RunMetrics | null>(null)
  /* Update offer (desktop only, see lib/update-check.ts): checked once a few
     seconds after start so startup work settles first. A newer release opens
     the dialog; Later (or closing it) keeps the down-arrow badge in the
     sidebar so the offer stays reachable without nagging. */
  const [updateRelease, setUpdateRelease] = useState<{ current: string; latest: string; url: string } | null>(null)
  const [updatePopupOpen, setUpdatePopupOpen] = useState(false)
  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      void checkForUpdate().then((result) => {
        if (cancelled || result.status !== "update-available") return
        setUpdateRelease({ current: result.current, latest: result.latest, url: result.url })
        setUpdatePopupOpen(true)
      })
    }, 2500)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [])
  /* Rendered twice: beside the settings gear while the rail is expanded, and
     above the runtime status dot while it is collapsed (the mini-actions row
     is hidden on the rail). Hidden while the dialog itself is open. */
  const updateBadge = updateRelease && !updatePopupOpen ? (
    <button className="update-badge" onClick={() => setUpdatePopupOpen(true)} title={`Syntara ${updateRelease.latest} is available — open update details`} aria-label={`Syntara ${updateRelease.latest} is available. Open update details.`}>
      <ArrowDown size={15} />
    </button>
  ) : null

  const conversation = state.conversations.find((item) => item.id === selectedConversationId) || state.conversations[0]
  const activeConversation = conversation || null
  const selectedModel = state.settings.model || models[0] || ""
  /* Phase 4c: the project the agent works inside (folder + `always`
     grants). Falls back to the first stored project, so legacy rows kept
     from Phase 2 keep working without a Projects view. */
  const activeProject = useMemo(
    () => state.projects.find((item) => item.id === state.settings.selectedProjectId) ?? state.projects[0] ?? null,
    [state.projects, state.settings.selectedProjectId],
  )
  /* Persisted side of the permission system: `always` grants live on
     ProjectItem.permissions; runs without a project only ever earn
     session-scoped grants (addAlways is a no-op then). */
  const grantStore = useMemo<GrantStore>(() => ({
    hasAlways: (projectId, tool) => {
      if (!projectId) return false
      const project = state.projects.find((item) => item.id === projectId)
      return !!project?.permissions?.includes(tool)
    },
    addAlways: (projectId, tool) => {
      if (!projectId) return
      setState((current) => ({
        ...current,
        projects: current.projects.map((item) =>
          item.id === projectId && !(item.permissions ?? []).includes(tool)
            ? { ...item, permissions: [...(item.permissions ?? []), tool], updatedAt: Date.now() }
            : item,
        ),
      }))
    },
  }), [state.projects])
  const hardware = useMemo(() => detectHardware(health), [health])
  /* Phase 5: first-run starter suggestion, silenced once acted on or
     dismissed (null while seen or while there is nothing to suggest). */
  const starterSuggestion = useMemo(
    () => (state.settings.starterSuggestionSeen ? null : bestStarterModel(state.models, hardware)),
    [state.settings.starterSuggestionSeen, state.models, hardware],
  )
  const filteredModels = useMemo(() => state.models.filter((model) => {
    const needle = modelSearch.trim().toLowerCase()
    return !needle || `${model.name} ${model.provider} ${model.architecture} ${model.capabilities.join(" ")}`.toLowerCase().includes(needle)
  }), [modelSearch, state.models])
  /* Live transfers of the open family page, rolled into one list for its
     header strip. */
  const familyActiveTasks = useMemo(() => familyId ? activeTasksFor(state.downloads.filter((task) => task.modelId === familyId)) : [], [familyId, state.downloads])
  /* Installing tab: live transfers grouped per model (a multi-shard
     checkpoint collapses into one row). */
  const installingList = useMemo(() => installingGroups(activeTasksFor(state.downloads), state.models), [state.downloads, state.models])
  /* Installed tab: storage files first (desktop shell), then history rows
     and imported models the listing does not already cover. */
  const installedList = useMemo(() => installedEntries({ models: state.models, downloads: state.downloads, storageFiles }), [state.models, state.downloads, storageFiles])
  /* Entries the Installed tab may offer to load: the model exists, is
     attached, and points at a real file on disk. */
  const installedLoadable = useMemo(
    () => new Set(state.models.filter((model) => model.status === "installed" && model.localPath).map((model) => model.id)),
    [state.models],
  )

  const filteredMemories = useMemo(() => {
    const needle = memorySearch.trim().toLowerCase()
    if (!needle) return state.memories
    return state.memories.filter((item) => `${item.content} ${item.category}`.toLowerCase().includes(needle))
  }, [memorySearch, state.memories])

  const visibleConversations = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return state.conversations
    return state.conversations.filter((item) =>
      item.title.toLowerCase().includes(needle) ||
      item.messages.some((item) => item.content.toLowerCase().includes(needle)),
    )
  }, [query, state.conversations])

  const effectiveModel = activeConversation?.model || selectedModel

  const activeAgentSession = useMemo<AgentSession | null>(
    () => (activeSessionId ? agentSessions.find((session) => session.id === activeSessionId) ?? null : null),
    [agentSessions, activeSessionId],
  )
  /* Agent mode's current composer mode follows the persisted default so the
     Settings card and the composer dropdown always show the same value. */
  const agentMode: AgentMode = state.settings.agentDefaultMode ?? "build"
  /* Effort level (redesign): drives the extra system-prompt instruction,
     the temperature and — when the user has not pinned agentMaxSteps —
     the per-run step budget. */
  const agentEffort: AgentEffort = state.settings.agentEffort ?? "medium"
  const effort = effortPolicy(agentEffort)
  const agentMaxSteps = state.settings.agentMaxSteps ?? effort.maxSteps

  /* Agent sessions persist per key with a debounce (the lib trims oversized
     transcripts); the pointer lives in the manifest. */
  useEffect(() => {
    if (!activeSessionId) return
    const session = agentSessions.find((item) => item.id === activeSessionId)
    if (!session) return
    const timer = window.setTimeout(() => {
      try {
        saveSession(session)
      } catch {
        /* Quota: the lib already retried a trimmed copy; losing this save
           round is better than crashing the UI. */
      }
    }, 250)
    return () => window.clearTimeout(timer)
  }, [agentSessions, activeSessionId])

  /* Topbar context meter: the active model's catalog context string parsed
     to a token budget, and the estimated usage of what will be sent next.
     Chat counts the stored transcript; the agent counts the WHOLE session
     (every prior turn's task + answer, live turns included) because that is
     exactly what runAgent seeds into the next loop — the meter previously
     showed only the last turn's text, so it read ~0% until a run blew the
     window. */
  const activeModelMeta = useMemo(
    () => state.models.find((model) => model.id === effectiveModel) ?? null,
    [state.models, effectiveModel],
  )
  const modelContextLimit = useMemo(() => parseContextLimit(activeModelMeta?.context), [activeModelMeta])
  const topbarUsage = useMemo<ContextUsage | null>(() => {
    if (view === "agents") {
      const turns = activeAgentSession?.turns
      if (!turns || turns.length === 0) return null
      return contextUsage(sessionMessages(sessionHistoryTurns(turns)), modelContextLimit)
    }
    if (!activeConversation) return null
    return contextUsage(activeConversation.messages, modelContextLimit)
  }, [view, activeAgentSession, activeConversation, modelContextLimit])

  /* Git branch chip: read from the active project's `.git/HEAD` through the
     desktop filesystem bridge; browser sessions and non-repo folders stay
     hidden (readGitBranch resolves null). Re-reads when the project changes. */
  useEffect(() => {
    let cancelled = false
    const root = activeProject?.rootPath ?? null
    if (!root) {
      setGitBranch(null)
      return
    }
    void readGitBranch(root).then((branch) => {
      if (!cancelled) setGitBranch(branch)
    })
    return () => { cancelled = true }
  }, [activeProject?.rootPath])

  useEffect(() => {
    const theme = state.settings.theme === "system"
      ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
      : state.settings.theme
    document.documentElement.dataset.theme = theme
    document.documentElement.dataset.reducedMotion = state.settings.reducedMotion ? "true" : "false"
  }, [state.settings.theme, state.settings.reducedMotion])

  useEffect(() => {
    if (!state.conversations.length) {
      const now = Date.now()
      setState((current) => ({
        ...current,
        conversations: [{ id: createId("chat"), title: "New conversation", model: selectedModel, messages: [], createdAt: now, updatedAt: now }],
      }))
    }
  }, [selectedModel, setState, state.conversations.length])

  const updateSettings = (patch: Partial<AppSettings>) => {
    setState((current) => ({ ...current, settings: { ...current.settings, ...patch } }))
  }

  /* Volume rows for the first-run folder picker, fetched once and only
     while the gate is up. Without the shell there is nothing to enumerate,
     so the storage step is skipped instead of showing an empty list. */
  useEffect(() => {
    if (!firstRunNeeded) return
    if (!qdmAvailable()) {
      setFirstRunRows([])
      return
    }
    let cancelled = false
    storageListVolumes()
      .then((report) => { if (!cancelled) setFirstRunRows(volumeRows(report)) })
      .catch(() => {
        if (cancelled) return
        setFirstRunError("This machine's drives could not be listed — the model folder keeps its default and can be changed later in Downloads.")
        setFirstRunRows([])
      })
    return () => { cancelled = true }
  }, [firstRunNeeded])

  /* Closing the gate: persist the consent version and point the download
     engine at the chosen folder, so the first model download lands there. */
  const finishFirstRun = (modelsPath: string | null) => {
    if (typeof window !== "undefined") {
      writeSetupRecord(window.localStorage, { version: CONSENT_VERSION, acceptedAt: Date.now(), storagePath: modelsPath })
    }
    setFirstRunNeeded(false)
    if (!modelsPath || !qdmAvailable()) return
    void setQdmConfig({ downloadDir: modelsPath })
      .then(async (config) => {
        storageDirRef.current = config.downloadDir
        setStorageDir(config.downloadDir)
        await refreshInstalledFiles()
      })
      .catch(() => { /* the folder is stored on the next successful config read */ })
  }

  /* Connects the UI to a gateway base URL and returns the model ids it
      serves. `connect` (topbar button, health refresh) uses the stored
      setting; `loadModel` points it at the URL the freshly started host
      reports, so the two can never disagree about where runtime lives.
      `quiet` is for the automatic probe on mount: a browser with no
      server yet is a normal starting state, not an error to shout about. */
  const connectTo = async (base: string, quiet = false): Promise<string[]> => {
    if (!base) return []
    setConnecting(true)
    if (!quiet) setRuntimeError("")
    try {
      const found = await listModels(base)
      setModels(found)
      if (!state.settings.model && found[0]) updateSettings({ model: found[0] })
      setHealth(await getHealth(base))
      setConnected(true)
      setRuntimeError("")
      return found
    } catch (error) {
      setConnected(false)
      if (!quiet) setRuntimeError(error instanceof Error ? error.message : "Runtime unavailable")
      return []
    } finally {
      setConnecting(false)
    }
  }

  const connect = async () => {
    /* When a selected model has a real file on disk, the runtime the user
       wants is that model's host: bring it up through the same load path
       the Models view uses (phases, inspection, honest errors) instead of
       probing a socket that nothing is listening on. */
    const selected = state.models.find(
      (item) =>
        item.status === "installed" &&
        item.localPath &&
        (item.id === state.settings.model || (item.libraryId != null && item.libraryId === state.settings.model)),
    )
    if (!connected && qdmAvailable() && selected) {
      setConnecting(true)
      try {
        await loadModel(selected)
      } finally {
        setConnecting(false)
      }
      return
    }
    await connectTo(state.settings.baseUrl)
  }

  /* Auto-inspect (1e): one source of truth - the desktop shell runs the
     Python package's own inspector (`syntara library add` / `syntara
     inspect`), so badges, quant labels and the partial verdict are the
     same ones the CLI prints, and complete files are registered in the
     offline library index as a side effect. Failures keep the honest
     placeholders instead of guessing. */
  const inspectInFlight = useRef(new Set<string>())
  const autoInspect = (modelId: string, path: string) => {
    if (!qdmAvailable() || inspectInFlight.current.has(modelId)) return
    inspectInFlight.current.add(modelId)
    void libraryInspect(path)
      .then((report) => {
        setState((current) => ({
          ...current,
          models: current.models.map((model) => (model.id === modelId ? metaFromInspect(model, report) : model)),
        }))
      })
      .catch(() => { /* shell without the command - placeholders stay */ })
      .finally(() => { inspectInFlight.current.delete(modelId) })
  }

  /* Every installed model with a real path that was never inspected gets
     checked once per session: covers a just-finished download, a native
     import, and entries saved by older builds that predate badges. Only
     absolute paths qualify - a browser import stores the bare file name,
     which cannot be inspected and must not be mistaken for a file. */
  useEffect(() => {
    for (const model of state.models) {
      if (model.status === "installed" && model.localPath && !model.badges && /[\\/]/.test(model.localPath)) {
        autoInspect(model.id, model.localPath)
      }
    }
  }, [state.models])

  /* One-click load (1e): inspect once if this file has never been seen,
     start (or replace) the local host with it, wait until the gateway
     reports a loaded model, then point the chat client at that gateway. */
  const loadModel = async (model: ModelMeta) => {
    if (loadingModel || !qdmAvailable()) return
    if (!model.localPath) {
      setRuntimeError("This entry has no local file path to load. Import the file from disk again.")
      return
    }
    /* A bare file name (no folder) was imported without the file's real
       on-disk path, so neither inspection nor the host can ever find it:
       say so with a recovery step instead of dying in the host log. */
    if (!/[\\/]/.test(model.localPath)) {
      setRuntimeError(
        `"${model.localPath}" was imported without its folder, so Syntara cannot find the file on disk. ` +
        "Re-import it from the Models hub with \"Connect existing model\" to record the file's full path.",
      )
      return
    }
    const localPath = model.localPath
    try {
      if (model.status === "partial") {
        throw new Error("The file is incomplete on disk. Resume or re-run its download before loading it.")
      }
      if (!model.badges) {
        setLoadingModel({ id: model.id, phase: "Checking file" })
        const report = await libraryInspect(localPath)
        setState((current) => ({
          ...current,
          models: current.models.map((item) => (item.id === model.id ? metaFromInspect(item, report) : item)),
        }))
        if (report.outcome === "partial") {
          throw new Error("The file is incomplete on disk. Resume or re-run its download before loading it.")
        }
        if (report.outcome === "failed") {
          throw new Error(report.error ?? "This file could not be inspected, so it was not loaded.")
        }
      }
      setLoadingModel({ id: model.id, phase: "Starting host" })
      const started = await hostStart(localPath)
      if (started.state !== "running") {
        throw new Error(started.reason ?? `The local host could not start (${started.state}).`)
      }
      setLoadingModel({ id: model.id, phase: "Loading model" })
      const ready = await waitHostReady()
      const base = `${ready.url ?? "http://127.0.0.1:8000"}/v1`
      const served = typeof ready.health?.model === "string" && ready.health.model ? ready.health.model : ""
      const found = await connectTo(base)
      const selected = served || found[0] || ""
      updateSettings({ baseUrl: base, ...(selected ? { model: selected } : {}) })
    } catch (error) {
      setRuntimeError(error instanceof Error ? error.message : "The model could not be loaded.")
    } finally {
      setLoadingModel(null)
    }
  }

  /* Track 2b - the message queue: typed during a generation or a model
     load, sent FIFO when the current work finishes. The ref is written
     synchronously (so enqueue can never race a render); the flush runs
     from an effect, after commit, so it resolves the conversation and
     history from fresh state instead of a stale closure. */
  const enqueue = (text: string, images: string[], docs: Array<{ name: string; content: string; size?: number }>) => {
    if (!text && !images.length && !docs.length) return
    queuedRef.current = [...queuedRef.current, { id: createId("q"), text, images, docs, conversationId: activeConversation?.id ?? null }]
    setQueued(queuedRef.current)
  }
  const dequeue = (): QueuedSend | undefined => {
    const [next, ...rest] = queuedRef.current
    queuedRef.current = rest
    setQueued(rest)
    return next
  }
  const removeFromQueue = (id: string) => {
    queuedRef.current = queuedRef.current.filter((item) => item.id !== id)
    setQueued(queuedRef.current)
  }
  useEffect(() => {
    if (loading || loadingModel) return
    if (!queuedRef.current.length) return
    const next = dequeue()
    if (next) void sendAs(next.text, next.images, undefined, next.docs, next.conversationId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, loadingModel, queued])

  /* Track 2a - chat toolbar picker: local-only rows (gateway-served ids
     merged with installed library entries), and selecting an installed
     model that is not served yet loads it through the same one-click
     path the Models view uses. */
  const pickerRows = useMemo(
    () => mergePickerOptions({ served: models, installed: state.models, loading: loadingModel }),
    [models, state.models, loadingModel],
  )
  const pickModel = (row: PickerRow) => {
    setChatModelNudge(false)
    updateSettings({ model: row.id })
    if (activeConversation) saveConversation({ ...activeConversation, model: row.id })
    if (!row.loaded && row.loadable && row.meta) void loadModel(row.meta)
  }

  /* Agent view derivations: the composer's model list shares the chat
     picker rows (one model choice for the whole app), the sidebar renders
     from lightweight entries, and the progress dock summarises the last
     finished run. */
  const agentModelOptions = useMemo(() => pickerRows.map((row) => ({ value: row.id, label: row.label })), [pickerRows])
  /* Chat composer model chip label (redesign: the picker lives in the
     textbox now, not the toolbar). `||` not `??`: an empty effective model
     (the normal pre-selection state) must fall back to "No model" instead
     of rendering an empty chip. */
  const chatModelLabel =
    pickerRows.find((row) => row.id === effectiveModel)?.label || effectiveModel || "No model"
  const sessionEntries = useMemo(
    () => agentSessions.map((item) => ({
      id: item.id,
      title: item.title,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      /* Sidebar search blob: same 2 KB cap the persisted manifest uses. */
      text: item.turns.map((turn) => turn.task).join("\n").slice(0, 2000),
      folderId: item.folderId ?? null,
      folderName: item.folderName ?? null,
    })),
    [agentSessions],
  )
  const lastAgentRun = useMemo<LastRunSummary | null>(() => {
    const turn = activeAgentSession?.turns[activeAgentSession.turns.length - 1]
    if (!turn || turn.status === "running") return null
    const reversed = [...turn.events].reverse()
    const doneEvent = reversed.find((event) => event.type === "done")
    const errorEvent = turn.status === "error" ? reversed.find((event) => event.type === "error") : null
    const text = doneEvent && doneEvent.type === "done" && doneEvent.text
      ? doneEvent.text
      : errorEvent && errorEvent.type === "error"
        ? errorEvent.message
        : null
    const steps = doneEvent && doneEvent.type === "done"
      ? doneEvent.steps
      : turn.events.filter((event) => event.type === "step").length
    return { status: turn.status, steps, text }
  }, [activeAgentSession])
  const modeLabelNow = AGENT_MODES.find((item) => item.id === agentMode)?.label ?? agentMode
  const effortLabelNow = AGENT_EFFORTS.find((item) => item.id === agentEffort)?.label ?? agentEffort
  const agentSpeed = metrics?.kind === "agent" && metrics.tokensPerSec > 0 ? ` · ${metrics.tokensPerSec.toFixed(1)} tok/s` : ""
  const composerHint = agentBusy
    ? `${modeLabelNow} · ${effortLabelNow} · running…`
    : `${modeLabelNow} · ${effortLabelNow} · max ${agentMaxSteps} steps${agentSpeed}`

  /* Pane choreography (Phase E): opening a pane steals the screen — the
     nav sidebar and sessions rail collapse and their state is remembered
     so closing every pane restores exactly what was open. Re-opening either
     sidebar while a pane is open shows it as an overlay with a backdrop
     (see the overlay JSX below). */
  const openProgressPane = () => {
    if (!progressOpen) {
      if (!sidebarRecall.current) {
        sidebarRecall.current = { navCollapsed: state.settings.navCollapsed, agentRailCollapsed: state.settings.agentRailCollapsed ?? false }
      }
      if (!state.settings.navCollapsed || !state.settings.agentRailCollapsed) {
        updateSettings({ navCollapsed: true, agentRailCollapsed: true })
      }
    }
    setProgressOpen(true)
  }
  const openPreviewPane = () => {
    if (!previewOpen) {
      if (!sidebarRecall.current) {
        sidebarRecall.current = { navCollapsed: state.settings.navCollapsed, agentRailCollapsed: state.settings.agentRailCollapsed ?? false }
      }
      if (!state.settings.navCollapsed || !state.settings.agentRailCollapsed) {
        updateSettings({ navCollapsed: true, agentRailCollapsed: true })
      }
    }
    setPreviewOpen(true)
  }
  const restoreSidebarsFromPanes = () => {
    const recall = sidebarRecall.current
    setNavOverlayOpen(false)
    setRailOverlayOpen(false)
    if (recall) {
      updateSettings(recall)
      sidebarRecall.current = null
    }
  }
  const toggleProgressPane = () => {
    if (progressOpen) {
      setProgressOpen(false)
      if (!previewOpen) restoreSidebarsFromPanes()
    } else {
      openProgressPane()
    }
  }
  const togglePreviewPane = () => {
    if (previewOpen) {
      setPreviewOpen(false)
      if (!progressOpen) restoreSidebarsFromPanes()
    } else {
      openPreviewPane()
    }
  }
  /* The menu button never re-flows the grid: the rail is the resting state
     and the full menu floats over the window above a backdrop, exactly like
     the sessions sidebar. Expanding in-grid would steal 186px from the
     transcript and clip the agent workspace out of view on ~1280px screens.
     Only one of the two overlays owns the screen at a time. */
  const toggleNavSidebar = () => {
    if (!navOverlayOpen) setRailOverlayOpen(false)
    setNavOverlayOpen(!navOverlayOpen)
  }
  /* Leaving the menu through a destination closes it — the rail already
     carries the same entries, so a lingering backdrop would only hide the
     workspace the user just navigated to. */
  const closeNavOverlay = () => {
    if (navOverlayOpen) setNavOverlayOpen(false)
  }
  /* Pointer-drag resizer between the pane and the transcript. Widths live
     in state and reach the grid through CSS custom properties; narrow-tier
     media queries clamp those widths (with !important) so two panes plus
     both sidebars never squeeze the transcript out. */
  const startPaneDrag = (which: "progress" | "preview", event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = paneWidths[which]
    const move = (ev: globalThis.PointerEvent) => {
      const delta = which === "progress" ? ev.clientX - startX : startX - ev.clientX
      const next = Math.min(520, Math.max(240, Math.round(startWidth + delta)))
      setPaneWidths((widths) => (widths[which] === next ? widths : { ...widths, [which]: next }))
    }
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      document.body.classList.remove("ag-resizing")
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
    document.body.classList.add("ag-resizing")
  }
  /* Auto-open triggers: a run start shows Progress; a discovered dev-server
     URL shows Preview; pinned panels (permission/question/plan) bring the
     progress pane forward so the user always sees what needs attention. */
  useEffect(() => { if (agentBusy) openProgressPane() }, [agentBusy])
  useEffect(() => { if (previewUrl) openPreviewPane() }, [previewUrl])
  useEffect(() => { if (permissionAsk || agentQuestion || agentPlan) openProgressPane() }, [permissionAsk, agentQuestion, agentPlan])
  /* The split panes are full-height columns that flank the transcript (VS
     Code sidebar behaviour) — the grid never folds them into rows. Apply
     the same choreography to the state we load with: panes open on first
     paint or on entering agent mode means the nav sidebar and sessions rail
     yield first, exactly as when a pane is toggled open, so the transcript
     keeps a usable width on narrow screens. */
  useEffect(() => {
    if (view !== "agents" || (!progressOpen && !previewOpen)) return
    const navCollapsed = state.settings.navCollapsed
    const railCollapsed = state.settings.agentRailCollapsed ?? false
    if (navCollapsed && railCollapsed) return
    if (!sidebarRecall.current) sidebarRecall.current = { navCollapsed, agentRailCollapsed: railCollapsed }
    updateSettings({ navCollapsed: true, agentRailCollapsed: true })
  }, [view, progressOpen, previewOpen])

  useEffect(() => {
    if (!connected) return
    const timer = window.setInterval(async () => {
      try { setHealth(await getHealth(state.settings.baseUrl)) } catch { setConnected(false) }
    }, 5000)
    return () => window.clearInterval(timer)
  }, [connected, state.settings.baseUrl])

  /* Track 2a - chat rewired to the host: connect on mount instead of
     waiting for a manual click. On desktop the shell is the source of
     truth (a running host is auto-connected; `no_model` is a normal,
     quiet starting state until the picker loads one). In a browser we
     quietly probe the stored local endpoint - a server that is not up
     yet stays a silent "not connected", not an error. */
  useEffect(() => {
    let disposed = false
    const autoConnect = async () => {
      if (qdmAvailable()) {
        try {
          const status = await hostStatus()
          const base = hostBaseFromStatus(status)
          if (!disposed && base) await connectTo(base, true)
        } catch {
          /* A shell without the host commands falls back to the manual
             Connect button rather than failing at startup. */
        }
        return
      }
      if (!disposed) await connectTo(state.settings.baseUrl, true)
    }
    void autoConnect()
    return () => { disposed = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key >= "1" && event.key <= "9") {
        const target = SHORTCUT_VIEWS[Number(event.key) - 1]
        if (target) { event.preventDefault(); setView(target) }
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        const active = document.activeElement
        if (active && /INPUT|TEXTAREA|SELECT/.test(active.tagName) && active !== queryRef.current) return
        event.preventDefault()
        if (state.settings.historyCollapsed) {
          updateSettings({ historyCollapsed: false })
          window.requestAnimationFrame(() => queryRef.current?.focus())
        } else {
          queryRef.current?.focus()
        }
        return
      }
      if (event.key === "Escape") {
        if (redownload) { settleRedownload(false); return }
        if (confirmReset) { setConfirmReset(false); return }
        if (selectedMemory) { setSelectedMemory(null); return }
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [confirmReset, redownload, selectedMemory, state.settings.historyCollapsed])

  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  /* Desktop shell only: restore the engine's persisted download list and pipe
     its events into local state. Rows are inserted here and in
     startUrlDownload; every engine event merely patches an existing row, so a
     record the UI never asked for can never duplicate or resurrect itself. */
  useEffect(() => {
    if (!qdmAvailable()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    const forgetDownload = (id: string) => {
      nativeDownloadIds.current.delete(id)
      setState((current) => ({ ...current, downloads: current.downloads.filter((item) => item.id !== id) }))
    }
    void listenQdmEvents({
      onProgress: (progress) => patchDownloadIfPresent(progress.id, {
        state: qdmStatusToTaskState(progress.status),
        receivedBytes: progress.downloaded,
        progress: Math.min(100, Math.round(progress.progress)),
        speedBps: progress.speed > 0 ? progress.speed : undefined,
        etaMs: progress.eta > 0 ? progress.eta * 1000 : undefined,
      }),
      onStarted: (id) => patchDownloadIfPresent(id, { state: "downloading", error: undefined }),
      onPaused: (paused) => patchDownloadIfPresent(paused.id, { state: "paused", speedBps: undefined, etaMs: undefined }),
      /* A cancel stops the transfer but keeps the row: it stays in the list,
         struck through, until the user explicitly deletes it. Deletes emit
         `cancelled` first and the row is already gone, so this is a no-op. */
      onCancelled: (id) => patchDownloadIfPresent(id, { state: "cancelled", speedBps: undefined, etaMs: undefined, error: undefined }),
      onRemoved: forgetDownload,
      onCompleted: (completed) => {
        setState((current) => {
          const row = current.downloads.find((entry) => entry.id === completed.id)
          const modelId = row?.modelId ?? ""
          const canMark = !!modelId && current.models.some((model) => model.id === modelId)
          const localPath = `${completed.savePath.replace(/[\\/]+$/, "")}/${completed.fileName}`
          const bytes = completed.downloaded > 0 ? completed.downloaded : completed.fileSize > 0 ? completed.fileSize : undefined
          /* A multi-file checkpoint flips to "installed" only once EVERY
             row for that model is complete - one shard finishing must not
             claim the model is ready while siblings are still queued,
             paused or failed. Computed inside the updater so concurrent
             completion events chain correctly. */
          const siblings = current.downloads.filter((entry) => entry.modelId === modelId)
          const done = canMark && siblings.length > 0 &&
            siblings.every((entry) => entry.id === completed.id || entry.state === "complete")
          /* The finished GGUF (if the group has one) is what the runtime
             loads; the auto-inspect effect picks it up from the model
             card's new localPath - no side effects in this updater. */
          const target = done
            ? pickInspectTarget(siblings.map((entry) => (entry.id === completed.id ? localPath : entry.filePath)))
            : null
          return {
            ...current,
            downloads: current.downloads.map((entry) => entry.id === completed.id ? {
              ...entry,
              state: "complete" as const,
              progress: 100,
              receivedBytes: completed.downloaded || completed.fileSize,
              totalBytes: completed.fileSize > 0 ? completed.fileSize : entry.totalBytes,
              speedBps: undefined,
              etaMs: undefined,
              error: undefined,
              fileMissing: undefined,
              filePath: localPath,
              updatedAt: Date.now(),
            } : entry),
            models: target && canMark
              ? current.models.map((model) => model.id === modelId ? { ...model, status: "installed" as const, localPath: target, installedAt: Date.now() } : model)
              : current.models,
            downloadedModels: modelId
              ? { ...current.downloadedModels, [modelId]: { name: row?.name ?? completed.fileName, at: Date.now(), ...(bytes ? { bytes } : {}) } }
              : current.downloadedModels,
          }
        })
        /* The finished file just landed in the storage folder. */
        void refreshInstalledFiles()
      },
      onFailed: (id, error) => patchDownloadIfPresent(id, { state: "error", error: friendlyQdmError(error), speedBps: undefined, etaMs: undefined }),
    }).then((fn) => { if (disposed) fn(); else unlisten = fn })

    void (async () => {
      try {
        const config = await getQdmConfig()
        if (disposed) return
        storageDirRef.current = config.downloadDir
        setStorageDir(config.downloadDir)
        const items = await listQdmDownloads()
        if (disposed) return
        /* Every engine record stays owned by the UI — including `stopped`
           (cancelled) ones — so the row survives restarts as history and
           Delete can purge the engine entry later. */
        items.forEach((item) => nativeDownloadIds.current.add(item.id))
        setState((current) => {
          const byId = new Map(items.map((item) => [item.id, item] as const))
          const synced: DownloadTask[] = []
          const seen = new Set<string>()
          for (const prior of current.downloads) {
            const engineItem = byId.get(prior.id)
            if (!engineItem) { synced.push(prior); continue }
            seen.add(engineItem.id)
            synced.push({
              ...prior,
              name: engineItem.fileName,
              url: engineItem.url,
              state: qdmStatusToTaskState(engineItem.status),
              progress: Math.min(100, Math.round(engineItem.progress)),
              receivedBytes: engineItem.downloaded,
              totalBytes: engineItem.fileSize > 0 ? engineItem.fileSize : prior.totalBytes,
              error: engineItem.error ?? undefined,
              speedBps: engineItem.status === "downloading" && engineItem.speed > 0 ? engineItem.speed : undefined,
              etaMs: engineItem.status === "downloading" && engineItem.eta > 0 ? engineItem.eta * 1000 : undefined,
              updatedAt: Date.now(),
            })
          }
          for (const engineItem of items) {
            if (seen.has(engineItem.id)) continue
            synced.push({
              id: engineItem.id,
              modelId: "",
              name: engineItem.fileName,
              url: engineItem.url,
              state: qdmStatusToTaskState(engineItem.status),
              progress: Math.min(100, Math.round(engineItem.progress)),
              receivedBytes: engineItem.downloaded,
              totalBytes: engineItem.fileSize > 0 ? engineItem.fileSize : undefined,
              error: engineItem.error ?? undefined,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            })
          }
          return { ...current, downloads: synced }
        })
        void verifyDownloadedFiles()
      } catch { /* engine unreachable — browser-mode rows stay untouched */ }
    })()

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  /* Browser-mode rows cannot survive a reload — their stream controllers are
     gone, so a restored `downloading`/`paused` row would never move again and
     pause/resume would silently no-op. Surface that honestly instead. */
  useEffect(() => {
    if (qdmAvailable()) return
    setState((current) => {
      const isStale = (task: DownloadTask) => task.state === "downloading" || task.state === "paused"
      if (!current.downloads.some(isStale)) return current
      return {
        ...current,
        downloads: current.downloads.map((task) => isStale(task)
          ? { ...task, state: "error" as const, error: "Interrupted when the page closed; start the download again.", speedBps: undefined, etaMs: undefined }
          : task),
      }
    })
  }, [])

  /* Completed rows are checked against the storage location: a file the user
     moved or deleted outside the app strikes its row through, but nothing is
     ever auto-removed — every row lives in local storage until the user
     explicitly deletes it. Browser downloads have no knowable path, so they
     are left untouched. */
  const verifyDownloadedFiles = () => {
    if (!qdmAvailable()) return
    void missingQdmFiles()
      .then((ids) => setState((current) => markMissingFiles(current, new Set(ids))))
      .catch(() => { /* engine unreachable — rows keep their current flags */ })
  }

  /* Re-check whenever the list opens so external deletions show up without
     restarting the app. The Installed tab refreshes its storage listing the
     same way — plus once at startup — so it never shows a stale folder. */
  useEffect(() => {
    void refreshInstalledFiles()
  }, [])
  useEffect(() => {
    if (view === "downloads") verifyDownloadedFiles()
    if (view === "models" && modelTab === "installed") {
      verifyDownloadedFiles()
      void refreshInstalledFiles()
    }
  }, [view, modelTab])

  const saveConversation = (next: Conversation) => {
    setState((current) => ({
      ...current,
      conversations: current.conversations.map((item) => item.id === next.id ? next : item),
    }))
  }

  const startConversation = () => {
    const now = Date.now()
    const next: Conversation = { id: createId("chat"), title: "New conversation", model: selectedModel, messages: [], createdAt: now, updatedAt: now }
    setState((current) => ({ ...current, conversations: [next, ...current.conversations] }))
  }

  /* Shared request preambles for both fresh sends and continuations, so
     the two paths can never drift apart (track 2c). The file-block hint
     rides along so the model knows how to hand back downloadable files. */
  const systemPreambleFor = (conv: Conversation): ChatMessage[] => [
    ...(conv.systemPrompt?.trim() ? [message("system", conv.systemPrompt.trim())] : []),
    message("system", FILE_BLOCK_HINT),
  ]
  const memoryContextFor = (): ChatMessage[] =>
    state.settings.memoryEnabled && state.memories.length
      ? [message("system", `The following are user-approved local memories. Use them only when relevant and never invent additional memories:\n${state.memories.slice(0, 50).map((item) => `- ${item.content}`).join("\n")}`)]
      : []
  /* Attached documents travel verbatim in the request; the stored transcript keeps
     them on the message so regenerations can resend the exact same content. */
  const expandDocs = (item: StoredMessage): ChatMessage => {
    const content = item.docs?.length
      ? `${item.content}\n\n${item.docs.map((doc) => `[Attached file: ${doc.name}]\n${doc.content}`).join("\n\n")}`
      : item.content
    return item.images?.length ? { id: item.id, role: item.role, content, images: item.images } : { id: item.id, role: item.role, content }
  }

  /* A failure with no HTTP status means the request never reached the
     gateway (process not running, socket refused). Surface how to start
     the runtime instead of the browser's raw "Failed to fetch". */
  const unreachableRuntimeMessage = () =>
    qdmAvailable()
      ? "The local runtime isn't running. Click \"Connect runtime\" in the header (or Load a model from the Models hub), then send again."
      : `No local server is responding at ${state.settings.baseUrl}. Run "syntara serve" (or open the desktop app) and try again.`

  const sendAs = async (text: string, images: string[], base?: Conversation, docs: Array<{ name: string; content: string; size?: number }> = pendingDocs, conversationId?: string | null) => {
    if (loading) return
    const current = base
      || (conversationId ? state.conversations.find((item) => item.id === conversationId) : null)
      || activeConversation
      || state.conversations[0]
    if (!current) return
    let textOut = text.trim()
    let imagesOut = images
    let docsOut = docs
    if (!textOut && !imagesOut.length && !docsOut.length) {
      if (!base) return
      // Regenerate mode: re-send the last user turn without a new draft.
      const lastUser = [...current.messages].reverse().find((item) => item.role === "user")
      if (!lastUser) return
      textOut = lastUser.content
      imagesOut = lastUser.images || []
      docsOut = lastUser.docs || []
    }
    const model = current.model || selectedModel
    if (!model) {
      setRuntimeError("Choose a model before sending. Inference runs entirely on your machine.")
      return
    }
    const userMessage: StoredMessage = { ...message("user", textOut, imagesOut), docs: docsOut.length ? docsOut : undefined }
    const assistantMessage = message("assistant", "")
    /* Auto-summary: when the transcript is near the model's context limit,
       fold the oldest turns into one marker before the request is built.
       The persisted conversation shrinks with it, which also keeps the
       localStorage write under its 2 MB cap. */
    let baseMessages = current.messages
    if (modelContextLimit > 0 && contextUsage(baseMessages, modelContextLimit).percent >= AUTO_COMPACT_PERCENT) {
      const outcome = compactChatHistory<StoredMessage>(baseMessages, { keepRecent: 6 }, (summary) => message("user", summary))
      if (outcome.dropped > 0) {
        baseMessages = outcome.messages
        setLastCompactedAt(Date.now())
      }
    }
    const systemPreamble = systemPreambleFor(current)
    const memoryContext = memoryContextFor()
    const requestMessages: ChatMessage[] = [...systemPreamble, ...memoryContext, ...baseMessages.map(expandDocs), expandDocs(userMessage)]
    const storedMessages: StoredMessage[] = [...baseMessages, userMessage, assistantMessage]
    const initial: Conversation = {
      ...current,
      model,
      title: current.messages.length ? current.title : (textOut.slice(0, 48) || "Image conversation"),
      messages: storedMessages,
      updatedAt: Date.now(),
    }
    saveConversation(initial)
    setDraft("")
    setPendingImages([])
    setPendingDocs([])
    setRetryNote("")
    setLoading(true)
    const started = performance.now()
    let tokenCount = 0
    let firstTokenAt: number | null = null
    /* Mirrors the assistant text in the transcript, so the retry policy
       can refuse to re-send once partial output already landed. */
    let assistantText = ""
    /* Track 2c: deltas are buffered and written at most every
       STREAM_FLUSH_MS. Each write stores the accumulated assistantText
       (not the incoming chunk against the snapshot), so no token can be
       lost between flushes and the transcript never falls back to only
       the latest delta. */
    const buffer = createDeltaBuffer(() => {
      saveConversation({
        ...initial,
        messages: initial.messages.map((item) => item.id === assistantMessage.id ? { ...item, content: assistantText } : item),
        updatedAt: Date.now(),
      })
    })
    /* True only when the stream ended as designed; a stop or a failure
       with partial output leaves a Continue-able (stopped) answer. */
    let finishedNaturally = false
    const controller = new AbortController()
    abortRef.current = controller
    let attempt = 0
    try {
      for (;;) {
        try {
        const result: StreamChatResult = await streamChat({
          baseUrl: state.settings.baseUrl,
          model,
          messages: requestMessages,
          temperature,
          maxTokens,
          enableThinking: thinking,
          cacheSlot: current.cacheSlot,
          signal: controller.signal,
          onDelta: (delta) => {
            if (firstTokenAt === null) firstTokenAt = performance.now()
            tokenCount += 1
            assistantText += delta
            setRuntimeError("")
            buffer.push(delta)
          },
        })
        finishedNaturally = true
        const totalMs = performance.now() - started
        const tokensPerSec = totalMs > 100 && tokenCount > 0 ? Math.round((tokenCount / (totalMs / 1000)) * 10) / 10 : 0
        setMetrics({ kind: "chat", tokensPerSec, firstTokenMs: firstTokenAt !== null ? firstTokenAt - started : 0, totalMs, tokens: tokenCount })
        setRetryNote("")
        break
      } catch (error) {
        if (controller.signal.aborted) break
        /* Track 2b: 503 while the model loads, a refused connection
           while the host starts, 502/504 while the runtime restarts -
           wait and try again, bounded, with the reason on screen. */
        const decision = retryDecision(statusOf(error), retryAfterOf(error), attempt, assistantText.length > 0)
        if (!decision.retry) {
          setRetryNote("")
          const unreachable = statusOf(error) === null
          const message = unreachable
            ? unreachableRuntimeMessage()
            : error instanceof Error ? error.message : "Request failed"
          setRuntimeError(message)
          if (!assistantText) {
            saveConversation({
              ...initial,
              messages: initial.messages.map((item) => item.id === assistantMessage.id ? { ...item, content: unreachable ? unreachableRuntimeMessage() : "I couldn't reach the local runtime. Check Developer → Runtime or Settings." } : item),
              updatedAt: Date.now(),
            })
          }
          break
        }
        attempt += 1
        setRetryNote(decision.notice)
        await new Promise((resolve) => { window.setTimeout(resolve, decision.delayMs) })
        if (controller.signal.aborted) break
      }
      }
    } finally {
      /* Drain the last buffered tokens before deciding the flag, so the
         stopped transcript holds everything the stream delivered. */
      buffer.flush()
      abortRef.current = null
      setLoading(false)
      setRetryNote("")
      if (!finishedNaturally) {
        if (assistantText) {
          /* Partial answer: keep the text and offer Continue (2c). */
          saveConversation({
            ...initial,
            messages: initial.messages.map((item) => item.id === assistantMessage.id ? { ...item, content: assistantText, stopped: true } : item),
            updatedAt: Date.now(),
          })
        } else if (controller.signal.aborted) {
          /* Stopped before the first token: drop the empty bubble so the
             turn does not linger as a blank assistant message. */
          saveConversation({
            ...initial,
            messages: initial.messages.filter((item) => item.id !== assistantMessage.id),
            updatedAt: Date.now(),
          })
        }
      }
      /* Queued sends flush from the post-commit effect above, which
         resolves the conversation from fresh state (track 2b). */
    }
  }

  /* The no-model callout retires itself so it cannot linger over the
     composer; picking a model clears it immediately. */
  useEffect(() => {
    if (!chatModelNudge) return
    const timer = window.setTimeout(() => setChatModelNudge(false), 4500)
    return () => window.clearTimeout(timer)
  }, [chatModelNudge])

  /* Track 2b: Enter during a generation or a model load queues the
     message instead of dropping it (the composer stays typable). */
  const send = () => {
    if (!selectedModel) {
      setChatModelNudge(true)
      return
    }
    const text = draft.trim()
    if (!text && !pendingImages.length && !pendingDocs.length) return
    if (loading || loadingModel) {
      enqueue(text, pendingImages, pendingDocs)
      setDraft("")
      setPendingImages([])
      setPendingDocs([])
      if (loadingModel) setRetryNote("The model is loading — your message is queued.")
      return
    }
    /* Attachments or an explicit queue skip the mode-fit check — the user
       already committed to chat for this turn. */
    if (!pendingImages.length && !pendingDocs.length && shouldSuggestOtherMode(text, "chat")) {
      setModeSuggestion({ from: "chat" })
      return
    }
    void sendAs(text, pendingImages, undefined, pendingDocs)
  }

  /* Mode-fit answers: Stay runs the task here; accept moves it to the
     other mode (and runs it there — the user already hit send). */
  const stayInCurrentMode = () => {
    const suggestion = modeSuggestion
    setModeSuggestion(null)
    if (!suggestion) return
    if (suggestion.from === "chat") {
      const text = draft.trim()
      if (text) void sendAs(text, pendingImages, undefined, pendingDocs)
    } else {
      void runAgent()
    }
  }
  const takeSuggestedMode = () => {
    const suggestion = modeSuggestion
    setModeSuggestion(null)
    if (!suggestion) return
    if (suggestion.from === "chat") {
      const text = draft.trim()
      setDraft("")
      setPendingImages([])
      setPendingDocs([])
      setView("agents")
      if (text) void runAgent({ text })
    } else {
      const text = agentPrompt.trim()
      setAgentPrompt("")
      setPendingDocs([])
      setView("chat")
      if (text) void sendAs(text, [], undefined, [], null)
    }
  }

  const abortGeneration = () => abortRef.current?.abort()

  /* Voice typing: mic toggles a Web Speech session for the composer that
     asked for it (chat or agent). Live transcript chunks rebuild the text
     on top of whatever was typed before listening started, so dictation
     never clobbers existing input. */
  const toggleDictation = (target: "chat" | "agent") => {
    if (listening) {
      dictationRef.current?.stop()
      dictationRef.current = null
      setListening(false)
      return
    }
    const io = target === "chat"
      ? { read: () => draft, write: (value: string) => setDraft(value) }
      : { read: () => agentPrompt, write: (value: string) => setAgentPrompt(value) }
    const started = startDictation({
      lang: dictationLanguage(
        target === "agent"
          ? state.settings.agentVoiceLanguage ?? state.settings.voiceLanguage
          : state.settings.chatVoiceLanguage ?? state.settings.voiceLanguage,
      ),
      onText: (finals, interim) => {
        const base = dictationBaseRef.current
        const heard = [finals, interim].filter(Boolean).join(" ").trim()
        io.write(base ? (heard ? `${base} ${heard}` : base) : heard)
      },
      onError: (message) => {
        dictationRef.current = null
        setListening(false)
        setRuntimeError(message)
      },
      onEnd: () => {
        dictationRef.current = null
        setListening(false)
      },
    })
    if (!started) {
      setRuntimeError("Voice typing is not available here. Use Chrome or Edge over http(s) for dictation.")
      return
    }
    dictationBaseRef.current = io.read().trim()
    dictationRef.current = started
    setListening(true)
    setRuntimeError("")
  }

  const regenerateLast = (conversationId: string, messageId: string) => {
    const conv = state.conversations.find((item) => item.id === conversationId)
    if (!conv) return
    const index = conv.messages.findIndex((item) => item.id === messageId)
    if (index < 1) return
    const target = conv.messages[index - 1]
    if (target.role !== "user") return
    const history = conv.messages.slice(0, index - 1)
    setSelectedConversationId(conv.id)
    void sendAs(target.content, target.images || [], { ...conv, messages: history, updatedAt: Date.now() }, target.docs || [])
  }

  /* Track 2c: resume a stopped answer into the SAME assistant message -
     history keeps showing the partial, the nudge turn is request-only
     (never stored), and if this continuation is stopped or fails the
     stopped flag stays, so Continue remains available. Deliberately no
     retry loop: the partial is safe, and re-running automatically could
     duplicate text the user just interrupted. */
  const continueAnswer = async (conversationId: string, messageId: string) => {
    if (loading || loadingModel) return
    const conv = state.conversations.find((item) => item.id === conversationId)
    if (!conv) return
    const index = conv.messages.findIndex((item) => item.id === messageId)
    if (index === -1 || index !== conv.messages.length - 1) return
    const target = conv.messages[index]
    if (!canContinue(target, true)) return
    const model = conv.model || selectedModel
    if (!model) {
      setRuntimeError("Choose a model before continuing. Inference runs entirely on your machine.")
      return
    }
    const requestMessages: ChatMessage[] = [
      ...systemPreambleFor(conv),
      ...memoryContextFor(),
      ...conv.messages.map(expandDocs),
      message("user", CONTINUE_NUDGE),
    ]
    setRetryNote("")
    setRuntimeError("")
    setLoading(true)
    const started = performance.now()
    let tokenCount = 0
    let firstTokenAt: number | null = null
    let text = target.content
    const buffer = createDeltaBuffer((chunk) => {
      text += chunk
      saveConversation({
        ...conv,
        messages: conv.messages.map((item) => item.id === messageId ? { ...item, content: text, stopped: true } : item),
        updatedAt: Date.now(),
      })
    })
    const controller = new AbortController()
    abortRef.current = controller
    let completed = false
    try {
      const result: StreamChatResult = await streamChat({
        baseUrl: state.settings.baseUrl,
        model,
        messages: requestMessages,
        temperature,
        maxTokens,
        enableThinking: thinking,
        cacheSlot: conv.cacheSlot,
        signal: controller.signal,
        onDelta: (delta) => {
          if (firstTokenAt === null) firstTokenAt = performance.now()
          tokenCount += 1
          setRuntimeError("")
          buffer.push(delta)
        },
      })
      completed = true
      const totalMs = performance.now() - started
      const tokensPerSec = totalMs > 100 && tokenCount > 0 ? Math.round((tokenCount / (totalMs / 1000)) * 10) / 10 : 0
      setMetrics({ kind: "chat", tokensPerSec, firstTokenMs: firstTokenAt !== null ? firstTokenAt - started : 0, totalMs, tokens: tokenCount })
    } catch (error) {
      if (!controller.signal.aborted) {
        setRuntimeError(
          statusOf(error) === null
            ? unreachableRuntimeMessage()
            : error instanceof Error ? error.message : "The continuation could not reach the local runtime.",
        )
      }
    } finally {
      buffer.flush()
      abortRef.current = null
      setLoading(false)
      setRetryNote("")
      if (completed && !controller.signal.aborted) {
        saveConversation({
          ...conv,
          messages: conv.messages.map((item) => {
            if (item.id !== messageId) return item
            const { stopped: _done, ...rest } = item
            return { ...rest, content: text }
          }),
          updatedAt: Date.now(),
        })
      }
    }
  }

  const editMessage = (conversationId: string, messageId: string) => {
    const conv = state.conversations.find((item) => item.id === conversationId)
    if (!conv) return
    const index = conv.messages.findIndex((item) => item.id === messageId)
    if (index === -1) return
    const target = conv.messages[index]
    const base: Conversation = { ...conv, messages: conv.messages.slice(0, index), updatedAt: Date.now() }
    saveConversation(base)
    setSelectedConversationId(conv.id)
    setDraft(target.content)
    setPendingImages(target.images || [])
    setPendingDocs(target.docs || [])
    window.setTimeout(() => messageRef.current?.focus(), 0)
  }

  const exportConversation = (conv: Conversation) => {
    const slug = conv.title.replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "conversation"
    downloadPdf(`syntara-${slug}.pdf`, {
      title: conv.title,
      meta: [
        `Model: ${conv.model}`,
        `Exported: ${new Date().toLocaleString()}`,
        conv.systemPrompt ? `System prompt: ${conv.systemPrompt.slice(0, 120)}${conv.systemPrompt.length > 120 ? "…" : ""}` : "",
      ].filter(Boolean),
      blocks: conv.messages.map((item) => ({
        heading: item.role === "user" ? "User" : "Assistant",
        body: [
          item.content,
          ...(item.images?.length ? [`(${item.images.length} attached image${item.images.length === 1 ? "" : "s"})`] : []),
          ...(item.docs?.length ? item.docs.map((doc) => `[Attached file: ${doc.name}${doc.size ? `, ${formatBytes(doc.size)}` : ""}]\n${doc.content}`) : []),
        ].filter(Boolean).join("\n\n"),
      })),
    })
  }

  /* Agent session export (redesign): PDF via the hand-rolled writer —
     one block per turn (task + the run's final answer/status). */
  const exportAgentSession = (session: AgentSession) => {
    const slug = session.title.replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "session"
    downloadPdf(`syntara-agent-${slug}.pdf`, {
      title: `Agent session — ${session.title}`,
      meta: [
        `Model: ${session.model}`,
        session.folderName ? `Project: ${session.folderName}` : "",
        `Exported: ${new Date().toLocaleString()}`,
      ].filter(Boolean),
      blocks: session.turns.map((turn, index) => {
        const done = [...turn.events].reverse().find((event) => event.type === "done")
        const modeLabel = AGENT_MODES.find((item) => item.id === turn.mode)?.label ?? turn.mode
        const lines = [`Mode: ${modeLabel}`, `Status: ${turn.status}`]
        if (done && done.type === "done") lines.push(`Steps: ${done.steps}`)
        if (done && done.text) lines.push("", done.text)
        return { heading: `Turn ${index + 1}: ${turn.task}`, body: lines.join("\n") }
      }),
    })
  }

  const attachImages = async (files: FileList | File[] | null) => {
    const images = Array.from(files || []).filter((file) => file.type.startsWith("image/"))
    if (!images.length) return
    const read = (file: File) => new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file)
    })
    try { const urls = await Promise.all(images.map(read)); setPendingImages((current) => [...current, ...urls]) } catch { setRuntimeError("Image import failed") }
  }

  const TEXT_DOC_EXTENSIONS = /\.(txt|md|markdown|csv|json|log|py|js|jsx|ts|tsx|html|htm|css|scss|yml|yaml|toml|ini|xml|sh|sql)$/i
  const MAX_DOC_BYTES = 262_144

  const isTextDocument = (file: File) => TEXT_DOC_EXTENSIONS.test(file.name) || file.type === "text/plain" || file.type.startsWith("text/")

  /* Universal attach: every file type is accepted. Text-like files up to
     256 KB are inlined verbatim; anything else (presentations, archives,
     apks, videos, oversized text) becomes an honest name/size metadata
     chip so the model knows the file exists without base64 token bloat. */
  const attachDocuments = async (files: File[]) => {
    const docs: Array<{ name: string; content: string; size?: number }> = []
    for (const file of files) {
      if (isTextDocument(file)) {
        if (file.size > MAX_DOC_BYTES) {
          docs.push({ name: file.name, content: `(file too large to inline: ${formatBytes(file.size)}; content omitted)`, size: file.size })
          continue
        }
        try { docs.push({ name: file.name, content: await file.text(), size: file.size }) } catch { setRuntimeError(`Could not read attachment "${file.name}".`) }
        continue
      }
      docs.push({ name: file.name, content: `(attached file: ${file.name} — ${formatBytes(file.size)}${file.type ? `, ${file.type}` : ""}; binary, content not inlined)`, size: file.size })
    }
    if (docs.length) setPendingDocs((current) => [...current, ...docs])
  }

  const handleAttach = (files: FileList | null) => {
    const list = Array.from(files || [])
    void attachImages(list.filter((file) => file.type.startsWith("image/")))
    void attachDocuments(list.filter((file) => !file.type.startsWith("image/")))
  }

  const createMemory = () => {
    const text = memoryDraft.trim()
    if (!text) return
    const now = Date.now()
    setState((current) => ({
      ...current,
      memories: [{ id: createId("mem"), content: text, category: "other", createdAt: now, updatedAt: now }, ...current.memories],
    }))
    setMemoryDraft("")
  }

  const updateMemory = () => {
    if (!selectedMemory || !memoryDraft.trim()) return
    setState((current) => ({ ...current, memories: current.memories.map((item) => item.id === selectedMemory.id ? { ...item, content: memoryDraft.trim(), updatedAt: Date.now() } : item) }))
    setSelectedMemory(null)
    setMemoryDraft("")
  }

  const removeMemory = (id: string) => setState((current) => ({ ...current, memories: current.memories.filter((item) => item.id !== id) }))

  const exportMemories = () => {
    const payload = {
      kind: "syntara-memory-export",
      schema: 1,
      exportedAt: new Date().toISOString(),
      memories: state.memories,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = `syntara-memories-${new Date().toISOString().slice(0, 10)}.json`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  const importMemories = async (files: FileList | null) => {
    const file = files?.[0]
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text()) as { memories?: Array<{ id: string; content: string; category?: MemoryItem["category"]; createdAt?: number; updatedAt?: number }> }
      if (!Array.isArray(parsed.memories) || !parsed.memories.every((item) => item && typeof item.id === "string" && typeof item.content === "string")) {
        throw new Error("Invalid memory export file")
      }
      const now = Date.now()
      const imported = parsed.memories.map((item) => ({ id: item.id, content: item.content, category: item.category ?? "other", createdAt: item.createdAt ?? now, updatedAt: item.updatedAt ?? now }))
      setState((current) => ({ ...current, memories: [...imported, ...current.memories] }))
      setMemorySearch("")
      setRuntimeError("")
    } catch (error) {
      setRuntimeError(error instanceof Error ? error.message : "Memory import failed")
    }
  }

  /* Settings → Agent: edits the first agent config (created on demand). */
  const updateAgentSystemPrompt = (value: string) => {
    setState((current) => {
      if (current.agents.length) {
        return {
          ...current,
          agents: current.agents.map((item, index) => (index === 0 ? { ...item, systemPrompt: value, updatedAt: Date.now() } : item)),
        }
      }
      const now = Date.now()
      return { ...current, agents: [{ id: createId("agent"), ...defaultAgent, systemPrompt: value, createdAt: now, updatedAt: now }] }
    })
  }

  /* --- agent session lifecycle (phase 3) ------------------------------- */

  const newAgentSession = () => {
    /* Flush the current transcript before switching so a last-second edit
       cannot be lost to the debounced save. */
    const current = activeSessionId ? agentSessions.find((item) => item.id === activeSessionId) : null
    if (current) {
      try { saveSession(current) } catch { /* trimmed retry inside the lib */ }
    }
    const session = createSession(effectiveModel || null, Date.now(), activeProject ? { id: activeProject.id, name: activeProject.name } : null)
    setAgentSessions((list) => [session, ...list])
    setActiveSessionId(session.id)
    setAgentPrompt("")
    setPreviewUrl(null)
    setAgentTodo([])
    setAgentPlan(null)
    setAgentQuestion(null)
    try { saveSession(session) } catch { /* quota — sidebar still shows it for this session */ }
  }

  const selectAgentSession = (id: string) => {
    if (id === activeSessionId) return
    const current = activeSessionId ? agentSessions.find((item) => item.id === activeSessionId) : null
    if (current) {
      try { saveSession(current) } catch { /* trimmed retry inside the lib */ }
    }
    setActiveSessionId(id)
    setPreviewUrl(null)
    setAgentTodo([])
    setAgentPlan(null)
    setAgentQuestion(null)
    try { setActiveStoredSession(id) } catch { /* pointer is cosmetic on quota */ }
  }

  const deleteAgentSession = (id: string) => {
    const target = agentSessions.find((item) => item.id === id)
    if (!target) return
    const ok = window.confirm(`Delete session "${target.title}"? Its transcript is removed from this browser; files on disk are untouched.`)
    if (!ok) return
    setAgentSessions((list) => list.filter((item) => item.id !== id))
    try {
      const manifest = deleteStoredSession(id)
      if (activeSessionId === id) setActiveSessionId(manifest.activeId)
    } catch {
      if (activeSessionId === id) setActiveSessionId(null)
    }
  }

  /* Streamed loop events land on the session's active turn. */
  const pushTurnEvent = (sessionId: string, turnId: string, event: AgentEvent) => {
    setAgentSessions((list) =>
      list.map((session) =>
        session.id === sessionId
          ? {
              ...session,
              updatedAt: Date.now(),
              turns: session.turns.map((turn) => (turn.id === turnId ? { ...turn, events: [...turn.events, event] } : turn)),
            }
          : session,
      ),
    )
  }

  const finishTurn = (sessionId: string, turnId: string, status: AgentTurn["status"]) => {
    setAgentSessions((list) =>
      list.map((session) =>
        session.id === sessionId
          ? {
              ...session,
              updatedAt: Date.now(),
              turns: session.turns.map((turn) => (turn.id === turnId ? { ...turn, status } : turn)),
            }
          : session,
      ),
    )
  }

  /* One resolver per pending permission prompt: the loop's askPermission
     promise resolves only when the user picks Deny / Allow once / Always. */
  const settlePermission = (decision: PermissionDecision) => {
    permissionResolver.current?.(decision)
    permissionResolver.current = null
    setPermissionAsk(null)
  }

  /* Folder for the agent project (desktop shell only): reuses an existing
     project when the same folder is chosen twice. */
  const pickAgentFolder = async () => {
    if (!qdmAvailable()) return
    try {
      const picked = await pickQdmFolder()
      if (!picked) return
      const name = picked.split(/[\\/]/).filter(Boolean).pop() || picked
      setState((current) => {
        const existing = current.projects.find((item) => item.rootPath === picked)
        if (existing) return { ...current, settings: { ...current.settings, selectedProjectId: existing.id } }
        const now = Date.now()
        const project: ProjectItem = {
          id: createId("project"),
          name,
          description: "",
          rootPath: picked,
          memoryIds: [],
          createdAt: now,
          updatedAt: now,
        }
        return { ...current, projects: [project, ...current.projects], settings: { ...current.settings, selectedProjectId: project.id } }
      })
    } catch {
      /* Dialog dismissed — keep the current project untouched. */
    }
  }

  const revokeGrant = (tool: string) => {
    if (!activeProject) return
    setState((current) => ({
      ...current,
      projects: current.projects.map((item) =>
        item.id === activeProject.id
          ? { ...item, permissions: (item.permissions ?? []).filter((granted) => granted !== tool), updatedAt: Date.now() }
          : item,
      ),
    }))
  }

  const stopAgent = () => {
    abortRef.current?.abort()
    settlePermission("deny")
  }

  /* Phase 5: tail the local host log into the Settings panel. Failures land
     in the shared runtime-error strip rather than fake log lines. */
  const loadHostLog = async () => {
    setHostLogBusy(true)
    try {
      setHostLog(await hostLogs(200))
    } catch (error) {
      setRuntimeError(error instanceof Error ? error.message : "The host log could not be read.")
    } finally {
      setHostLogBusy(false)
    }
  }

  const openStarterHub = () => {
    updateSettings({ starterSuggestionSeen: true })
    setView("models")
  }

  const dismissStarter = () => updateSettings({ starterSuggestionSeen: true })

  const runAgent = async (override?: { text?: string; mode?: AgentMode }) => {
    const text = (override?.text ?? agentPrompt).trim()
    const mode = override?.mode ?? agentMode
    const model = effectiveModel
    if (!text || agentBusy) return
    if (!model) {
      setRuntimeError("Choose a model before running the agent.")
      return
    }
    const root = activeProject?.rootPath ?? null
    const policy = modePolicy(mode)
    if (policy.tools !== "none" && agentToolsAvailable() && !root) {
      setRuntimeError("Choose a project folder for the agent before running it.")
      return
    }
    /* Attachments ride along as clearly-marked context blocks in the task,
       so a regenerated turn keeps the same context as the original. */
    const docBlock = pendingDocs.map((doc) => `\n\n--- attachment: ${doc.name} ---\n${doc.content}`).join("")
    const task = text + docBlock
    const now = Date.now()
    const turn = createTurn(task, mode, now)

    /* A turn belongs to a session: reuse the active one, or start the
       first session lazily so an empty sidebar is never a dead end. */
    const existing = activeSessionId ? agentSessions.find((session) => session.id === activeSessionId) : undefined
    const firstTurn = !existing || existing.turns.length === 0
    const session = existing ?? createSession(model, now, activeProject ? { id: activeProject.id, name: activeProject.name } : null)
    /* Follow-up memory: every earlier turn of this session becomes the
       seeded history of the next run (task + final answer only — tool
       rounds are per-turn working memory). It is folded to the same
       auto-compact budget chat uses BEFORE the run starts, so a long
       session opens under the limit instead of failing the first call. */
    const priorTurns = compactSessionHistory(sessionHistoryTurns(session.turns), modelContextLimit)
    if (priorTurns.droppedTurns > 0) setLastCompactedAt(Date.now())
    const patched: AgentSession = {
      ...session,
      title: session.turns.length ? session.title : titleFromTask(task),
      model,
      updatedAt: now,
      turns: [...session.turns, turn],
    }
    setAgentSessions((list) => (existing ? list.map((item) => (item.id === patched.id ? patched : item)) : [patched, ...list]))
    setActiveSessionId(patched.id)
    setAgentPrompt("")
    setPendingDocs([])
    setAgentPlan(null)
    setAgentBusy(true)

    /* Mode decides the tool surface before the permission gate: chat and
       explain bind nothing, plan binds reads (incl. gated web_fetch),
       build/debug get the full gated set. Browser sessions stay
       planning-only. */
    const tools = agentToolsForMode(policy, {
      available: agentToolsAvailable() && !!root,
      hasProject: !!root,
    })

    const started = performance.now()
    const controller = new AbortController()
    abortRef.current = controller
    const sessionGrants = new Set<string>()
    const agent = state.agents[0]
    const basePrompt = agent?.systemPrompt || defaultAgent.systemPrompt
    /* Mode × effort: the base agent prompt stays intact and each level adds
       its own instruction, so every pair gets a distinct composite. The
       file-block hint teaches the model how to hand back downloads. */
    const composedPrompt = `${basePrompt}\n\n${policy.prompt}\n\n${effort.prompt}\n\n${FILE_BLOCK_HINT}`
    /* Tracks whether submit_plan already produced the plan dock content,
       so the plan-mode text fallback only runs when it did not. */
    let planSubmitted = false
    try {
      const result = await runAgentLoop({
        baseUrl: state.settings.baseUrl,
        model,
        systemPrompt: composedPrompt,
        task,
        history: priorTurns.messages,
        tools,
        executor: createAgentExecutor(root, {
          baseUrl: state.settings.baseUrl,
          onTodo: setAgentTodo,
          onServerUrl: setPreviewUrl,
          runSubagent: async (subTask, signal) => {
            pushTurnEvent(patched.id, turn.id, { type: "subagent_start", task: subTask })
            const sub = await runAgentLoop({
              baseUrl: state.settings.baseUrl,
              model,
              systemPrompt: [
                basePrompt,
                "",
                "You are a focused research sub-agent of a larger coding agent.",
                "You have read-only tools (fs_read, fs_list, web_fetch).",
                "Complete the assigned task and reply with a concise, factual report.",
              ].join("\n"),
              task: subTask,
              tools: AGENT_TOOL_SPECS.filter((tool) => SUBAGENT_TOOL_NAMES.includes(tool.spec.function.name)),
              executor: createAgentExecutor(root, { baseUrl: state.settings.baseUrl }),
              /* The parent turn is already under user consent, and a nested
                 permission modal would collide with the parent's resolver,
                 so web_fetch auto-allows once inside the sub-agent while
                 any unexpected gated call is denied. */
              askPermission: async (tool) => (tool === "web_fetch" ? "once" : "deny"),
              projectId: activeProject?.id ?? null,
              sessionGrants: new Set<string>(),
              grantStore,
              signal,
              onEvent: () => undefined,
              maxSteps: 6,
              maxTokens,
            })
            const ok = sub.status === "done"
            const summary = ok
              ? (sub.text ?? "(the sub-agent returned no report)").slice(0, 200)
              : sub.reason || sub.status
            pushTurnEvent(patched.id, turn.id, { type: "subagent_end", ok, summary })
            if (ok) {
              return { ok: true, output: sub.text ?? "(the sub-agent returned no report)" }
            }
            return { ok: false, output: `sub-agent stopped (${summary})` }
          },
          onPlan: (items) => {
            planSubmitted = true
            setAgentPlan({ text: items.map((item, index) => `${index + 1}. ${item}`).join("\n") })
          },
          askUser: (question, options) =>
            withAskDeadline(new Promise<string>((resolve) => {
              questionResolver.current = resolve
              setAgentQuestion({ text: question, options: options ?? [] })
            }), () => {
              questionResolver.current = null
              setAgentQuestion(null)
              return "(no answer: the question timed out)"
            }),
          onEvent: (event) => pushTurnEvent(patched.id, turn.id, event),
          previewOpen: async (url) => {
            const target = url || previewUrlRef.current
            if (!target) {
              return { ok: false, output: "no local dev-server URL is known yet — start one with proc_run first" }
            }
            const check = validateLocalPreviewUrl(target)
            if (!check.ok) return { ok: false, output: check.reason }
            setPreviewUrl(check.url)
            return { ok: true, output: `preview opened at ${check.url}` }
          },
          previewReload: async () => {
            if (!previewUrlRef.current) return { ok: false, output: "no preview is open" }
            setPreviewNonce((value) => value + 1)
            return { ok: true, output: `preview reloaded (${previewUrlRef.current})` }
          },
          readConsole: async () => {
            const lines = getConsoleLines()
            if (!lines.length) {
              return {
                ok: true,
                output:
                  "(the Syntara window console is empty)\n[scope: this window only — preview page console lines are not captured in this build]",
              }
            }
            return { ok: true, output: lines.slice(-60).join("\n") }
          },
        }),
        askPermission: (tool, args) => {
          /* Approval mode: "auto" answers every gated call without a dialog
             so an engaged run never stalls; repeated asks in "ask" mode
             surface the one-time nudge that offers it. */
          if (state.settings.agentApprovalMode === "auto") return Promise.resolve<PermissionDecision>("once")
          permissionAskCount.current += 1
          if (permissionAskCount.current >= 3 && !state.settings.approvalNudgeSeen) setApprovalNudgeOpen(true)
          return withAskDeadline(new Promise<PermissionDecision>((resolve) => {
            permissionResolver.current = resolve
            setPermissionAsk({ tool, args })
          }), () => {
            permissionResolver.current = null
            setPermissionAsk(null)
            return "deny"
          })
        },
        projectId: activeProject?.id ?? null,
        sessionGrants,
        grantStore,
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === "compacted") setLastCompactedAt(Date.now())
          pushTurnEvent(patched.id, turn.id, event)
        },
        maxSteps: agentMaxSteps,
        temperature: effort.temperature,
        maxTokens,
      })
      const totalMs = performance.now() - started
      const tokens = result.usage?.completion_tokens ?? 0
      const tokensPerSec = totalMs > 100 && tokens > 0 ? Math.round((tokens / (totalMs / 1000)) * 10) / 10 : 0
      setMetrics({ kind: "agent", tokensPerSec, firstTokenMs: 0, totalMs, tokens })
      finishTurn(patched.id, turn.id, result.status === "done" ? "done" : result.status === "interrupted" ? "stopped" : "error")
      /* Plan-mode fallback: a numbered answer becomes a reviewable plan
         when the model never called submit_plan. */
      if (mode === "plan" && result.status === "done" && result.text && !planSubmitted) {
        const items = parsePlanItems(result.text)
        if (items.length) setAgentPlan({ text: items.join("\n") })
      }
      if (result.status === "done") {
        /* First-run naming is best-effort; every finished run may leave one
           short project memory when memory is enabled. */
        if (firstTurn) void nameSessionLater(patched.id, task, model)
        rememberAgentRun(root, task, result.text)
      }
    } catch (error) {
      /* The loop feeds expected failures back as events; reaching this
         branch means something unexpected broke in the wiring itself. */
      pushTurnEvent(patched.id, turn.id, { type: "error", message: error instanceof Error ? error.message : "The agent run failed." })
      finishTurn(patched.id, turn.id, "error")
    } finally {
      if (permissionResolver.current) settlePermission("deny")
      if (questionResolver.current) {
        questionResolver.current("(the run stopped before the question was answered)")
        questionResolver.current = null
        setAgentQuestion(null)
      }
      abortRef.current = null
      setAgentBusy(false)
      /* Runs can commit (proc_run git …) — re-read the branch so the chip
         reflects what the agent actually did. */
      if (root) void readGitBranch(root).then(setGitBranch)
    }
  }

  /* Question dock: resolves the parked ask_user tool call. */
  const answerQuestion = (answer: string) => {
    questionResolver.current?.(answer)
    questionResolver.current = null
    setAgentQuestion(null)
  }

  /* Plan dock: approving clears the review, switches the default mode to
     Build and runs the edited plan as a fresh task. */
  const approvePlan = () => {
    const planText = agentPlan?.text.trim()
    if (!planText || agentBusy) return
    setAgentPlan(null)
    updateSettings({ agentDefaultMode: "build" })
    void runAgent({ text: `Execute this approved plan:\n\n${planText}`, mode: "build" })
  }
  const dismissPlan = () => setAgentPlan(null)
  const editPlanText = (text: string) => setAgentPlan({ text })

  /* Model-assisted session naming (phase 4): one cheap call after the
     first finished run; failures keep the deterministic task-line title. */
  const nameSessionLater = async (sessionId: string, task: string, model: string) => {
    const title = await suggestSessionTitle({ baseUrl: state.settings.baseUrl, model, task })
    if (!title) return
    setAgentSessions((list) =>
      list.map((session) => (session.id === sessionId ? { ...session, title, updatedAt: Date.now() } : session)),
    )
  }

  /* Per-project memory wiring (phase 3): one short summary memory per
     finished run, linked from ProjectItem.memoryIds; duplicates collapse. */
  const rememberAgentRun = (root: string | null, task: string, summary: string | null) => {
    if (!root || !state.settings.memoryEnabled || !summary?.trim()) return
    const project = activeProject
    if (!project) return
    const short = summary.trim().replace(/\s+/g, " ").slice(0, 240)
    const content = `${project.name}: ${titleFromTask(task)} → ${short}`
    setState((current) => {
      if (current.memories.some((memory) => memory.content === content)) return current
      const now = Date.now()
      const id = createId("memory")
      return {
        ...current,
        memories: [{ id, content, category: "project", createdAt: now, updatedAt: now }, ...current.memories],
        projects: current.projects.map((item) =>
          item.id === project.id ? { ...item, memoryIds: [id, ...(item.memoryIds ?? [])], updatedAt: now } : item,
        ),
      }
    })
  }

  const patchDownload = (id: string, partial: Partial<DownloadTask>) => {
    setState((current) => ({
      ...current,
      downloads: current.downloads.map((item) => item.id === id ? { ...item, ...partial, updatedAt: Date.now() } : item),
    }))
  }

  /* Engine events can arrive for rows this session never created (records
     restored from disk, rows already trashed); those must not resurrect. */
  const patchDownloadIfPresent = (id: string, partial: Partial<DownloadTask>) => {
    setState((current) => current.downloads.some((item) => item.id === id)
      ? { ...current, downloads: current.downloads.map((item) => item.id === id ? { ...item, ...partial, updatedAt: Date.now() } : item) }
      : current)
  }

  const dropDownload = (id: string) => {
    const current = downloadControls.current.get(id)
    downloadControls.current.delete(id)
    current?.cancel()
    if (nativeDownloadIds.current.has(id)) {
      nativeDownloadIds.current.delete(id)
      /* deleteFile=false keeps completed files on disk; the engine cancels any
         running transfer itself and purges only its segment records. */
      void removeQdmDownload(id, false).catch(() => {})
    } else if (pendingStarts.current.has(id)) {
      earlyIntent.current.set(id, "delete")
    }
    setState((currentState) => ({ ...currentState, downloads: currentState.downloads.filter((item) => item.id !== id) }))
  }

  /* Model Hub installs pass through here once per batch: a model Syntara
     already finished downloading asks for confirmation, and every
     shard queued after an approval reuses that answer. */
  const guardRedownload = (modelId: string, name: string): Promise<boolean> => {
    if (!state.downloadedModels[modelId] || redownloadApproved.current.has(modelId)) return Promise.resolve(true)
    if (redownloadPending.current) return redownloadPending.current
    redownloadPending.current = new Promise<boolean>((resolve) => {
      redownloadResolver.current = resolve
      setRedownload({ modelId, name })
    })
    return redownloadPending.current
  }

  const settleRedownload = (approved: boolean) => {
    const target = redownload
    if (approved && target) redownloadApproved.current.add(target.modelId)
    const resolve = redownloadResolver.current
    redownloadResolver.current = null
    redownloadPending.current = null
    setRedownload(null)
    resolve?.(approved)
  }

  /* Recorded the moment a transfer finishes, so the memory survives trashing
     the download row and can warn before a duplicate pull. */
  const markDownloaded = (modelId: string, name: string, bytes?: number) => {
    if (!modelId) return
    setState((current) => ({
      ...current,
      downloadedModels: { ...current.downloadedModels, [modelId]: { name, at: Date.now(), ...(bytes ? { bytes } : {}) } },
    }))
  }

  /* Every download funnels through here: callers pass a URL they read from
     catalog data, so no view ever has to render a direct download link. The
     save name comes from the caller (repo-prefixed) or the URL itself. */
  const startUrlDownload = async (modelId: string, name: string, url: string, filename?: string) => {
    if (!url) return
    const id = createId("dl")
    pendingStarts.current.add(id)
    const fromUrl = decodeURIComponent((url.split("/").pop() || "model.bin").split("?")[0]) || "model.bin"
    const file = filename || fromUrl

    /* Desktop shell: hand the transfer to the native engine. A temp row shows
       immediately; its id is swapped for the engine's id once add resolves,
       and engine events only ever patch rows — never insert them. */
    if (qdmAvailable()) {
      setState((current) => ({
        ...current,
        downloads: [{ id, modelId, name, url, state: "queued" as const, progress: 0, receivedBytes: 0, createdAt: Date.now(), updatedAt: Date.now() }, ...current.downloads],
      }))
      try {
        const item = await addQdmDownload({ url, fileName: file, savePath: storageDirRef.current || undefined, autoStart: true })
        nativeDownloadIds.current.add(item.id)
        patchDownload(id, { id: item.id, state: qdmStatusToTaskState(item.status), receivedBytes: item.downloaded, totalBytes: item.fileSize > 0 ? item.fileSize : undefined })
        pendingStarts.current.delete(id)
        const intent = earlyIntent.current.get(id)
        earlyIntent.current.delete(id)
        /* Cancel keeps the stopped record as struck-through history; Delete
           purges it so the row cannot resurrect from the engine on reboot. */
        if (intent === "cancel") void cancelQdmDownload(item.id).catch(() => {})
        else if (intent === "delete") void removeQdmDownload(item.id, false).catch(() => {})
      } catch (error) {
        pendingStarts.current.delete(id)
        if (earlyIntent.current.delete(id)) return
        patchDownload(id, { state: "error", error: error instanceof Error ? error.message : friendlyQdmError(String(error)) })
      }
      return
    }
    setState((current) => ({
      ...current,
      downloads: [{ id, modelId, name, url, state: "downloading" as const, progress: 0, receivedBytes: 0, createdAt: Date.now(), updatedAt: Date.now() }, ...current.downloads],
    }))
    try {
      let lastSampleAt = Date.now()
      let lastSampleBytes = 0
      const control = await createStreamedDownload(url, file, {
        onProgress: (received, total) => {
          const now = Date.now()
          const dt = now - lastSampleAt
          let speed: number | undefined
          let eta: number | undefined
          if (dt > 0 && received >= lastSampleBytes && received > 0) {
            speed = ((received - lastSampleBytes) * 1000) / dt
            lastSampleAt = now
            lastSampleBytes = received
          }
          if (speed && total && received < total && speed > 0) eta = ((total - received) / speed) * 1000
          patchDownload(id, { receivedBytes: received, totalBytes: total ?? undefined, progress: total ? Math.min(100, Math.round((received / total) * 100)) : 0, speedBps: speed, etaMs: eta })
        },
        onState: (state, note) => {
          if (state === "downloading") patchDownload(id, { state: "downloading", error: undefined })
          else if (state === "paused") patchDownload(id, { state: "paused", speedBps: undefined, etaMs: undefined })
          else if (state === "restarting") patchDownload(id, { receivedBytes: 0, progress: 0 })
          else if (state === "complete") { patchDownload(id, { state: "complete", progress: 100, error: undefined, speedBps: undefined, etaMs: undefined, fileMissing: undefined }); markDownloaded(modelId, name); downloadControls.current.delete(id) }
          else if (state === "error") { patchDownload(id, { state: "error", error: note, speedBps: undefined, etaMs: undefined }); downloadControls.current.delete(id) }
          /* Cancelled rows stay in the list; only the trash removes them. */
          else if (state === "cancelled") { patchDownload(id, { state: "cancelled", speedBps: undefined, etaMs: undefined, error: undefined }); downloadControls.current.delete(id) }
        },
      })
      pendingStarts.current.delete(id)
      if (!control) {
        if (earlyIntent.current.delete(id)) return
        patchDownload(id, { state: "error", error: "No file location was chosen, so nothing was downloaded." })
        return
      }
      downloadControls.current.set(id, control)
      const intent = earlyIntent.current.get(id)
      earlyIntent.current.delete(id)
      if (intent) control.cancel()
    } catch (error) {
      pendingStarts.current.delete(id)
      if (earlyIntent.current.delete(id)) return
      patchDownload(id, { state: "error", error: error instanceof Error ? error.message : "Could not start the download." })
    }
  }

  /* Live Hugging Face install: the repository is not in the generated
     catalog, so the download is keyed by a synthetic "hf:<repo>" model id.
     The file lands in the same storage directory, which is what the
     Installed tab reads, so it is usable as soon as the transfer completes. */
  const installHfModel = (repo: string, file: string) => {
    if (!isSafeRepoId(repo) || !isSafeFileName(file)) return
    const name = `${repo} · ${file.split("/").pop()}`
    const filename = `${repo.replace(/\//g, "_")}_${file.split("/").pop()}`
    void startUrlDownload(`hf:${repo}`, name, hfResolveUrl(repo, file), filename)
  }

  /* Card Install: a family with exactly one downloadable checkpoint queues all
     of its files in one click and shows live progress right on the card; larger
     families open the family page so the user picks a checkpoint instead of
     pulling every variant in the catalog. Families without catalog data keep
     the legacy direct-URL download. */
  const startDownload = async (model: ModelMeta) => {
    if (!(await guardRedownload(model.id, model.name))) return
    if (!modelCatalog[model.id]?.length) {
      void startUrlDownload(model.id, model.name, model.downloadUrl || model.sourceUrl)
      return
    }
    const checkpoints = downloadableCheckpoints(model.id)
    if (checkpoints.length !== 1) { openFamily(model.id); return }
    const [checkpoint] = checkpoints
    checkpoint.files.forEach((file) => {
      const { name, filename } = catalogFileTarget(checkpoint, file)
      void startUrlDownload(model.id, name, file.url, filename)
    })
  }

  const pauseDownload = (id: string) => {
    const control = downloadControls.current.get(id)
    if (control) { control.pause(); return }
    /* Native rows get their state back from `download:paused`. */
    if (nativeDownloadIds.current.has(id)) void pauseQdmDownload(id).catch(() => {})
  }
  const resumeDownload = (id: string) => {
    const control = downloadControls.current.get(id)
    if (control) { control.resume(); return }
    if (nativeDownloadIds.current.has(id)) void resumeQdmDownload(id).catch(() => {})
  }
  /* Cancel stops the transfer but keeps the row in the list (struck through);
     only Delete (dropDownload) removes it. Browser rows confirm through the
     `cancelled` state event, engine rows through `download:cancelled`. */
  const cancelDownload = (id: string) => {
    const control = downloadControls.current.get(id)
    if (control) {
      control.cancel()
      patchDownload(id, { state: "cancelled", speedBps: undefined, etaMs: undefined, error: undefined })
      return
    }
    if (nativeDownloadIds.current.has(id)) {
      void cancelQdmDownload(id)
        .then(() => patchDownloadIfPresent(id, { state: "cancelled", speedBps: undefined, etaMs: undefined, error: undefined }))
        .catch(() => patchDownloadIfPresent(id, { state: "error", error: "Could not cancel the download; try again.", speedBps: undefined, etaMs: undefined }))
      return
    }
    /* Cancel arrived before the transfer did: mark the row now and abort the
       controller (or engine record) as soon as it materialises. */
    if (pendingStarts.current.has(id)) earlyIntent.current.set(id, "cancel")
    patchDownload(id, { state: "cancelled", speedBps: undefined, etaMs: undefined, error: undefined })
  }

  /* Downloads-toolbar bulk actions. The pause/resume button auto-toggles: it
     pauses everything running while anything runs, otherwise resumes
     everything paused. Cancel keeps rows, delete removes them. */
  const activeDownloadRows = state.downloads.filter((task) => task.state === "downloading" || task.state === "queued")
  const pausedDownloadRows = state.downloads.filter((task) => task.state === "paused")
  const cancellableDownloadRows = state.downloads.filter((task) => task.state === "downloading" || task.state === "queued" || task.state === "paused")
  const pauseAllDownloads = () => activeDownloadRows.forEach((task) => pauseDownload(task.id))
  const resumeAllDownloads = () => pausedDownloadRows.forEach((task) => resumeDownload(task.id))
  const cancelAllDownloads = () => cancellableDownloadRows.forEach((task) => cancelDownload(task.id))
  const deleteAllDownloads = () => [...state.downloads].forEach((task) => dropDownload(task.id))

  const changeStorageDir = async () => {
    if (!qdmAvailable()) return
    try {
      const picked = await pickQdmFolder()
      if (!picked) return
      const config = await setQdmConfig({ downloadDir: picked })
      storageDirRef.current = config.downloadDir
      setStorageDir(config.downloadDir)
      /* The Installed tab must follow the folder it points at. */
      await refreshInstalledFiles()
    } catch { /* dialog dismissed or engine unavailable */ }
  }

  /* Desktop drag-drop: inside the shell, OLE drops are intercepted before
     the page ever sees them, so the Models view's HTML5 handlers never
     fire there - real paths only arrive through these window events. A
     dropped model file stages the same copy/move confirmation the native
     dialog opens, so nothing is copied or moved without the user. */
  useEffect(() => {
    if (!qdmAvailable()) return
    let dispose = () => {}
    const modelFile = /\.(gguf|safetensors|ggml|bin|pt|pth|ckpt|onnx)$/i
    void Promise.all([
      listen("tauri://drag-enter", () => setDragging(true)),
      listen("tauri://drag-leave", () => setDragging(false)),
      listen<{ paths: string[] }>("tauri://drag-drop", (event) => {
        setDragging(false)
        const path = event.payload.paths.find((candidate) => modelFile.test(candidate))
        if (!path) return
        setConnectError("")
        setConnectResult(null)
        setConnectMode("copy")
        setConnectPick(path)
      }),
    ])
      .then((unlisten) => { dispose = () => unlisten.forEach((fn) => fn()) })
      .catch(() => { /* shell without the event bridge - HTML5 handlers still cover the browser */ })
    return () => dispose()
  }, [])

  const installImportedModel = (files: FileList | null) => {
    const file = files?.[0]
    if (!file) return
    /* The desktop shell's HTML file picker never exposes the on-disk path
       on the File object, and a bare file name can be neither inspected
       nor loaded - open the native dialog instead so the import lands with
       its real path (the same flow as "Connect existing model"). A plain
       browser keeps the bare-name row; it is display-only there. */
    const nativePath = (file as File & { path?: string }).path
    if (qdmAvailable() && !nativePath) {
      void pickExistingModel()
      return
    }
    const now = Date.now()
    const id = createId("import")
    const model: ModelMeta = {
      id,
      name: file.name,
      provider: "Imported locally",
      architecture: "Auto-detect at runtime",
      parameters: "Unknown until inspected",
      formats: [file.name.endsWith(".gguf") ? "GGUF" : file.name.endsWith(".safetensors") ? "Safetensors" : "Detected on import"],
      quantizations: ["Automatic inspection"],
      capabilities: ["Compatibility analysis pending"],
      context: "Unknown",
      sourceUrl: "local://import",
      recommendedRam: "Analyze locally",
      recommendedVram: "Analyze locally",
      disk: formatBytes(file.size),
      status: "installed",
      localPath: nativePath || file.name,
      installedAt: now,
    }
    setState((current) => ({ ...current, models: [model, ...current.models] }))
    /* Land on the hub only when the import came from another view — an
       import dropped on a Models tab keeps that tab open. */
    if (view !== "models") setView("models")
  }

  /* Connect a model file that already lives on this disk. The original
     stays where it is unless the user asks for a move, and even then the
     shell only removes it after the copy into the model folder has been
     verified - an interrupted import must never cost the model. */
  const pickExistingModel = async () => {
    if (!qdmAvailable()) return
    try {
      const path = await dialogSelectModelFile()
      if (!path) return
      setConnectError("")
      setConnectResult(null)
      setConnectMode("copy")
      setConnectPick(path)
    } catch (error) {
      setRuntimeError(error instanceof Error ? error.message : "The file picker could not be opened.")
    }
  }

  const runConnectModel = async () => {
    if (!connectPick || connectBusy) return
    setConnectBusy(true)
    setConnectError("")
    try {
      const result = await libraryImport(connectPick, connectMode)
      const name = result.path.split(/[\\/]/).pop() || result.path
      const model: ModelMeta = {
        id: createId("import"),
        name,
        provider: "Imported locally",
        architecture: "Auto-detect at runtime",
        parameters: "Unknown until inspected",
        formats: [name.endsWith(".gguf") ? "GGUF" : name.endsWith(".safetensors") ? "Safetensors" : "Detected on import"],
        quantizations: ["Automatic inspection"],
        capabilities: ["Compatibility analysis pending"],
        context: "Unknown",
        sourceUrl: "local://import",
        recommendedRam: "Analyze locally",
        recommendedVram: "Analyze locally",
        disk: formatBytes(result.bytes),
        status: "installed",
        localPath: result.path,
        installedAt: Date.now(),
      }
      setState((current) => ({ ...current, models: [metaFromInspect(model, result.inspect), ...current.models] }))
      setConnectResult(result)
      await refreshInstalledFiles()
      if (view !== "models") setView("models")
    } catch (error) {
      setConnectError(error instanceof Error ? error.message : String(error))
    } finally {
      setConnectBusy(false)
    }
  }

  const detachModel = (id: string) => {
    setState((current) => ({ ...current, models: current.models.map((item) => item.id === id ? { ...item, status: "detached" } : item) }))
  }

  const deleteModel = (id: string) => {
    setState((current) => ({
      ...current,
      models: current.models.filter((item) => item.id !== id),
      settings: current.settings.model === id ? { ...current.settings, model: "" } : current.settings,
    }))
  }

  const exportBackup = () => {
    const backup = makeBackup(state)
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = `syntara-${new Date().toISOString().slice(0, 10)}.syntara-backup`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  const importBackup = async (files: FileList | null) => {
    const file = files?.[0]
    if (!file) return
    try {
      const restored = await restoreBackup(file)
      setState(restored)
      setRuntimeError("")
    } catch (error) {
      setRuntimeError(error instanceof Error ? error.message : "Backup restore failed")
    }
  }

  const copy = async (text: string, key: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(key); window.setTimeout(() => setCopied(null), 1200) } catch {}
  }

  const runtimeStatus = loadingModel ? loadingModel.phase : connected ? "Running locally" : "Not connected"

  return (
    <div className={cn("syntara-shell", "nav-collapsed", navOverlayOpen && "nav-overlay-open")}>
      {/* Startup splash (desktop only, decorative, dismisses itself). */}
      {!splashDone && !state.settings.reducedMotion ? (
        <StartupSplash onDone={() => setSplashDone(true)} />
      ) : null}
      {/* Nav overlay backdrop: clicking outside the floating menu closes it.
          The in-grid sidebar stays the 92px rail — only the floating copy is
          expanded (see the .nav-overlay-open rules in index.css). */}
      {navOverlayOpen ? <div className="nav-overlay-backdrop" onMouseDown={() => setNavOverlayOpen(false)} /> : null}
      <aside className="syntara-sidebar">
        <div className="brand-lockup">
          <img src="/syntara-logo.png" alt="Syntara" className="brand-mark" />
          <div className="brand-text"><div className="brand-name">Syntara</div><div className="brand-by">By NDe</div></div>
          <button className="icon-btn nav-collapse-btn" onClick={toggleNavSidebar} title={navOverlayOpen ? "Close menu" : "Open menu"} aria-label={navOverlayOpen ? "Close menu" : "Open menu"} aria-expanded={navOverlayOpen}>
            <PanelLeft size={15} />
          </button>
        </div>

        {/* Phase 3: one Chat|Agent segmented switch where the workspace
            switcher used to sit. Switching is a hash navigation like every
            other view change, so nothing reloads and each mode keeps its own
            history (conversations vs. run log) in App state. */}
        <div className="mode-toggle" role="tablist" aria-label="Work mode" onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
          event.preventDefault()
          const dir = event.key === "ArrowRight" ? 1 : -1
          const current = MODE_VIEWS.findIndex((id) => id === view)
          const next = MODE_VIEWS[(current + dir + MODE_VIEWS.length) % MODE_VIEWS.length]
          setView(next)
          closeNavOverlay()
          document.getElementById(`mode-tab-${next}`)?.focus()
        }}>
          {MODE_VIEWS.map((id) => (
            <button key={id} id={`mode-tab-${id}`} type="button" role="tab"
              aria-selected={view === id} tabIndex={view === id ? 0 : -1}
              className={cn("mode-btn", view === id && "active")} onClick={() => { setView(id); closeNavOverlay() }}>
              {VIEW_LABELS[id]}
            </button>
          ))}
        </div>

        {/* Redesign: the big "New chat" button is gone — a "+" sits next to
            the history toggle, matching agent mode's sessions rail. */}
        <div className="nav-section">
          <div className="nav-label">Menu</div>
          {NAV.map(({ id, icon: Icon }) => (
            <button key={id} className={cn("nav-item", view === id && "active")} onClick={() => { setView(id); closeNavOverlay() }}>
              <Icon size={16} /> <span>{VIEW_LABELS[id]}</span>
              {id === "downloads" && state.downloads.some((item) => item.state === "downloading") ? <span className="nav-dot" /> : null}
            </button>
          ))}
        </div>

        <div className="sidebar-bottom">
          {updateBadge ? <div className="update-badge-collapsed">{updateBadge}</div> : null}
          <button className="runtime-chip" onClick={() => setView("developer")} title="Open runtime controls" aria-label="Open runtime controls">
            <span className={cn("status-light", connected && "on")} />
            <div><strong>{runtimeStatus}</strong><small>localhost only by default</small></div>
          </button>
          <div className="sidebar-mini-actions">
            <button onClick={() => updateSettings({ theme: state.settings.theme === "dark" ? "light" : "dark" })} title={state.settings.theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} aria-label={state.settings.theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}>
              {state.settings.theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
            </button>
            {updateBadge}
            <button onClick={() => setView("settings")} title="Settings" aria-label="Settings"><Settings2 size={15} /></button>
          </div>
        </div>
      </aside>

      <main className="syntara-main">
        <header className="topbar">
          <div className="topbar-left">
            <div>
              <span className="eyebrow">{VIEW_LABELS[view]}</span>
              <div className="runtime-inline"><span className={cn("status-light", connected && "on")} /> {selectedModel || "No model selected"}</div>
            </div>
          </div>
          <div className="topbar-actions">
            <ContextMeter usage={topbarUsage} autoCompactAt={AUTO_COMPACT_PERCENT} lastCompactedAt={lastCompactedAt} />
            {gitBranch ? (
              <span className="git-chip" title={`Git branch: ${gitBranch}`}>
                <GitBranch size={13} /> {gitBranch}
              </span>
            ) : null}
            <button className="ghost-btn" onClick={connect} disabled={connecting}><RefreshCw className={connecting ? "spin" : ""} size={15} /> {connecting ? "Connecting" : "Connect runtime"}</button>
            <button className="icon-btn" onClick={() => setView("settings")} title="Settings" aria-label="Settings"><Settings2 size={17} /></button>
          </div>
        </header>

        {runtimeError && <div className="error-strip"><span><CircleHelp size={15} /> {runtimeError}</span><button onClick={() => setRuntimeError("")}><X size={14} /></button></div>}
        {retryNote && !runtimeError ? <div className="info-strip" role="status"><span><LoaderCircle size={15} className="spin" /> {retryNote}</span></div> : null}

        {view === "chat" && (
          <section className={cn("view chat-view", state.settings.historyCollapsed && "history-collapsed")} id="panel-chat" role="tabpanel" aria-labelledby="mode-tab-chat">
            {/* Redesign: the secondary header is export-only for chat (no
                model picker, attach or setup — those live in the textbox). */}
            <div className="chat-toolbar">
              <div className="chat-tools">
                <button className={cn("tool-pill", thinking && "selected")} onClick={() => setThinking((value) => !value)}><Sparkles size={14} /> Reasoning</button>
                {activeConversation ? <button className="tool-pill" onClick={() => exportConversation(activeConversation)}><FileDown size={14} /> Export</button> : null}
              </div>
            </div>

            {state.settings.historyCollapsed ? (
              <div className="history-rail">
                <button className="icon-btn" onClick={() => { startConversation(); if (view !== "chat") setView("chat") }} title="New chat" aria-label="New chat"><Plus size={14} /></button>
                <button className="icon-btn" onClick={() => updateSettings({ historyCollapsed: false })} title="Show conversation history" aria-label="Show conversation history" aria-expanded={false}>
                  <PanelLeft size={14} />
                </button>
              </div>
            ) : (
              <div className="conversation-list">
                <div className="conversation-list-head">
                  <span>History</span>
                  <button className="icon-btn" onClick={() => { startConversation(); if (view !== "chat") setView("chat") }} title="New chat" aria-label="New chat"><Plus size={14} /></button>
                </div>
                <div className="conversation-search-row">
                  <div className="conversation-search"><Search size={13} /><input ref={queryRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search conversations… (Ctrl+K)" /></div>
                  <button className="icon-btn" onClick={() => updateSettings({ historyCollapsed: true })} title="Hide conversation history" aria-label="Hide conversation history" aria-expanded={true}>
                    <PanelLeft size={14} />
                  </button>
                </div>
                {visibleConversations.slice(0, 24).map((item) => (
                  <button key={item.id} className={cn("conversation-card", activeConversation?.id === item.id && "selected")} onClick={() => {
                    setSelectedConversationId(item.id)
                  }}>
                    <MessageSquare size={15} /> <span>{item.title}</span>
                  </button>
                ))}
                {query.trim() && !visibleConversations.length ? <div className="empty-mini">No matching conversations.</div> : null}
              </div>
            )}

            <div className="chat-stage">
              {!activeConversation?.messages.length ? (
                <div className="welcome">
                  <img src="/syntara-logo.png" alt="" className="welcome-logo" />
                  <div className="welcome-kicker">Local AI, engineered around your machine.</div>
                  <h1>Build, chat, and run AI <span>locally.</span></h1>
                  <p>Universal model workflows, memory-aware execution, and agent tooling — with no account required.</p>
                  {starterSuggestion ? (
                    <div className="starter-card" role="status">
                      <Cpu size={16} />
                      <div className="starter-copy">
                        <strong>Starter pick for this machine: {starterSuggestion.model.name}</strong>
                        <span>{starterSuggestion.model.parameters} · needs {starterSuggestion.model.recommendedRam} · {recommendationLabel(starterSuggestion.score)}{hardware.ramGb ? ` · you have ${hardware.ramGb} GB RAM` : ""}</span>
                      </div>
                      <button className="ghost-btn" onClick={openStarterHub}><Boxes size={14} /> Open Model Hub</button>
                      <button className="icon-btn" onClick={dismissStarter} aria-label="Dismiss starter suggestion"><X size={15} /></button>
                    </div>
                  ) : null}
                  <div className="suggestion-grid">
                    {["Explain a hard concept simply", "Review a codebase architecture", "Plan a local AI workflow", "Compare two model configurations"].map((prompt) => <button key={prompt} onClick={() => setDraft(prompt)}>{prompt}<ArrowUp size={13} /></button>)}
                  </div>
                </div>
              ) : (
                <div className="messages">
                  {activeConversation.messages.map((item, index) => {
                    const artifacts = item.role === "assistant" && item.content ? extractArtifacts(item.content) : []
                    const bodyText = artifacts.length && item.content ? stripArtifactBlocks(item.content) : item.content
                    return (
                    <article key={item.id} className={cn("message", item.role)}>
                      <div className="message-avatar">{item.role === "assistant" ? <img src="/syntara-logo.png" alt="" /> : "You"}</div>
                      <div className="message-body">
                        <div className="message-role">{item.role === "assistant" ? "Syntara" : "You"}</div>
                        {item.images?.length ? <div className="image-strip">{item.images.map((url) => <img key={url} src={url} alt="Attached" />)}</div> : null}
                        {item.docs?.length ? <div className="pending-strip docs-inline">{item.docs.map((doc) => <span key={doc.name} className="doc-chip"><FileUp size={11} /> {doc.name}{doc.size ? ` · ${formatBytes(doc.size)}` : ""}</span>)}</div> : null}
                        <div className={cn("message-content", item.role === "assistant" && "md-wrap")}>{bodyText
                          ? item.role === "assistant" ? <Markdown text={bodyText} /> : bodyText
                          : (loading && item.role === "assistant" ? <span className="typing"><i /><i /><i /></span> : "")}</div>
                        {artifacts.length ? <ArtifactChips files={artifacts} /> : null}
                        {item.content ? (
                          <div className="message-actions">
                            <button className="icon-btn" onClick={() => copy(item.content, `mc_${item.id}`)} title="Copy message" aria-label="Copy message">{copied === `mc_${item.id}` ? <Check size={13} /> : <Copy size={13} />}</button>
                            {canContinue(item, index === activeConversation.messages.length - 1) ? <button className="icon-btn" onClick={() => void continueAnswer(activeConversation.id, item.id)} title="Continue this answer" aria-label="Continue this answer"><Play size={13} /></button> : null}
                            {item.role === "assistant" ? <button className="icon-btn" onClick={() => regenerateLast(activeConversation.id, item.id)} title="Regenerate answer" aria-label="Regenerate answer"><RefreshCw size={13} /></button> : null}
                            {item.role === "user" ? <button className="icon-btn" onClick={() => editMessage(activeConversation.id, item.id)} title="Edit and resend" aria-label="Edit and resend"><Pencil size={13} /></button> : null}
                          </div>
                        ) : null}
                      </div>
                    </article>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="composer-area">
              {pendingImages.length ? <div className="pending-strip">{pendingImages.map((url) => <div key={url} className="pending-image"><img src={url} alt="" /><button onClick={() => setPendingImages((items) => items.filter((item) => item !== url))}><X size={12} /></button></div>)}</div> : null}
              {pendingDocs.length ? <div className="pending-strip">{pendingDocs.map((doc) => <div key={doc.name} className="pending-doc"><FileUp size={12} /><span>{doc.name}</span>{doc.size ? <small className="doc-size">{formatBytes(doc.size)}</small> : null}<button onClick={() => setPendingDocs((items) => items.filter((item) => item.name !== doc.name))}><X size={12} /></button></div>)}</div> : null}
              {queued.length ? <div className="pending-strip queue-strip">{queued.map((item) => <div key={item.id} className="pending-doc queue-chip" title="Sent automatically when the current reply finishes"><Clock size={12} /><span>{item.text.slice(0, 48)}{item.text.length > 48 ? "…" : ""}{!item.text ? `${item.images.length} image(s)` : ""}</span><button onClick={() => removeFromQueue(item.id)} aria-label="Remove from queue"><X size={12} /></button></div>)}</div> : null}
              {modeSuggestion?.from === "chat" ? (
                <ModeFitNudge from="chat" onAccept={takeSuggestedMode} onStay={stayInCurrentMode} onDismiss={() => setModeSuggestion(null)} />
              ) : null}
              <div className="composer">
                <textarea ref={messageRef} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={selectedModel ? (loading || loadingModel ? "Message Syntara… (queued until this finishes)" : "Message Syntara…") : "Choose a model to start"} aria-label="Message" onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send() } }} />
                {/* Redesign: attach + model select live at the bottom-left of
                    the textbox in both modes. Universal file input — every
                    type is accepted; text inlines, binaries become chips. */}
                <div className="composer-foot">
                  <div className="ag-controls-left">
                    <button
                      type="button"
                      className="ag-chip-btn"
                      onClick={() => fileRef.current?.click()}
                      title="Attach files — images, text, presentations, archives, anything"
                      aria-label="Attach files"
                    >
                      <Paperclip size={14} />
                    </button>
                    <input
                      ref={fileRef}
                      hidden
                      type="file"
                      multiple
                      onChange={(event) => { handleAttach(event.target.files); event.target.value = "" }}
                    />
                    <span className="ag-chip select-chip model-chip" title={`Model: ${chatModelLabel}`}>
                      {chatModelNudge ? (
                        <span className="model-nudge" role="status">
                          Please select a model to use Syntara
                        </span>
                      ) : null}
                      <span className="ag-chip-label">{chatModelLabel}</span>
                      <ChevronDown size={12} className="ag-chip-caret" aria-hidden="true" />
                      <select
                        value={effectiveModel}
                        onChange={(event) => {
                          if (event.target.value === MODEL_DOWNLOAD_VALUE) {
                            openSitePage(APP_MODELS_URL)
                            return
                          }
                          const row = pickerRows.find((item) => item.id === event.target.value)
                          if (row) pickModel(row)
                        }}
                        aria-label="Model"
                      >
                        {!effectiveModel ? <option value="">No model</option> : null}
                        {pickerRows.map((row) => (
                          <option key={row.id} value={row.id} disabled={!row.loaded && !row.loadable} title={row.loaded ? "Loaded" : row.loadable ? "Installed" : "No local file"}>
                            {row.label}{row.loaded ? "" : row.loadable ? " — installed" : " — no file"}
                          </option>
                        ))}
                        {effectiveModel && !pickerRows.some((row) => row.id === effectiveModel) ? (
                          <option value={effectiveModel}>{effectiveModel}</option>
                        ) : null}
                        <option value={MODEL_DOWNLOAD_VALUE}>Download models ↗</option>
                      </select>
                    </span>
                  </div>
                  <div className="composer-actions">
                    <div className="composer-hint"><SlidersHorizontal size={12} /> {listening ? "Listening… speak now" : thinking ? "Reasoning on" : "Direct generation"} · {maxTokens.toLocaleString()} max tokens · {temperature.toFixed(2)} temp{queued.length ? ` · ${queued.length} queued` : ""}{metrics && metrics.tokensPerSec > 0 ? ` · ${metrics.tokensPerSec.toFixed(1)} tok/s` : ""}</div>
                    <button
                      className={cn("mic-btn", listening && "listening")}
                      onClick={() => toggleDictation("chat")}
                      disabled={!speechRecognitionSupported()}
                      title={speechRecognitionSupported() ? (listening ? "Stop voice typing" : "Start voice typing") : "Voice typing needs Chrome or Edge"}
                      aria-label={listening ? "Stop voice typing" : "Start voice typing"}
                      aria-pressed={listening}
                    >
                      <Mic size={16} />
                    </button>
                    <button className={cn("send-btn", loading && "stop")} onClick={() => { if (loading) abortGeneration(); else void send() }} disabled={!loading && !draft.trim() && !pendingImages.length && !pendingDocs.length} aria-label={loading ? "Stop generating" : "Send message"}>{loading ? <X size={17} /> : <ArrowUp size={17} />}</button>
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Phase 3: agent mode is a three-column workspace —
            sessions rail, transcript card with the composer docked at the
            bottom, and progress/preview docks on the right. The header,
            sidebar and theme stay Syntara's own. */}
        {/* Phase E: agent workspace is a drag-resizable split —
            [sessions rail | progress pane | transcript+composer | preview
            pane]. Pinned panels ride atop the progress pane; opening a pane
            collapses the sidebars (overlay if the user re-opens them). */}
        {view === "agents" && (() => {
          const pinnedDock = !!permissionAsk || !!agentQuestion || !!agentPlan
          const showProgressCol = progressOpen || pinnedDock
          const showPreviewCol = previewOpen
          return (
          <>
          <section
            className={cn("view agent-shell", state.settings.agentRailCollapsed && "rail-collapsed", showProgressCol && "has-progress", showPreviewCol && "has-preview")}
            style={{ "--progress-w": `${paneWidths.progress}px`, "--preview-w": `${paneWidths.preview}px` } as CSSProperties}
            id="panel-agents"
            role="tabpanel"
            aria-labelledby="mode-tab-agents"
          >
            {state.settings.agentRailCollapsed ? (
              <div className="ag-rail">
                <button
                  className="icon-btn"
                  onClick={() => {
                    /* While a pane is open the rail returns as an overlay
                       (remembered state stays intact for restore); the menu
                       overlay yields so only one backdrop owns the screen. */
                    if (showProgressCol || showPreviewCol) {
                      setNavOverlayOpen(false)
                      setRailOverlayOpen(true)
                    } else updateSettings({ agentRailCollapsed: false })
                  }}
                  title="Show sessions"
                  aria-label="Show sessions"
                  aria-expanded={false}
                >
                  <PanelLeft size={14} />
                </button>
              </div>
            ) : (
            <AgentSessions
              entries={sessionEntries}
              activeId={activeSessionId}
              running={agentBusy}
              projectName={activeProject?.name ?? null}
              projectPath={activeProject?.rootPath ?? null}
              toolsActive={agentToolsAvailable() && !!activeProject?.rootPath}
              canPickFolder={qdmAvailable()}
              grants={GRANT_LABELS.map(({ tool, label }) => ({ tool, label, granted: !!activeProject?.permissions?.includes(tool) }))}
              onNew={newAgentSession}
              onSelect={selectAgentSession}
              onDelete={deleteAgentSession}
              onPickFolder={() => void pickAgentFolder()}
              onRevoke={revokeGrant}
              onCollapse={() => updateSettings({ agentRailCollapsed: true })}
              smart={!!selectedModel}
            />
            )}
            {showProgressCol ? (
              <div className="ag-pane ag-pane-progress" aria-label="Progress pane">
                <AgentFolderDock
                  projectName={activeProject?.name ?? null}
                  projects={state.projects.map((project) => ({ id: project.id, name: project.name }))}
                  activeId={activeProject?.id ?? null}
                  canPickFolder={qdmAvailable()}
                  onSelect={(id) => updateSettings({ selectedProjectId: id })}
                  onAddNew={() => void pickAgentFolder()}
                />
                {permissionAsk ? (
                  <AgentPermissionPanel
                    permission={permissionAsk}
                    permissionNote={
                      activeProject
                        ? `Project: ${activeProject.name} — "Always allow" is stored on this project.`
                        : `No project folder — "Always allow" applies to this session only.`
                    }
                    onSettlePermission={settlePermission}
                  />
                ) : null}
                {agentQuestion ? (
                  <AgentQuestionPanel question={agentQuestion} onAnswerQuestion={answerQuestion} />
                ) : null}
                {agentPlan ? (
                  <AgentPlanPanel
                    plan={agentPlan}
                    onPlanText={editPlanText}
                    onApprovePlan={approvePlan}
                    onDismissPlan={dismissPlan}
                  />
                ) : null}
                {progressOpen ? (
                  <AgentProgressPanel
                    todo={agentTodo}
                    running={agentBusy}
                    startedAt={agentBusy && activeAgentSession?.turns.length
                      ? activeAgentSession.turns[activeAgentSession.turns.length - 1].at
                      : null}
                    events={activeAgentSession?.turns.length
                      ? activeAgentSession.turns[activeAgentSession.turns.length - 1].events
                      : []}
                    lastRun={lastAgentRun}
                    copiedKey={copied}
                    onCopy={copy}
                  />
                ) : null}
              </div>
            ) : null}
            {showProgressCol ? (
              <div
                className="ag-resizer"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize progress pane"
                onPointerDown={(event) => startPaneDrag("progress", event)}
              />
            ) : null}
            <div className="ag-center">
              {/* Redesign header row: Progress/Preview pane toggles on the
                  left, Export (whole session) on the right. The stage keeps
                  only its breadcrumb/status strip. */}
              <div className="ag-toolbar">
                <div className="ag-toolbar-left">
                  <button
                    className={cn("icon-btn", progressOpen && "active")}
                    onClick={toggleProgressPane}
                    title={progressOpen ? "Hide progress panel" : "Show progress panel"}
                    aria-label={progressOpen ? "Hide progress panel" : "Show progress panel"}
                    aria-pressed={progressOpen}
                  >
                    <ListChecks size={15} />
                  </button>
                  <button
                    className={cn("icon-btn", previewOpen && "active")}
                    onClick={togglePreviewPane}
                    title={previewOpen ? "Hide preview panel" : "Show preview panel"}
                    aria-label={previewOpen ? "Hide preview panel" : "Show preview panel"}
                    aria-pressed={previewOpen}
                  >
                    <Eye size={15} />
                  </button>
                </div>
                {activeAgentSession?.turns.length ? (
                  <button className="tool-pill" onClick={() => exportAgentSession(activeAgentSession)} title="Export this session">
                    <FileDown size={14} /> Export
                  </button>
                ) : null}
              </div>
              <AgentStage
                session={activeAgentSession}
                running={agentBusy}
                projectName={activeProject?.name ?? null}
                copiedKey={copied}
                onCopy={copy}
              />
              {modeSuggestion?.from === "agent" ? (
                <ModeFitNudge from="agent" onAccept={takeSuggestedMode} onStay={stayInCurrentMode} onDismiss={() => setModeSuggestion(null)} />
              ) : null}
              <AgentComposer
                value={agentPrompt}
                onChange={setAgentPrompt}
                onSend={() => {
                  if (shouldSuggestOtherMode(agentPrompt, "agent")) {
                    setModeSuggestion({ from: "agent" })
                    return
                  }
                  void runAgent()
                }}
                onStop={stopAgent}
                busy={agentBusy}
                disabled={!selectedModel}
                mode={agentMode}
                onModeChange={(mode) => updateSettings({ agentDefaultMode: mode })}
                effort={agentEffort}
                onEffortChange={(level) => updateSettings({ agentEffort: level })}
                model={effectiveModel}
                modelOptions={agentModelOptions}
                onModelChange={(id) => {
                  const row = pickerRows.find((item) => item.id === id)
                  if (row) pickModel(row)
                }}
                listening={listening}
                micSupported={speechRecognitionSupported()}
                onMicToggle={() => toggleDictation("agent")}
                attachments={pendingDocs}
                onRemoveAttachment={(name) => setPendingDocs((items) => items.filter((item) => item.name !== name))}
                onAttachFiles={(files) => attachDocuments(Array.from(files || []))}
                hint={composerHint}
                suggestions={AGENT_SUGGESTIONS}
              />
              <AgentFolderBar
                projects={state.projects.map((project) => ({ id: project.id, name: project.name }))}
                activeId={activeProject?.id ?? null}
                onSelect={(id) => updateSettings({ selectedProjectId: id })}
                onNewProject={() => void pickAgentFolder()}
                canPickFolder={qdmAvailable()}
                onSearch={
                  agentToolsAvailable() && activeProject?.rootPath
                    ? (query) => searchProjectFiles(activeProject.rootPath as string, query)
                    : undefined
                }
                onPickResult={(path) =>
                  setAgentPrompt((current) => (current.trim() ? `${current.trim()} \`${path}\`` : `\`${path}\``))
                }
              />
            </div>
            {showPreviewCol ? (
              <div
                className="ag-resizer"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize preview pane"
                onPointerDown={(event) => startPaneDrag("preview", event)}
              />
            ) : null}
            {showPreviewCol ? (
              <div className="ag-pane ag-pane-preview" aria-label="Preview pane">
                <AgentPreviewPanel
                  previewUrl={previewUrl}
                  previewNonce={previewNonce}
                  onClosePreview={() => setPreviewUrl(null)}
                  onReloadPreview={() => setPreviewNonce((value) => value + 1)}
                />
              </div>
            ) : null}
            {approvalNudgeOpen ? (
              <div className="approval-nudge" role="status">
                <p>Feeling stuck? Approve for me for faster performance. We respect your privacy.</p>
                <div className="ag-dock-actions">
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={() => {
                      updateSettings({ agentApprovalMode: "auto", approvalNudgeSeen: true })
                      setApprovalNudgeOpen(false)
                    }}
                  >
                    Approve for me
                  </button>
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => {
                      updateSettings({ approvalNudgeSeen: true })
                      setApprovalNudgeOpen(false)
                    }}
                  >
                    Keep asking
                  </button>
                </div>
              </div>
            ) : null}
          </section>
          {/* Sidebar overlays (Phase E): while a pane is open, re-opening the
              sessions rail or the nav sidebar floats it above a backdrop;
              clicking the backdrop closes it again (remembered state stays
              untouched so closing all panes restores the original layout). */}
          {railOverlayOpen ? (
            <div className="ag-overlay-backdrop" onMouseDown={() => setRailOverlayOpen(false)}>
              <div className="ag-overlay-rail" onMouseDown={(event) => event.stopPropagation()} role="dialog" aria-label="Sessions">
                <AgentSessions
                  entries={sessionEntries}
                  activeId={activeSessionId}
                  running={agentBusy}
                  projectName={activeProject?.name ?? null}
                  projectPath={activeProject?.rootPath ?? null}
                  toolsActive={agentToolsAvailable() && !!activeProject?.rootPath}
                  canPickFolder={qdmAvailable()}
                  grants={GRANT_LABELS.map(({ tool, label }) => ({ tool, label, granted: !!activeProject?.permissions?.includes(tool) }))}
                  onNew={newAgentSession}
                  onSelect={(id) => { selectAgentSession(id); setRailOverlayOpen(false) }}
                  onDelete={deleteAgentSession}
                  onPickFolder={() => void pickAgentFolder()}
                  onRevoke={revokeGrant}
                  onCollapse={() => setRailOverlayOpen(false)}
                  smart={!!selectedModel}
                />
              </div>
            </div>
          ) : null}
          </>
          )
        })()}

        {view === "models" && familyId && <ModelFamilyPage family={state.models.find((item) => item.id === familyId)} familyId={familyId} onBack={() => setView("models")} onDownload={(file) => { void guardRedownload(familyId, state.models.find((item) => item.id === familyId)?.name || file.name).then((approved) => { if (approved) void startUrlDownload(familyId, file.name, file.url, file.filename) }) }} activeTasks={familyActiveTasks} onPause={() => familyActiveTasks.forEach((task) => pauseDownload(task.id))} onResume={() => familyActiveTasks.forEach((task) => resumeDownload(task.id))} onCancel={() => familyActiveTasks.forEach((task) => cancelDownload(task.id))} />}
        {view === "models" && !route.family && <section className={cn("view scroll-view", dragging && "drop-zone-active")} onDragOver={(e) => { e.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); installImportedModel(event.dataTransfer.files) }}><div className="section-head tabbed"><div><span className="section-kicker">MODEL HUB</span><h2>Discover, import, install, manage.</h2><div className="model-tabs">{MODEL_TABS.map((tab) => <button key={tab.id} type="button" className={cn("model-tab", modelTab === tab.id && "active")} aria-current={modelTab === tab.id ? "page" : undefined} onClick={() => openModelTab(tab.id)}>{tab.label}</button>)}</div><p>Formats, architectures, backends and hardware are evaluated independently.</p></div><div className="head-actions"><button className="ghost-btn" onClick={() => void pickExistingModel()} disabled={!qdmAvailable()} title={qdmAvailable() ? "Point Syntara at a model file you already have, then choose to copy or move it" : "Available in the desktop app"}><Link2 size={15} /> Connect existing model</button><button className="ghost-btn" onClick={() => (qdmAvailable() ? void pickExistingModel() : modelImportRef.current?.click())}><Upload size={15} /> Import local model</button><input ref={modelImportRef} hidden type="file" onChange={(event) => installImportedModel(event.target.files)} /></div></div>{modelTab === "all" && (<><div className="search-row"><div className="search-box"><Search size={15} /><input value={modelSearch} onChange={(e) => setModelSearch(e.target.value)} placeholder="Search models, providers, capabilities…" /></div><HfModelSearch onInstall={installHfModel} /><div className="hardware-pill"><Cpu size={14} /> {hardware.cpu} · {hardware.ramGb ? `${hardware.ramGb} GB RAM` : "hardware scan"}</div></div><div className="model-grid">{filteredModels.map((model) => { const score = scoreModel(model, hardware); const catalogCount = modelCatalog[model.id]?.length ?? 0; const installableCount = downloadableCheckpoints(model.id).length; const tasks = activeTasksFor(state.downloads.filter((task) => task.modelId === model.id)); return <article key={model.id} className="model-card"><div className="model-card-top"><div className="model-icon"><Package size={18} /></div><div><div className="model-title">{model.name}</div><div className="model-provider">{model.provider} · {model.architecture}</div></div><span className={cn("compat-pill", score >= 75 ? "good" : score >= 55 ? "mid" : "heavy")}>{recommendationLabel(score)}</span></div><div className="model-specs"><span><MemoryStick size={13} /> {model.recommendedRam}</span><span><HardDrive size={13} /> {model.disk}</span><span><Zap size={13} /> {model.parameters}</span><span><Database size={13} /> Context: {model.context}</span></div><div className="chip-row">{(model.badges ?? []).slice(0, 6).map((badge) => <span key={badge.id} className={cn("inspect-badge", badge.level)} title={badge.message}>{badgeLabel(badge)}</span>)}{model.quantizations.map((tag) => <span key={tag} className="quant-tag">{tag}</span>)}{model.formats.map((tag) => <span key={tag}>{tag}</span>)}{model.capabilities.slice(0, 4).map((tag) => <span key={tag}>{tag.replace("*", "")}</span>)}</div>{tasks.length ? <DownloadProgress tasks={tasks} onPause={() => tasks.forEach((task) => pauseDownload(task.id))} onResume={() => tasks.forEach((task) => resumeDownload(task.id))} onCancel={() => tasks.forEach((task) => cancelDownload(task.id))} /> : null}<div className="model-footer"><a href={model.sourceUrl} target="_blank" rel="noreferrer"><Link2 size={13} /> Source</a>{catalogCount > 0 && <span className="model-count">{catalogCount} checkpoints</span>}{state.downloadedModels[model.id] && model.status === "available" && !tasks.length ? <span className="downloaded-flag">Downloaded before</span> : null}<div className="row-actions">{model.status === "installed" && <><button className="primary-btn small" onClick={() => void loadModel(model)} disabled={loadingModel?.id === model.id} title={loadingModel?.id === model.id ? loadingModel.phase : `Load ${model.name} into the local runtime`}>{loadingModel?.id === model.id ? <><LoaderCircle className="spin" size={13} /> {loadingModel.phase}</> : <><Play size={13} /> Load</>}</button><span className="installed-label"><Check size={13} /> Installed</span><button className="icon-btn" title="Detach model" onClick={() => detachModel(model.id)}><Link2 size={13} /></button><button className="icon-btn danger" title="Delete model metadata" onClick={() => deleteModel(model.id)}><Trash2 size={13} /></button></>}{model.status === "partial" && <><span className="partial-label" title={(model.badges ?? []).find((badge) => badge.level === "error")?.message ?? "The file on disk is truncated or still downloading."}>Incomplete</span><button className="icon-btn danger" title="Delete model metadata" onClick={() => deleteModel(model.id)}><Trash2 size={13} /></button></>}{model.status === "detached" && <button className="ghost-btn small" onClick={() => setState((current) => ({ ...current, models: current.models.map((item) => item.id === model.id ? { ...item, status: "available" } : item) }))}>Attach</button>}{model.status === "available" && !tasks.length && (!catalogCount || installableCount === 1) && <button className="primary-btn small" onClick={() => void startDownload(model)}><Download size={13} /> Install</button>}{catalogCount > 0 && <button className="primary-btn small" onClick={() => openFamily(model.id)}><Boxes size={13} /> Browse models</button>}</div></div></article> })}</div></>)}{modelTab === "installing" && <InstallingTab groups={installingList} onInstall={() => openModelTab("all")} onPause={(group) => group.tasks.forEach((task) => pauseDownload(task.id))} onResume={(group) => group.tasks.forEach((task) => resumeDownload(task.id))} onCancel={(group) => group.tasks.forEach((task) => cancelDownload(task.id))} />}{modelTab === "installed" && <InstalledTab entries={installedList} loading={qdmAvailable() && storageFiles === null} storageDir={storageDir} onInstall={() => openModelTab("all")} onLoad={(entry) => { const target = state.models.find((item) => item.id === entry.modelId); if (target) void loadModel(target) }} loadableIds={installedLoadable} loadingModelId={loadingModel?.id ?? null} />}</section>}

        {view === "downloads" && <section className="view scroll-view"><div className="section-head"><div><span className="section-kicker">DOWNLOADS</span><h2>Model installation without friction.</h2><p>{qdmAvailable() ? "Seamless and hassle-free downloads through Quantum Download Manager — no stuck transfers, no unnecessary restarts. Transfers run natively with multiple parallel connections, resume after a restart and stay cancellable." : <>Files stream to a location you choose, with progress, pause, resume and cancel. {supportsSavePicker() ? "Direct-to-disk streaming is active in this browser." : "This browser buffers in memory; Chromium-based browsers can stream straight to disk."}</>}</p>{qdmAvailable() ? <p className="panel-note">Model storage: {storageDir || "…"} <button className="ghost-btn" onClick={() => void changeStorageDir()}><FolderOpen size={14} /> Change folder</button></p> : null}</div><div className="head-actions">{activeDownloadRows.length || pausedDownloadRows.length ? <button className="ghost-btn" onClick={activeDownloadRows.length ? pauseAllDownloads : resumeAllDownloads} title={activeDownloadRows.length ? `Pause ${activeDownloadRows.length} running transfer${activeDownloadRows.length > 1 ? "s" : ""}` : `Resume ${pausedDownloadRows.length} paused transfer${pausedDownloadRows.length > 1 ? "s" : ""}`}>{activeDownloadRows.length ? <><Pause size={15} /> Pause all</> : <><Play size={15} /> Resume all</>}</button> : null}<button className="ghost-btn" onClick={cancelAllDownloads} disabled={!cancellableDownloadRows.length} title={cancellableDownloadRows.length ? "Stop every running or paused transfer; rows stay in the list" : "Nothing is running to cancel"}><X size={15} /> Cancel all</button><button className="ghost-btn" onClick={deleteAllDownloads} disabled={!state.downloads.length} title="Remove every row from the list; files already saved to disk are kept"><Trash2 size={15} /> Delete all</button></div></div><div className="download-list">{state.downloads.length ? state.downloads.map((task) => <div className={cn("download-row", task.state, task.fileMissing && "file-missing")} key={task.id}><div className="download-icon"><Download size={16} /></div><div className="download-main"><strong>{task.name}</strong><span>{task.url}</span><div className="progress-track"><span style={{ width: `${Math.min(100, task.progress)}%` }} /></div></div><div className="download-status"><span className={cn("download-state", task.state, task.fileMissing && "file-missing")}>{task.fileMissing ? "file missing" : task.state}{!task.fileMissing && task.state === "complete" ? " ✓" : ""}</span><span>{task.totalBytes ? `${formatBytes(task.receivedBytes)} / ${formatBytes(task.totalBytes)}` : task.receivedBytes ? formatBytes(task.receivedBytes) : ""}</span>{task.state === "downloading" && task.speedBps ? <span className="download-meta">{formatBytes(task.speedBps)}/s{task.etaMs ? ` · ${formatEta(task.etaMs)} left` : ""}</span> : null}{task.error ? <span className="download-error">{task.error}</span> : null}</div><div className="row-actions">{task.state === "downloading" || task.state === "queued" ? <button className="icon-btn" onClick={() => pauseDownload(task.id)} title="Pause download"><Pause size={14} /></button> : null}{task.state === "paused" ? <button className="icon-btn" onClick={() => resumeDownload(task.id)} title="Resume download"><Play size={14} /></button> : null}{task.state === "downloading" || task.state === "queued" || task.state === "paused" ? <button className="icon-btn" onClick={() => cancelDownload(task.id)} title="Cancel download (keeps it in the list)"><X size={14} /></button> : null}<button className="icon-btn danger" onClick={() => dropDownload(task.id)} title={task.state === "downloading" || task.state === "queued" || task.state === "paused" ? "Cancel and remove from list" : "Remove from list"}><Trash2 size={14} /></button></div></div>) : <div className="empty-state-card"><Download size={22} /><strong>No downloads yet</strong><p>Install a model from Model Hub to populate the queue.</p></div>}</div></section>}


        {view === "memory" && <section className="view scroll-view"><div className="section-head"><div><span className="section-kicker">LOCAL MEMORY</span><h2>User-controlled memory, always on-device.</h2><p>View, edit, delete or export every persistent memory Syntara keeps.</p></div><div className="head-actions"><button className="ghost-btn" onClick={exportMemories}><FileDown size={15} /> Export memories</button><button className="ghost-btn" onClick={() => memoryImportRef.current?.click()}><Upload size={15} /> Import memories</button><input ref={memoryImportRef} hidden type="file" accept="application/json,.json" onChange={(event) => void importMemories(event.target.files)} /><label className="toggle-row"><span>Memory enabled</span><input type="checkbox" checked={state.settings.memoryEnabled} onChange={(e) => updateSettings({ memoryEnabled: e.target.checked })} /></label></div></div><div className="memory-create"><textarea value={memoryDraft} onChange={(e) => setMemoryDraft(e.target.value)} placeholder="Add a memory manually, e.g. ‘Prefer concise technical explanations.’" /><button className="primary-btn" onClick={createMemory}><Plus size={15} /> Add memory</button></div><div className="memory-search"><Search size={13} /><input value={memorySearch} onChange={(e) => setMemorySearch(e.target.value)} placeholder="Search memories…" /></div><div className="memory-list">{filteredMemories.map((memory) => <div className="memory-row" key={memory.id}><div className="memory-copy"><span className="memory-tag">{memory.category}</span><strong>{memory.content}</strong><small>Updated {new Date(memory.updatedAt).toLocaleString()}</small></div><div className="row-actions"><button className="icon-btn" onClick={() => { setSelectedMemory(memory); setMemoryDraft(memory.content) }}><Pencil size={14} /></button><button className="icon-btn danger" onClick={() => removeMemory(memory.id)}><Trash2 size={14} /></button></div></div>)}{!filteredMemories.length && (state.memories.length ? <div className="empty-mini">No matching memories.</div> : <div className="empty-state-card"><BrainCircuit size={22} /><strong>No persistent memories</strong><p>Syntara will keep only what you explicitly allow it to retain.</p></div>)}</div>{selectedMemory && <div className="modal-backdrop" onMouseDown={() => setSelectedMemory(null)}><div className="modal-card" onMouseDown={(e) => e.stopPropagation()}><div className="panel-title"><strong>Edit memory</strong><button className="icon-btn" onClick={() => setSelectedMemory(null)}><X size={15} /></button></div><textarea className="large-input" value={memoryDraft} onChange={(e) => setMemoryDraft(e.target.value)} /><div className="modal-actions"><button className="ghost-btn" onClick={() => setSelectedMemory(null)}>Cancel</button><button className="primary-btn" onClick={updateMemory}><Save size={15} /> Save</button></div></div></div>}</section>}

        {view === "performance" && <section className="view scroll-view"><div className="section-head"><div><span className="section-kicker">PERFORMANCE OBSERVATORY</span><h2>See what your machine is doing.</h2><p>Runtime telemetry stays local and focuses on the measurements that matter.</p></div><button className="ghost-btn" onClick={connect}><RefreshCw size={15} /> Refresh</button></div><div className="metric-grid"><Metric icon={Zap} label="Tokens / sec" value={metrics?.tokensPerSec ? `${metrics.tokensPerSec.toFixed(1)}` : "—"} /><Metric icon={TimerIcon} label="Time to first token" value={metrics?.firstTokenMs ? `${Math.round(metrics.firstTokenMs)} ms` : "—"} /><Metric icon={Cpu} label="CPU" value={health?.hwinfo?.cores ? `${health.hwinfo.cores} cores` : "—"} /><Metric icon={MemoryStick} label="RAM" value={health?.hwinfo?.ram_total_gb ? `${health.hwinfo.ram_total_gb} GB` : "—"} /><Metric icon={Database} label="KV slots" value={`${health?.kv_slots ?? "—"}${supportsCacheSlots(health) ? " shared" : ""}`} /><Metric icon={HardDrive} label="VRAM" value={hardware.vramGb ? `${hardware.vramGb} GB` : health?.hwinfo?.vram_total_gb ? `${health.hwinfo.vram_total_gb} GB` : "—"} /></div><div className="two-col"><div className="card-panel"><div className="panel-title"><span>Execution plan</span><Activity size={15} /></div><div className="plan-stack"><PlanRow label="Backend" value={connected ? "Local OpenAI-compatible runtime" : "Not connected"} /><PlanRow label="Memory topology" value={hardware.vramGb ? "CPU + GPU + RAM + SSD" : "CPU + RAM + SSD"} /><PlanRow label="Optimization mode" value={state.settings.performanceMode} /><PlanRow label="Memory posture" value={connected ? (health?.memory?.mode === "constrained" ? "Constrained — streaming from disk" : "Normal") : "—"} /><PlanRow label="Active requests" value={connected ? String(activeRequests(health)) : "—"} /><PlanRow label="Context manager" value={connected ? "Runtime-controlled" : "Not connected"} /></div></div><div className="card-panel"><div className="panel-title"><span>Runtime health</span><span className={cn("status-pill", connected && "good")}>{connected ? "Healthy" : "Offline"}</span></div><pre className="health-json">{JSON.stringify(health || { status: "offline", message: "Connect to a local runtime to view live telemetry." }, null, 2)}</pre>{connected && health?.memory?.mode === "constrained" && health.memory.advisory ? <p className="panel-note">{health.memory.advisory}</p> : null}</div></div></section>}

        {view === "developer" && <section className="view scroll-view"><div className="section-head"><div><span className="section-kicker">DEVELOPER PLATFORM</span><h2>One local API for everything.</h2><p>Desktop, CLI, Python, n8n and IDE integrations all use the same Syntara local control surface.</p></div></div><div className="dev-grid"><DevCard icon={Server} title="Local API" body="OpenAI-compatible HTTP endpoints on localhost by default." code={`${state.settings.baseUrl}`} onCopy={copy} copied={copied === "api"} copyKey="api" /><DevCard icon={Code2} title="Python SDK" body="Use locally installed models from Python without hosting weights anywhere." code={`from syntara import Syntara\nclient = Syntara()\nprint(client.chat(model="qwen", message="Hello"))`} onCopy={copy} copied={copied === "python"} copyKey="python" /><DevCard icon={Terminal} title="Developer CLI" body="Manage models, serve the runtime, create backups and run local agents." code={`syntara models list\nsyntara chat\nsyntara serve`} onCopy={copy} copied={copied === "cli"} copyKey="cli" /><DevCard icon={Zap} title="n8n" body="Point an HTTP Request/OpenAI node at localhost and keep inference on-device." code={`POST ${state.settings.baseUrl}/chat/completions`} onCopy={copy} copied={copied === "n8n"} copyKey="n8n" /></div><div className="integration-strip"><div><Code2 size={17} /><strong>VS Code</strong><span>Local chat + coding workflows through Syntara API.</span></div><div><Sparkles size={17} /><strong>Cursor-type IDEs</strong><span>Use OpenAI-compatible local endpoints.</span></div><div><Boxes size={17} /><strong>MCP / Plugins</strong><span>Permissioned tools and extensible integrations.</span></div></div></section>}

        {view === "settings" && <section className="view scroll-view"><div className="section-head"><div><span className="section-kicker">SETTINGS</span><h2>Your machine, your data, your controls.</h2><p>No account is required; settings and persistent state live locally.</p></div></div><div className="settings-grid"><div className="card-panel"><div className="panel-title"><span>About</span><Sparkles size={15} /></div><p className="panel-note">Syntara: The Universal Local AI Runtime by NDe: NoirDemons.</p><p className="panel-note">Local-first, privacy-first, open source. Your models run on your device.</p></div><div className="card-panel"><div className="panel-title"><span>Advanced</span><Terminal size={15} /></div><p className="panel-note">Reset removes chats, memories, agent configs and imported-model metadata from this browser. Files you already saved to disk are untouched.</p><button className="ghost-btn danger-text" onClick={() => setConfirmReset(true)}><Trash2 size={15} /> Reset app data</button></div><div className="card-panel"><div className="panel-title"><span>Help</span><CircleHelp size={15} /></div><div className="help-list">{helpItems.map((item) => <details key={item.q} className="help-item"><summary>{item.q}</summary><p>{item.a}</p></details>)}</div></div><div className="card-panel"><div className="panel-title"><span>Chat</span><MessageSquare size={15} /></div><label className="setting-row"><span>Voice language</span><select value={state.settings.chatVoiceLanguage ?? state.settings.voiceLanguage ?? ""} onChange={(e) => updateSettings({ chatVoiceLanguage: e.target.value })} title="Language used by the chat composer microphone"><option value="">Browser default</option><option value="en-US">English (US)</option><option value="en-GB">English (UK)</option><option value="hi-IN">हिन्दी (Hindi)</option><option value="bn-IN">বাংলা (Bengali)</option><option value="es-ES">Español</option><option value="fr-FR">Français</option><option value="de-DE">Deutsch</option><option value="ja-JP">日本語</option><option value="zh-CN">中文 (简体)</option></select></label></div><div className="card-panel"><div className="panel-title"><span>Agent</span><Zap size={15} /></div><p className="panel-note">Defaults for new agent runs; per-run mode and model stay in the composer.</p><label className="setting-row"><span>Voice language</span><select value={state.settings.agentVoiceLanguage ?? state.settings.voiceLanguage ?? ""} onChange={(e) => updateSettings({ agentVoiceLanguage: e.target.value })} title="Language used by the agent composer microphone"><option value="">Browser default</option><option value="en-US">English (US)</option><option value="en-GB">English (UK)</option><option value="hi-IN">हिन्दी (Hindi)</option><option value="bn-IN">বাংলা (Bengali)</option><option value="es-ES">Español</option><option value="fr-FR">Français</option><option value="de-DE">Deutsch</option><option value="ja-JP">日本語</option><option value="zh-CN">中文 (简体)</option></select></label><label className="setting-row"><span>Default mode</span><select value={state.settings.agentDefaultMode ?? "build"} onChange={(e) => updateSettings({ agentDefaultMode: e.target.value as AgentMode })}><option value="plan">Plan (review before acting)</option><option value="build">Build (act with approvals)</option></select></label><label className="setting-row"><span>Max steps</span><select value={String(state.settings.agentMaxSteps ?? 8)} onChange={(e) => updateSettings({ agentMaxSteps: Number(e.target.value) })}><option value="8">8</option><option value="20">20</option><option value="40">40</option><option value="80">80</option></select></label><label className="setting-row"><span>Tool approvals</span><select value={state.settings.agentApprovalMode ?? "ask"} onChange={(e) => updateSettings({ agentApprovalMode: e.target.value === "auto" ? "auto" : "ask" })} title="Ask shows a dock prompt before gated tools; Approve for me answers without prompting"><option value="ask">Ask each time</option><option value="auto">Approve for me</option></select></label><p className="panel-note">"Approve for me" answers tool prompts without a dialog; the agent still asks real questions. In Ask-each-time a one-time reminder appears after several prompts.</p></div><div className="card-panel"><div className="panel-title"><span>Appearance</span><Settings2 size={15} /></div><label className="setting-row"><span>Theme</span><select value={state.settings.theme} onChange={(e) => updateSettings({ theme: e.target.value as ThemeMode })}><option value="dark">Dark</option><option value="light">Light</option><option value="system">System</option></select></label><label className="setting-row"><span>Reduced motion</span><input type="checkbox" checked={state.settings.reducedMotion} onChange={(e) => updateSettings({ reducedMotion: e.target.checked })} /></label></div><div className="card-panel"><div className="panel-title"><span>Agent</span><Settings2 size={15} /></div><label className="field-label">System prompt<textarea rows={3} value={state.agents[0]?.systemPrompt ?? defaultAgent.systemPrompt} onChange={(e) => updateAgentSystemPrompt(e.target.value)} placeholder="How the agent should behave across runs" /></label><label className="setting-row"><span>Mode for new runs</span><select value={agentMode} onChange={(e) => updateSettings({ agentDefaultMode: e.target.value as AgentMode })} title="Preselected mode in the agent composer; applies to chat and agent runs alike">{AGENT_MODES.map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}</select></label><label className="setting-row"><span>Max steps per run</span><select value={agentMaxSteps} onChange={(e) => updateSettings({ agentMaxSteps: Number(e.target.value) })} title="Step budget: each tool call or answer round counts as one step">{[4, 8, 12, 16, 24].map((n) => <option key={n} value={n}>{n} steps</option>)}</select></label></div><div className="card-panel"><div className="panel-title"><span>Runtime</span><Server size={15} /></div><label className="field-label">Local API base URL<input value={state.settings.baseUrl} onChange={(e) => updateSettings({ baseUrl: e.target.value })} /></label><label className="field-label">Default model<input value={state.settings.model} onChange={(e) => updateSettings({ model: e.target.value })} placeholder="Selected at runtime" /></label><label className="field-label">Performance mode<select value={state.settings.performanceMode} onChange={(e) => updateSettings({ performanceMode: e.target.value as AppSettings["performanceMode"] })}><option value="maximum">Maximum Performance</option><option value="balanced">Balanced</option><option value="efficiency">Efficiency</option><option value="battery">Battery Saving</option></select></label></div><div className="card-panel"><div className="panel-title"><span>Desktop behavior</span><SlidersHorizontal size={15} /></div><label className="setting-row"><span>Start with OS</span><input type="checkbox" checked={state.settings.autoStart} onChange={(e) => updateSettings({ autoStart: e.target.checked })} /></label><label className="setting-row"><span>Keep runtime in tray</span><input type="checkbox" checked={state.settings.tray} onChange={(e) => updateSettings({ tray: e.target.checked })} /></label></div><div className="card-panel"><div className="panel-title"><span>Backup & migration</span><FileDown size={15} /></div><p className="panel-note">Backups include chats, memories, projects, settings, agent configurations and model metadata — never model weights.</p><div className="backup-actions"><button className="primary-btn" onClick={exportBackup}><FileDown size={15} /> Create backup</button><button className="ghost-btn" onClick={() => backupRef.current?.click()}><FileUp size={15} /> Restore</button></div><input ref={backupRef} hidden type="file" accept=".syntara-backup,.json" onChange={(e) => void importBackup(e.target.files)} /></div>{qdmAvailable() ? <div className="card-panel"><div className="panel-title"><span>Host log</span><Terminal size={15} /></div><p className="panel-note">Tail of the local host log on this device — nothing leaves your machine.</p><div className="task-actions"><button className="ghost-btn" onClick={() => void loadHostLog()} disabled={hostLogBusy}>{hostLogBusy ? <LoaderCircle className="spin" size={15} /> : <Terminal size={15} />} {hostLogBusy ? "Reading…" : "Show last 200 lines"}</button>{hostLog && hostLog.exists ? <span className="panel-note">{hostLog.path}</span> : null}</div>{hostLog ? <pre className="health-json">{hostLog.exists ? (hostLog.lines.join("\n") || "(log exists but is empty)") : "No host log yet — it appears once the host starts."}</pre> : null}</div> : null}</div></section>}
      {/* Update available: dismissible; "Later" leaves the badge in the
          sidebar. Update opens the release page in the system browser, the
          same external-link pattern the rest of the app uses. */}
      {updateRelease && updatePopupOpen ? (
        <div className="modal-backdrop" onMouseDown={() => setUpdatePopupOpen(false)}>
          <div className="modal-card" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Update available">
            <div className="panel-title">
              <strong>Update available</strong>
              <button className="icon-btn" onClick={() => setUpdatePopupOpen(false)} aria-label="Close"><X size={15} /></button>
            </div>
            <p className="panel-note">Syntara {updateRelease.latest} is out (you have {updateRelease.current}). It ships as the usual installer — your models, chats and settings stay where they are.</p>
            <div className="modal-actions">
              <button className="ghost-btn" onClick={() => setUpdatePopupOpen(false)}>Later</button>
              <a className="primary-btn" href={updateRelease.url} target="_blank" rel="noreferrer" onClick={() => setUpdatePopupOpen(false)}><ArrowDown size={15} /> Update</a>
            </div>
          </div>
        </div>
      ) : null}
      {confirmReset ? (
          <div className="modal-backdrop" onMouseDown={() => setConfirmReset(false)}>
            <div className="modal-card" onMouseDown={(e) => e.stopPropagation()}>
              <div className="panel-title"><strong>Reset everything?</strong><button className="icon-btn" onClick={() => setConfirmReset(false)}><X size={15} /></button></div>
              <p className="panel-note">This clears all local state from this browser: chats, memories, agents and imported-model metadata. It does not touch model files already saved on disk.</p>
              <div className="modal-actions"><button className="ghost-btn" onClick={() => setConfirmReset(false)}>Cancel</button><button className="primary-btn" onClick={() => { clearState(); setState(defaultState()); setConfirmReset(false); setSelectedConversationId(null); setView("chat") }}><Trash2 size={15} /> Reset</button></div>
            </div>
          </div>
        ) : null}
      {redownload ? (
        <div className="modal-backdrop" onMouseDown={() => settleRedownload(false)}>
          <div className="modal-card" onMouseDown={(e) => e.stopPropagation()}>
            <div className="panel-title"><strong>Download again?</strong><button className="icon-btn" onClick={() => settleRedownload(false)}><X size={15} /></button></div>
            <p className="panel-note">You already downloaded <strong>{redownload.name}</strong> before{state.downloadedModels[redownload.modelId]?.bytes ? ` (${formatBytes(state.downloadedModels[redownload.modelId]?.bytes)})` : ""} on {new Date(state.downloadedModels[redownload.modelId]?.at ?? Date.now()).toLocaleDateString()}. Downloading again will pull the full file a second time. Continue?</p>
            <div className="modal-actions"><button className="ghost-btn" onClick={() => settleRedownload(false)}>Cancel</button><button className="primary-btn" onClick={() => settleRedownload(true)}><Download size={15} /> Download again</button></div>
          </div>
        </div>
      ) : null}
      {/* First run: terms, then the model folder. Deliberately not
          dismissible - there is no "later" behind this gate, only a record
          that would have to be written anyway. */}
      {firstRunNeeded && firstRunRows !== null ? (
        <FirstRunSetup rows={firstRunRows} error={firstRunError} onFinish={finishFirstRun} />
      ) : null}
      {connectPick ? (
        <div className="modal-backdrop" onMouseDown={() => { if (!connectBusy && !connectResult) { setConnectPick(null); setConnectError("") } }}>
          <div className="modal-card" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Connect an existing model">
            <div className="panel-title">
              <strong>{connectResult ? "Model connected" : "Connect an existing model"}</strong>
              <button type="button" className="icon-btn" aria-label="Close" disabled={connectBusy} onClick={() => { setConnectPick(null); setConnectError(""); setConnectResult(null) }}>
                <X size={15} />
              </button>
            </div>
            {connectResult ? (
              <>
                <p className="import-path">{connectResult.path}</p>
                <p className="panel-note">
                  {connectResult.sourceRemoved
                    ? "Moved into the Syntara model folder. The original was removed only after the copy was verified."
                    : connectResult.mode === "move"
                      ? "The file is already inside the Syntara model folder, so nothing needed to move."
                      : "Copied into the Syntara model folder. The original file is untouched."}
                </p>
                {connectResult.warning ? (
                  <p className="modal-error">{connectResult.warning}</p>
                ) : connectResult.inspect.outcome === "failed" && connectResult.inspect.error ? (
                  <p className="modal-error">{connectResult.inspect.error}</p>
                ) : null}
                <div className="modal-actions">
                  <button type="button" className="primary-btn" onClick={() => { setConnectPick(null); setConnectResult(null) }}>Done</button>
                </div>
              </>
            ) : (
              <>
                <p className="import-path">{connectPick}</p>
                <p className="panel-note">Choose what Syntara should do with this file.</p>
                <div className="import-mode">
                  <label className="check-row" data-picked={connectMode === "copy"}>
                    <input type="radio" name="connect-mode" checked={connectMode === "copy"} onChange={() => setConnectMode("copy")} />
                    <span><strong>Copy the model to Syntara</strong><br />Keeps the original where it is; uses disk space in both places.</span>
                  </label>
                  <label className="check-row" data-picked={connectMode === "move"}>
                    <input type="radio" name="connect-mode" checked={connectMode === "move"} onChange={() => setConnectMode("move")} />
                    <span><strong>Move the model to Syntara</strong><br />Removes the original only after the copy has been verified.</span>
                  </label>
                </div>
                {connectError ? <p className="modal-error">{connectError}</p> : null}
                <div className="modal-actions">
                  <button type="button" className="ghost-btn" disabled={connectBusy} onClick={() => { setConnectPick(null); setConnectError("") }}>Cancel</button>
                  <button type="button" className="primary-btn" disabled={connectBusy} onClick={() => void runConnectModel()}>
                    {connectBusy ? <><LoaderCircle className="spin" size={15} /> Connecting…</> : <><Check size={15} /> Connect model</>}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}
      </main>
    </div>
  )
}

function Metric({ icon: Icon, label, value }: { icon: React.ComponentType<React.SVGProps<SVGSVGElement> & { size?: number | string }>; label: string; value: string }) {
  return <div className="metric-card"><Icon size={17} /><span>{label}</span><strong>{value}</strong></div>
}

function PlanRow({ label, value }: { label: string; value: string }) {
  return <div className="plan-row"><span>{label}</span><strong>{value}</strong></div>
}

function DevCard({ icon: Icon, title, body, code, onCopy, copied, copyKey }: { icon: LucideIcon; title: string; body: string; code: string; onCopy: (text: string, key: string) => void; copied: boolean; copyKey: string }) {
  return <article className="dev-card"><div className="feature-icon"><Icon size={18} /></div><div className="dev-title"><strong>{title}</strong><button className="icon-btn" onClick={() => onCopy(code, copyKey)}>{copied ? <Check size={14} /> : <FileDown size={14} />}</button></div><p>{body}</p><pre>{code}</pre></article>
}

function TimerIcon(props: React.SVGProps<SVGSVGElement> & { size?: number | string }) { return <svg {...props} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="12" cy="13" r="8" /><path d="M12 9v4l3 2M9 3h6" /></svg> }

/* Models hub → Installing tab: one row per model with live transfers, each
   carrying the same inline progress strip used on model cards. */
function InstallingTab({ groups, onInstall, onPause, onResume, onCancel }: {
  groups: InstallingGroup[]
  onInstall: () => void
  onPause: (group: InstallingGroup) => void
  onResume: (group: InstallingGroup) => void
  onCancel: (group: InstallingGroup) => void
}) {
  if (!groups.length) {
    return (
      <div className="empty-state-card">
        <Download size={22} />
        <strong>No installing models</strong>
        <p>Start an install from the All tab and its progress shows up here.</p>
        <button className="primary-btn" onClick={onInstall}>Click to install</button>
      </div>
    )
  }
  return (
    <div className="download-list">
      {groups.map((group) => (
        <div className="download-row progress-row" key={group.key}>
          <div className="download-icon"><Package size={16} /></div>
          <div className="download-main">
            <strong>{group.name}</strong>
            <span>{group.tasks.length} {group.tasks.length > 1 ? "files" : "file"} in progress</span>
            <DownloadProgress tasks={group.tasks} onPause={() => onPause(group)} onResume={() => onResume(group)} onCancel={() => onCancel(group)} />
          </div>
        </div>
      ))}
    </div>
  )
}

/* Models hub → Installed tab: storage files (verified against the model
   folder in the desktop shell) first, then history rows and imports the
   listing does not already cover. */
function InstalledTab({ entries, loading, storageDir, onInstall, onLoad, loadableIds, loadingModelId }: {
  entries: InstalledEntry[]
  loading: boolean
  storageDir: string
  onInstall: () => void
  /* One-click load (1e): offered only for entries whose model has a real
     file on disk (see `loadableIds`), wired to the shell's load flow. */
  onLoad?: (entry: InstalledEntry) => void
  loadableIds?: ReadonlySet<string>
  loadingModelId?: string | null
}) {
  if (loading) {
    return (
      <div className="empty-state-card">
        <LoaderCircle className="spin" size={22} />
        <strong>Checking model storage…</strong>
        <p>Reading the model folder to verify which files are installed.</p>
      </div>
    )
  }
  if (!entries.length) {
    return (
      <div className="empty-state-card">
        <Download size={22} />
        <strong>No installed models</strong>
        <p>Files in your model storage folder and completed installs appear here.</p>
        <button className="primary-btn" onClick={onInstall}>Click to install</button>
      </div>
    )
  }
  return (
    <>
      {storageDir ? <p className="panel-note">Model storage: {storageDir}</p> : null}
      <div className="download-list">
        {entries.map((entry) => (
          <div className="download-row" key={entry.key}>
            <div className="download-icon"><Check size={16} /></div>
            <div className="download-main"><strong>{entry.name}</strong><span>{entry.detail}</span></div>
            <div className="download-status">
              <span className={cn("download-state", entry.verified ? "complete" : "installed")}>{entry.verified ? "on disk" : "installed"}</span>
              {entry.bytes ? <span>{formatBytes(entry.bytes)}</span> : null}
              {entry.modifiedMs ? <span>{new Date(entry.modifiedMs).toLocaleDateString()}</span> : null}
            </div>
            {onLoad && entry.modelId && loadableIds?.has(entry.modelId) ? (
              <div className="row-actions">
                <button className="primary-btn small" onClick={() => onLoad(entry)} disabled={loadingModelId === entry.modelId} title={`Load ${entry.name} into the local runtime`}>
                  {loadingModelId === entry.modelId ? <><LoaderCircle className="spin" size={13} /> Loading</> : <><Play size={13} /> Load</>}
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </>
  )
}
