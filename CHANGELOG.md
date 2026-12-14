# Changelog

All notable changes to Syntara are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

## [2.0.1] - 2026-12-14

### Added

- **Search Hugging Face for any GGUF model from the model hub.** The bundled
  catalog is a build-time snapshot, so a model released afterwards could
  never be installed. A search panel now queries the public Hugging Face API
  live, lists a repository's GGUF files with sizes, and downloads the chosen
  file through the same download engine into the same model folder.
  Repository ids and file names are validated before they reach a URL or a
  save path, and the desktop CSP allows only huggingface.co.

### Changed

- **Agent mode carries an OpenCode-style operating prompt.** Adapted from
  OpenCode's default system prompt (MIT) to Syntara's identity, tool names and
  this repository's conventions: concise output without preamble, act when
  asked without surprising the user, search before guessing, mimic the
  project's style, verify with the project's own checks, batch independent
  tool calls, reference code as `file_path:line_number`. Kept compact because
  every turn pays for it.

## [2.0.0] - 2026-12-13

### Added

- **`syntara fit` - a hardware-aware fitting system for GGUF models.** It
  reads the model's metadata and this machine's available RAM, keeps the
  model untouched when it fits, and only when it does not requantizes to the
  largest rung of the Q4_K_M → Q3_K_M → Q2_K ladder that does. The output is a
  new sibling file: the source is never modified, the working buffer is
  bounded so it runs on a 4 GB host, disk space is checked first, and the
  result is verified before it is reported. A 4 GB laptop and a data centre
  take the same path - the hardware decides, not a hard-coded default.

### Fixed

- **Agent runs finish instead of looping on code answers.** The tool-call
  parser treated any fenced code block (```python, ```bash, …) as a broken
  tool call, so an answer containing code was re-prompted twice and then
  interrupted. Only `json`/unlabelled fences that look like a tool object are
  parsed now; prose code is just prose.
- **Agent mode works on engines that reject native tools.** A 400 "tool use
  is not wired up" now downgrades the run to the documented JSON tool
  protocol instead of failing on the first step. Tool calls that omit a
  required argument are refused rather than run with defaults, oversized
  file/page results are capped so they cannot overflow the context, and a
  permission or question prompt can no longer hang the run forever.
- **Thinking models answer instead of reasoning past their budget.**
  `enable_thinking` is now forwarded into the model's chat template (the
  llama.cpp adapter used to drop it), so Qwen3-style models can be switched
  to a direct answer; the agent loop also refuses turns with more than 8
  parallel tool calls, stops repeating identical calls, and truncates
  oversized tool results before they overflow a small context.
- **A model that barely fits no longer dies on llama.cpp's repack copy.**
  Weight repacking is disabled automatically when its second copy would not
  fit in available RAM - an 18 GB Q4 model on a 15 GB machine failed with a
  9.6 GB allocation error before it had loaded anything.
- **A local model can no longer hang the app.** Chat requests that omit an
  output cap now default to 1024 tokens (llama.cpp's default was "generate
  until the context ends", minutes of every core busy on CPU), the gateway
  cancels the backend when the client disconnects, the queue's default wait is
  300 s instead of 20 s, and the agent loop refuses a turn with more than 8
  parallel tool calls, stops repeating identical calls, and truncates
  oversized tool results before they overflow a small context.
- **Large downloads no longer stall or corrupt on slow links.** The QDM
  engine used a 60 s *total* request deadline (a healthy multi-GB segment was
  aborted and its progress discarded), never validated `206`/`Content-Range`
  on resume, and treated a premature EOF as success. It now uses a per-read
  idle timeout, verifies the byte range and final size before promoting a
  file, and validates download ids before touching the filesystem.
- **A 4 GB machine is no longer budgeted as 8 GB.** The engine and the expert
  auto-pin raised any measured RAM below 4 GB to 8 GB, which sized the expert
  cache for memory the host does not have and disabled the RSS guard that
  exists to prevent an OOM kill. Only a failed probe is guessed for now, and
  the planner's "fits" verdict charges the engine's real reserve and KV
  headroom instead of calling a marginal load "yes".
- **Available RAM on Linux/macOS counts reclaimable cache.** The gateway and
  planner read free pages only, so a 4 GB box with a warm page cache looked
  nearly out of memory; they now use MemAvailable-equivalent numbers, the
  same quantity the C engine budgets against.
- **Multimodal checkpoints report their text-tower geometry.** `syntara
  inspect` read only the root config, so a wrapper whose language model lives
  under `text_config` showed no hidden size or layer count.
- **`syntara.compress` imports without PyTorch.** Torch is an optional
  dependency of the compression subsystem; importing the package no longer
  fails on machines that only run inference.
- **Artifact paths are validated on Windows.** `safe_relpath` accepted
  `/abs/path` (drive-relative on Windows), so a crafted manifest could escape
  the artifact directory.
- **The C test suite no longer wipes the system temp directory.** The
  Llama-dense oracle test removed `corrupt.parent` - `%TEMP%` itself - which
  deleted other modules' fixtures mid-run and caused 63 spurious errors.
- **The site header no longer clips the Download button.** All nine nav
  links plus the four action buttons overran the fixed 1180 px container,
  pushing Download half off the right edge. The header now carries six
  primary links (Open source, FAQ and Roadmap live in the footer, and
  Playground moved into the footer's Syntara column), the gap between
  groups is tighter, and the action cluster is `shrink-0` so it can never
  be squeezed — the row fits with room to spare at every width.

### Changed

- **Every component now reports one version.** The Python package/CLI
  (`0.2.0`), the web UI (`0.1.0`) and the C launcher (`1.12.0`) each carried a
  different number while only the desktop app matched the latest release tag.
  All four now declare `1.0.9`, and the README banners and the site's
  "Currently shipping" line follow `c/version.py` (a contract test ties them
  together).
- **The menu sidebar opens as an overlay instead of re-flowing the grid.**
  The 92 px rail is now always the resting state; the menu button floats the
  full sidebar over a backdrop (the same treatment as the sessions sidebar),
  so opening it never steals 186 px from the transcript or clips the agent
  workspace on a 1280 px screen. Picking a destination closes the overlay,
  and the menu and sessions overlays no longer stack on top of each other.
- **The logo and the menu button sit stacked on the closed rail** — side by
  side left no breathing room in a 92 px column. The floating menu restores
  the horizontal lockup with the brand text.
- **Agent suggestion chips sit in one horizontal row, scrollbar hidden.**
  The four starter prompts used to stack above the textarea, growing the
  composer to half the workspace before anything was typed; they now share
  a single sideways-scrolling row with each bubble sized to its own text.
  Wheel/trackpad/touch still pan the row — only the scrollbar chrome is
  hidden, so the box stays one line tall.
- **The chat composer is always typable.** The textarea used to be
  disabled until a model was picked (no caret, no typing, no selection);
  it now accepts text in any state and the send button stays live — pressing
  it with no model pops a callout pointing at the model chip asking you to
  select a model instead of leaving a dead button.
- **Folder buttons in agent mode explain themselves on the web build.**
  "Choose folder…" and "New project" no longer sit greyed out in the
  browser — they open a callout saying folder access lives in the desktop
  app, with a Download CTA (↗) straight to the download page.
- **Every model dropdown carries an always-visible "Download models ↗"
  entry** that opens the app's Models view in a new tab.
- **Desktop-only folder hints now pop up above their button** (and the
  progress pane's copy is in-flow) so the callout can never be clipped.
- **A persistent Project dock tops the agent progress pane**: folders
  already added as chips, an always-visible Add-folder button that opens
  the system picker, and an honest note that stays until a folder is
  chosen.
- **Generated files download straight from the transcript.** The model
  wraps any file in a fenced `file:name.ext` block; chat messages and
  agent answers turn those into direct-download chips, plus a
  "Download all (.zip)" button when there is more than one — a small
  store-only zip writer ships in the app, no new dependency.
- **Mode-fit callout.** Submitting a code/project task in chat (or a
  clearly general task in agent) asks whether to switch modes; Yes moves
  the task over and runs it there, Stay answers in the current mode.
  Code and folder questions inside agent mode are never nudged away.
- **`CONTRIBUTING.md` rewritten** to describe this repository (layout,
  dev setup, the exact checks CI runs, PR expectations) instead of another
  project's guide.

### Added

- **A desktop-only startup splash.** The mark rises with a soft glow, the
  wordmark types itself, the tagline settles, and a synthesised wind-chime
  plays (no audio file ships). It dismisses itself in ~3 s, skips on any
  click or key press, and is skipped entirely under reduced motion; the web
  build never shows it.
- **ChromeOS as a download target.** Chromebooks are detected from the user
  agent and offered the Linux AppImage that runs in the built-in Linux
  container (Crostini) — the same artifact Linux gets, no separate build.
- **Follow-up memory and auto-compact for agent sessions.** Each new run is
  seeded with the session's earlier turns (task + final answer only), folded
  to the same auto-compact budget chat uses before the request is built, and
  the topbar context meter now counts the whole session instead of only the
  last turn's text — it previously read ~0 % until a run overflowed the
  window.

### Fixed

- **The chat model chip rendered empty** before a model was selected: an
  empty model id fell through the `??` chain instead of the "No model"
  label. The chip also has a stable width and accent styling now, so it
  never collapses to a blank square.
- **Tool calls from local runtimes are normalised at the transport.** A
  response whose `function.arguments` is already an object, whose call `id`
  is missing, or whose `content` is an array of parts no longer breaks the
  agent loop; unparsable arguments are still refused rather than guessed.

## [1.0.9] - 2026-10-12

### Fixed

- **Progress and preview opened under the transcript instead of beside
  it.** A responsive rule meant for narrow screens folded both panes
  into a bottom row — and hid their resizers — at ≤1319 CSS px, which
  includes a 1920 px monitor at 150 % display scaling. The panes now
  behave like VS Code's sidebars at every desktop width: full-height
  columns flanking the transcript, with narrower screens only clamping
  pane widths instead of reflowing them into rows. The same rule forced
  a collapsed sessions rail to 232 px wide; it is 46 px again — just
  its toggle button. Entering agent mode with panes open now also
  applies the usual choreography (nav sidebar and sessions rail
  collapse, restored when the last pane closes), which keeps the
  transcript usable at 1280 px.

## [1.0.8] - 2026-10-12

### Added
- **Effort levels for agent runs.** A `Low / Medium / High / Extreme` select
  sits beside the mode select in the agent composer. Each level contributes
  its own guidance prompt, step budget (4 / 8 / 14 / 22) and sampling
  temperature (0.3 / 0.2 / 0.15 / 0.1) — Extreme weighs alternatives and
  self-critiques before replying, Low takes the first sound approach —
  composed on top of the mode's base prompt, so one dropdown gives the same
  task proportionate scrutiny without a settings round-trip.
- **Folder-grouped agent sessions with search.** Sessions can live in named
  folders in the sessions rail, grouped into collapsible accordions with
  per-folder counts; the folder travels with the session record. A
  typo-tolerant session search sits above the list: every query term must
  match, with re-ranking when the strict pass finds nothing.
- **Universal attachments in both composers.** The paperclip accepts any file
  type. Text up to 256 KB is read into the conversation; larger or binary
  files attach as name-and-size chips that say plainly their content was not
  read — no silent truncation. Chat images still reach vision models as
  images; the agent loop stays text-only and presents the rest as metadata.
- **PDF export.** Export in chat and in the agent workspace downloads a PDF
  instead of a text file, written by a small in-repo writer (Helvetica,
  automatic pagination, Latin-1 sanitisation with a `?` fallback for
  characters the base font cannot draw — no heavyweight PDF dependency).
  Chat exports carry the transcript; agent exports carry every task with its
  mode, status, tool steps and final answer.
- **A split-pane agent workspace.** Progress and preview are real panes
  flanking the transcript (`sessions | progress | transcript | preview`) with
  pointer-drag resizers (240–520 px each). A run start opens Progress, a
  discovered preview URL opens Preview, and a pending permission, question or
  plan prompt brings the pane those pins ride on top of. Opening a pane
  collapses the nav sidebar and the sessions rail — reopening either floats
  it over a backdrop — and closing every pane restores the exact previous
  layout. Below 1320 px the panes fold beneath the transcript instead.
- **Plan, question and permission prompts as first-class UI, plus `web_fetch`
  and sub-agents.** An editable plan review (approve or dismiss),
  structured questions with option chips, and a permission dock with Deny /
  Allow once / Always allow pin above the progress pane while a run waits on
  you; runs can fetch URLs and delegate to sub-agents, and the workspace
  header carries the Progress/Preview toggles and Export.

- **A playground page on the site** (`playground.html`, linked from the nav and
  the sitemap): a minimal OpenAI-compatible chat client that connects the
  browser tab *directly* to the visitor's own local Syntara gateway (default
  `http://127.0.0.1:8000`) — model list, streaming replies, stop button, and
  honest failure states (gateway not running, wrong origin, no model loaded,
  private-network permission, API-key required). There is no Syntara server in
  between: prompts travel from the tab to the visitor's machine and nowhere
  else, and the gateway only answers origins it explicitly allows while
  staying loopback-bound. To make that first https→loopback connect work, the
  gateway now grants the deployed site origin in its CORS list and answers
  Private-Network-Access preflights with `Access-Control-Allow-Private-Network`
  — only for granted origins, and only when the browser asks.
- **`tools/verify_catalog.py`** — a stdlib-only verifier that cross-checks the
  web model catalog against the Hugging Face API: repository existence (404s
  must be flagged `missing`), gated-flag parity (`false`/`true`/`auto`/`manual`
  vs the catalog), and every listed weight file against the repository's file
  listing, plus local structural checks (direct download URLs, no duplicate
  URLs, non-empty file lists). `--limit`, `--family` and `--offline` for fast
  runs; exit 0 clean, 1 problems, 2 usage/network error. A full run is green:
  121 checkpoints, 2774 files.
- **A Capabilities column on the model family pages.** Each checkpoint shows
  conservative capability tags (`text`, `vision*`, `tools*`, `long-context*`,
  …; `*` = variant-dependent). A checkpoint's own tags win where the family's
  claims would overpromise (Qwen-Drive is `text, vision*`; LTX-2.5 is
  `video*`), then the family's curated seed tags, then a bare `text` floor so
  the column never renders blank.
- **The desktop app now tells you when an update exists.** A few seconds after
  start it compares its own version against the latest GitHub release — one
  unauthenticated GET to the public releases API, no local data in the request,
  10 seconds timeout, and every failure (offline, rate limit, malformed payload)
  collapses to silence rather than an error. A newer release opens an
  "Update available" dialog with **Update** (the release page in the system
  browser) and **Later**; dismissing it leaves a down-arrow badge in the
  sidebar — beside the settings gear while the rail is expanded, above the
  runtime status dot while it is collapsed — and clicking the badge reopens the
  same dialog. The check runs only in the Tauri build: a browser deployment has
  nothing to update itself with, so it never makes the request. The installed
  version comes from `tauri.conf.json`, kept in step with the release version
  (`1.0.8`) together with `Cargo.toml`/`Cargo.lock`; versions that disagree
  (the old `0.1.0`) would have made every build look permanently out of date.

### Changed
- **Chat header and composer rebuilt for parity with agent mode.** The chat
  header keeps only Reasoning and Export, right-aligned; the Setup panel and
  its raw temperature and max-tokens sliders are gone (generation settings
  belong in Settings). The composer footer carries attach and the model
  selector bottom-left in the same chip style the agent composer uses, fed
  from the same shared model list.
- **The large "New chat" button is gone.** A "+" now sits beside the history
  toggle in the conversation-list head and at the top of the collapsed
  history rail, where the list itself lives.
- **Agent workspace chrome.** Rail toggles moved into each view's header,
  voice language became per-mode (Chat and Agent each keep their own, beside
  the global fallback), and Settings is organised into cards (About,
  Advanced, Help, Chat).

- **Model-catalog curation pass.** `openai/gpt-oss-20b` and `openai/gpt-oss-120b`
  listed both the canonical sharded weights *and* the repo's `original/`
  single-copy set — the family page's "size on disk" doubled (25.6 GB / 121.5 GB
  instead of 12.8 GB / 60.8 GB) and "Install" queued the model twice. Only the
  canonical shards remain. `Lightricks/LTX-2.5` now states its real parameter
  count (22B, taken from the weight filenames) and labels its size as the sum
  of *all* variants, and `Qwen/Qwen-Drive-1.0-4B` carries honest `text`,
  `vision*` capability tags instead of inheriting the wider Qwen family's
  tools/long-context claims. All five re-verified entries pass
  `tools/verify_catalog.py` against the live Hugging Face API.
- **Every Syntara logo is a rounded rectangle now.** The artwork always drew a
  rounded glass tile but shipped on an opaque black square, and the web app
  clipped it with a 3px radius while the site nav used a diagonal `cut-sm`
  clip-path — three different shapes for one mark. `tools/make_logo_assets.py`
  fits each tile onto a transparent canvas, applies a supersampled rounded mask
  with a soft outer bloom, and regenerates every consumer idempotently
  (`--check` proves it in CI): the web app and site logos, the favicon set
  (which also replaces a stray pixel-art placeholder and grows the `.ico` to
  16/32/48px), and all Tauri app icons plus the NSIS installer icon, whose
  embedded corners are now transparent instead of black. A packaging test
  asserts the transparent corners so the old shape cannot come back.

### Fixed

- **`convaiinnovations/laya` is no longer listed under the Cohere Aya family.**
  It is a text-classification guardrail from a different organization — not a
  Cohere Aya model and not a chat checkpoint — so the entry was removed from
  the catalog rather than left to look like a downloadable chat model.
- **The macOS and Linux installers could not be built at all.** The installer
  workflow pinned no interpreter for the stdlib-only staging scripts, so they ran
  under whatever `python3` the runner image shipped. `tools/fetch_llama_cpp.py`
  passed `filter=` to `tarfile`'s extraction, a keyword that only exists on
  CPython 3.11.4 and later; macos-latest puts Xcode's 3.9 `python3` first on
  `PATH`. Only the POSIX payloads are tarballs, so the Windows leg (a zip) passed
  and both POSIX legs failed. The tarball is now extracted member by member —
  names were already validated individually, so the filter was redundant — which
  removes the interpreter floor, and the executable bit the member carried is
  restored explicitly so the server binary cannot install present-but-unrunnable.
  The workflow also pins `actions/setup-python` to 3.12, so the interpreter is a
  declared build input rather than an accident of the image.
- **A follow-up attempt at the above dropped every shared library.** The POSIX
  payloads are not a flat set of files: the pinned Linux and macOS tarballs ship
  10 and 18 symlinks respectively, and the names the server `dlopen`s
  (`libllama.so`, `libllama.dylib`) exist *only* as symlinks pointing at
  versioned files beside them. Extraction that kept plain files alone therefore
  produced a backend with no libraries next to it, which installs cleanly and
  then cannot start — the same present-but-unusable defect as shipping none at
  all. Links are now installed and resolved through chains
  (`libggml.dylib → libggml.0.dylib → libggml.0.25.3.dylib`, stored out of
  order), a link that resolves outside the payload or to a member the archive
  lacks is refused rather than written, and on a host without symlink privilege
  the target is copied, which yields the same bytes. v1.0.2 and v1.0.3 both
  failed here and **neither was ever published**.
- **A smoke test that could not report its own failure.** `--version` was captured
  with `text=True`, so undecodable bytes in the backend's output raised
  `UnicodeDecodeError` out of `subprocess`, and a successful run that printed
  nothing raised `IndexError` from `splitlines()[0]` — both surfaced as a bare
  traceback instead of a reason. Output is now decoded leniently and every
  outcome, including silence, is reported as a reason. A missing `--from-archive`
  path likewise reports itself instead of raising `FileNotFoundError`.
- **Staging failures were undiagnosable from outside the run.** Actions logs
  require a signed-in session to read. Staging now tees its output to
  `staging.log` and uploads it as an artifact on every run, including the failing
  one, so the reason a release could not be built is fetchable from the public API.
- **The published Windows installer was not an installer.** v1.0.1 shipped
  `Syntara-Windows-x64-Setup.exe` as a 302,592-byte Cargo build script belonging
  to one of the dependencies' crates. Running it printed
  `Environment variable $RUSTC is not set during execution of build script` and
  exited; it installed nothing. The release job searched the whole Cargo target
  tree for `*.exe` and took the first match, and the target tree holds a build
  script per dependency. Artifact discovery is now confined to the bundler's
  output directory (`target[/<triple>]/release/bundle/<bundler>/`) and requires
  exactly one candidate rather than picking whichever the filesystem listed
  first. **Windows users on v1.0.1 must re-download once a fixed installer is
  published; nothing on their machine was installed or changed by the bad file.**
- **No platform shipped an inference backend.** `syntara/runtime/bin` is
  gitignored, so the staging script found nothing to copy, printed a note, and
  the installer was published anyway. The installed app started and then failed
  with `RuntimeNotAvailable: the GGUF runtime binary is not installed`. The
  pinned llama.cpp `b11321` payload is now fetched during the installer build
  (`tools/fetch_llama_cpp.py`, SHA-256 verified before extraction) and staging
  fails the build if the server binary is not staged.
  `tools/fetch_llama_cpp.ps1` previously hard-errored on anything but Windows,
  so this affected the macOS and Linux installers too; it is now a PowerShell
  front end for the cross-platform fetcher, so there is one pin table.

### Added

- **`tools/verify_installer.py`**: refuses to publish an artifact that is not
  the container it claims to be — NSIS (`0xDEADBEEF` first-header magic plus the
  `NullsoftInst` signature), UDIF (`koly` trailer), or AppImage (ELF with the
  `AI` type marker). It runs on the downloaded artifacts in the publish job,
  after the upload/download round trip, so the gate applies to the bytes users
  actually fetch. The bare AppImage ELF that a bundler leaves beside the real
  image is rejected by the type marker even though its size is plausible.
- **`tools/fetch_llama_cpp.py`**: installs the pinned llama.cpp server on
  Windows, macOS and Linux. It checks the SHA-256 before extracting anything,
  validates every archive member name (no absolute paths, traversal, backslash
  separators or Windows drive letters), installs the whole flat payload beside
  the server binary — the server is a stub that loads companion shared
  libraries — and runs `--version` afterwards so a backend that is present but
  unloadable is caught at build time rather than on a user's machine.
  `--from-archive` supports an offline rebuild and is still checksum-verified.
- **`syntara/tests/test_desktop_packaging.py`** (45 tests) plus a
  `desktop-packaging` job in `check.yml` running on every push: installer format
  gates, archive-layout and path-traversal handling, checksum refusal, the
  `--require-backend` staging rule, and assertions that the installer workflow
  cannot regress to a whole-tree `*.exe` search. Runs on synthetic fixtures, so
  it needs no downloads.

### Changed

- `tools/stage_desktop_resources.py` gained `--require-backend`, which fails
  when no server binary is staged. It is off by default: running the app from
  source does not require a downloaded backend, publishing an installer does.

## [1.0.1] - 2026-10-03

### Downloads from the site

- **Download buttons point at real installers.** The macOS asset was still
  named after the bundled CLI binary, so the button downloaded a file the
  extension hint did not describe; it is now `Syntara-macOS-arm64.dmg` and the
  label says Apple Silicon. Windows and Linux keep their `.exe` / `.AppImage`
  names, and every platform row now links the release artifact rather than the
  source archive.

### Windows installer

- **Custom NSIS template** (`desktop/src-tauri/windows/installer.nsi`, wired
  through `bundle.windows.nsis.template`): the installer now runs the
  agree-to-terms page (`MUI_LICENSEPAGE_CHECKBOX`, so Next stays disabled
  until the box is ticked) over `windows/license.txt` — the same document
  shown on first run in the app.
- **Shortcut options page**: desktop shortcut, Start menu shortcut and
  "start Syntara when I sign in", with the existing install's autostart value
  carried forward rather than overwritten. Windows owns taskbar and Start
  pinning and exposes no supported API for it, so the page says where it is
  done instead of offering a checkbox that would pin nothing.
- **Folder page disk sizing**: the header names the roomiest fixed drive as
  the recommended install location with its free space, and leaving the page
  with under 20 GB free warns before continuing — offering to switch to the
  roomiest drive when one exists. Sizes are read in whole GB through
  FileFunc's `DriveSpace`, so large volumes are not truncated.
- `desktop/src-tauri/windows/license.txt` feeds `bundle.licenseFile`, which is
  what the template renders into the license page.

### First run and connecting an existing model

- **First-run setup** (`web/src/components/FirstRunSetup.tsx`, rules in
  `web/src/lib/setup.ts`): terms and privacy consent, then the model folder —
  the roomiest drive is preselected and labelled recommended, a drive under
  20 GB needs an explicit acknowledgement, and a drive that cannot hold a
  model is not offered. The consent is versioned, so a later change to either
  document asks again. The folder chosen here becomes the download directory.
- **Connect existing model**: a Models-hub action that opens a native file
  picker (`dialog_select_model_file`) and then asks whether to **copy** the
  model into Syntara or **move** it. The move removes the original only after
  the copy has been verified, and either way the card is registered with the
  same inspection badges the CLI produces (`library_import`).
- **Installer workflow** (`desktop-installers.yml`) can be run by tag
  (`workflow_dispatch`) and builds from `desktop/`, so `tauri build` resolves
  `beforeBuildCommand` and the NSIS template the way the docs say to invoke
  it; the version baked into the installer comes from the tag.

### Desktop native downloads (Quantum Download Manager)

- **QDM download engine ported into the desktop shell**
  (`desktop/src-tauri/src/qdm/`): multi-segment HTTP transfers with
  pause/resume/cancel, a persisted queue that resumes automatically after a
  restart, and engine-side concurrency limits. The Tauri shell uses it for
  every model download; plain `syntara web` keeps the browser streaming path.
- **Model Hub Install**: a card whose family has exactly one downloadable
  checkpoint queues **all** of that checkpoint's shards in one click and opens
  the Downloads view; larger families still go through the family page, whose
  checkpoint rows gained an `Install N files` button (per-file selection stays
  behind `Choose files`).
- **Downloads view**: feature line, model storage folder and a folder picker;
  storage defaults to `<app-data>/models` and is changeable.
- Attribution: QDM (MIT) recorded in `THIRD_PARTY_NOTICES.md`; the port's
  deviations are listed in `MODIFICATIONS.md`.

## [0.4.3] — 2026-09-24

### Python CLI launcher restored

- **`c/syntara` restored** from the upstream reference source (`c/coli`) with
  the rename mapping (`COLI_*` → `SYNTARA_*`, reference brand → `Syntara`,
  `coli` → `syntara`) and three engineering fixups: the
  engine-resolution block gained a self-guard (a sibling `syntara` that is this
  very script must never count as an engine) and a POSIX `glm[_EXE]`
  installed-layout fallback; the resumed-KV probe now reads the tree engine's
  actual `SYNTARAKV1\0` magic instead of the upstream `COLIKV1\0`; the `--help`
  build hint names `make -C c syntara`.
- **`c/syntara.cmd` restored**: the full upstream `coli.cmd` entry point
  (double-click + `syntara <cmd>` from cmd/PowerShell) replaces the previous
  8-line stub.
- **Unix engine/launcher filename collision resolved with the design's own
  evidence** (`c/Makefile` `ENGINE_REAL`): the GLM engine now builds as
  `syntara.exe` on Windows and plain `glm` on POSIX, so a build can never land
  on the launcher path. `make syntara` stays the alias that builds it; `make
  install` stages the launcher under BINDIR and the engine under LIBEXECDIR;
  release archives ship `glm`/`syntara.exe` next to the `syntara` launcher and
  verify the split; Docker ships `/app/glm` with `SYNTARA_ENGINE=/app/glm` and
  a build-time ast gate on both files; the nix package stages the engine as
  `lib/syntara/glm` with an installCheck; `clean.py`, `ci.yml` engine-run sites
  and the registry/contract tests follow the split.
- **`make clean` no longer deletes the launcher** (`c/tools/clean.py`).

Verified in this environment: `c/tools/check_launcher_contract.py` OK;
`py -3 -m unittest` passes for `test_launcher_dispatch`, `test_env_defaults`,
`test_cli_output`, `test_registry_engine_agreement` and the register/release
coverage test; `audit10.py` 7/7 PASS. C builds, Docker, nix and release
packaging are not runnable on this host (see `IMPLEMENTATION_AUDIT.md`).

## [0.4.0] — 2026-09-24

### Web dashboard: polish pass (0.3.0 follow-up)

- **LaTeX rendering**: assistant messages render inline (`$…$`) and block
  (`$$…$$`) math via KaTeX; CSS is imported in `main.tsx`, math nodes render
  server-side from KaTeX (input-escaped). New `markdown.test.tsx` (4 tests).
  Bundle grows 272 kB → 538 kB JS; KaTeX fonts lazy-load, accepted for a
  local dashboard.
- **Document attachments**: the composer "Attach" control accepts images plus
  text documents (`.txt/.md/.csv/.json/.log/.py/.js/.ts/.tsx/.html/.css/.yml/
  .xml/.sh/.sql`, capped at 256 KB). Docs render as chips in the composer and
  message bubbles, are injected into the request messages, and round-trip
  through regenerate/edit/resend and conversation export.
- **Download rows** now show live speed (MB/s) and ETA computed from recorded
  byte-rate; **model cards** show context length and quantization tags; chat
  **stop button** replaces the loader while a stream is active and genuinely
  aborts it.
- **Memory**: search filter + JSON import with feedback and filter-aware empty
  state.
- **Setup panel**: temperature slider and max-tokens controls per conversation.
- **Accessibility/shortcuts**: Alt+1..9 switch views, Ctrl/Cmd+K focuses the
  conversation search, Escape closes modals; aria-labels on icon-only buttons;
  the runtime chip is now a real button; visible focus outlines.
- Developer CLI snippet in the dashboard is now honest: `syntara models list`,
  `syntara chat`, `syntara serve` (no invented `models install`).

Verified in this environment: `npx tsc -b` exit 0, 24 vitest tests pass,
`vite build` exit 0.

### Python SDK and CLI

- **Environment override**: `Syntara(base_url=…, api_key=…)` now falls back
  to `SYNTARA_BASE_URL` / `SYNTARA_API_KEY` when arguments are unset; explicit
  arguments always win.
- **`client.memories`** surface (list/add/get/update/delete) backed by the
  local user-data store; new `LocalStore.update_memory`.
- **CLI engine delegation**: `syntara models install|remove|benchmark|optimize`
  delegate to the engine launcher named by `SYNTARA_ENGINE` (a path or a
  `shlex`-style command), mirroring its output and exit status. No engine is
  guessed from `PATH` (a `syntara` there is usually this pip CLI itself), and
  without `SYNTARA_ENGINE` the previous explanatory exit-2 hint remains.

Verified: 50 unittest pass (5 new), CLI smoke OK.

### Integrations and site

- **n8n**: `syntara-chat.json` body now uses
  `={{ JSON.stringify({…}) }}`, so the payload is always valid JSON and the
  prompt is properly escaped (previous hand-built string was invalid JSON).
- **VS Code**: `syntara.webUrl` declared in `contributes.configuration`
  (default `http://localhost:5173`, matching extension + README).
- **Site**: downloads JS hardened — guards on release/assets, per-OS
  architecture labels preserved (size tag can no longer clobber the
  "Recommended" marker), no crash on missing fields; Windows install step no
  longer references the nonexistent `syntara.cmd`.

## [0.3.0] — 2026-09-24

### Web dashboard: feature-complete against the product list

The web app (`web/`) closes the last gaps on the dashboard checklist. It
verifies (`npx tsc -b`, 20 vitest tests, `vite build`) against React 18 +
Vite 8 + Tailwind 4, and every new control talks to the real local runtime —
nothing further is simulated.

- **Chat**: per-conversation system prompt and KV cache slot (Setup panel);
  full markdown rendering for assistant replies, built as React nodes (no
  `innerHTML`); copy, regenerate and edit-and-resend per message; searchable
  conversation list; conversation export as JSON; live `tok/s` in the
  composer hint. Regeneration re-sends the exact prior user turn, edit-and-
  resend pre-fills the composer from a truncated transcript, and the stored
  transcript holds only user/assistant turns while system prompts and memory
  context are injected per request.
- **Agents**: `runAgent` now streams a real local-model response through the
  OpenAI-compatible endpoint with per-line output, wall-clock time and
  tokens/second. File, shell and git tools remain desktop-gated and are
  labeled as such rather than faked.
- **Downloads**: real streaming downloads via the File System Access API when
  available (writes straight to the file the user picks; no whole-model
  buffering) with a bounded, explicitly-labeled in-memory fallback for other
  browsers. Honest pause/resume over HTTP Range (206 continue; 200 → clean
  restart with the destination truncated so a resumed re-send cannot corrupt
  the file), cancel, per-model progress, error states, and a remove action
  that cancels any in-flight stream. A cancelled save dialog starts nothing
  and never falls back to buffering a multi-GB artifact in RAM.
- **Performance**: the metric grid now shows measured tokens/sec and time-to-
  first-token from the last chat/agent run, live KV slot count with a
  "shared" flag when caching is on, real system RAM/cores, VRAM, and an
  active-requests row read from the runtime health blob.
- **Models**: the hub accepts drag-and-drop model files (alongside the
  existing file picker), and Install now starts the streaming download above.
- **Settings**: new Advanced panel with a confirmed workspace-reset flow and
  a built-in Help FAQ for the most common "why is it slow / won't it run"
  questions. All copy avoids promising engine features the browser cannot do.
- **Stats**: product copy normalized; no placeholders, no simulated tooling.

### Integrations

- **n8n** (`integrations/n8n/syntara-chat.json`): the model is now a
  template expression (`{{ $json.model || 'qwen' }}`) so workflows can pass a
  model id per run; README covers the schema, streaming caveat and the
  localhost-only security posture.
- **VS Code** (`integrations/vscode/extension.js`): "Open Chat" now opens the
  local web dashboard instead of showing an info box; `syntara.webUrl` config
  added; README documents all three commands. Syntax-validated with Node.

## [0.2.0] — 2026-09-23

### Python SDK and developer CLI

The `syntara` pip package grows from a stub into the developer surface the
spec asks for: a thin wrapper over the local runtime plus a local-first
user-data store. Model weights never leave the device and nothing requires
an account.

- **SDK (`syntara/client.py`)**: streaming chat over SSE (`stream_chat`),
  `models.list/get`, `brio` (closed-set scoring), `health`, `profile`,
  `experts`, `completions` and Anthropic-style `/v1/messages`, plus a small
  local agent loop (`agents.run`) that honors the runtime's OpenAI-style
  tool calls and executes bound handlers on the machine. Structured
  `SyntaraError` carries HTTP status, error code and body.
- **Local user-data store (`syntara/store.py`)**: per-user, offline storage
  of chats, memories, projects and settings, with first-class
  `.syntara-backup` archives: create, list, verify and selective restore,
  with zip-entry path-traversal guards and credential-free settings writes.
- **CLI (`syntara/cli.py`)**: `models list|get|search|run`, `chat`
  (streaming REPL or one-shot), `agents run` / `agent`, `serve`, `health`,
  `profile`, `project list|create|get|delete`, `backup create|list|verify|restore`;
  `--json` output and stable exit codes (0 success, 1 runtime error, 2
  usage/unsupported). Model download/lifecycle and benchmarking remain
  engine-side (`./syntara bench|tune|convert`); the CLI reports that clearly
  instead of faking a backend.
- **Tests**: new stdlib `unittest` suite (45 tests) running the SDK, CLI,
  store and agent loop against a mock of the local gateway.

## [1.12.0] — 2026-09-20

81 pull requests since v1.11.0. A new way to ask a model a closed question,
a redesigned dashboard and landing page, and a long run of small failures
that used to answer 500 or die on a locale.

### Brio mode: score a closed set instead of generating

- **#1632**: brio mode, on all nine engines. Hand the engine the options an
  answer is allowed to take and it reports the probability of each one
  instead of writing the answer: the option tokens are read, not sampled,
  so `completion_tokens` is 0 and no reply can fall outside the list. It is
  opt-in per request through two `SUBMIT` keys, `logprobs=k` and `pin=1`;
  without them every frame is byte-identical to before, which is asserted
  per engine rather than claimed. `max_tokens=0` became legal, but only
  together with `logprobs>0`.
- The shared contract is three headers: `decode_batch.h` for the logprob
  tail, `serve_codec.h` for the wire, and `pin_pool.h` for nested state
  snapshots, so a request can keep one photograph of the shared
  instructions and a deeper one of the instructions plus the question. With
  one level the question is re-read once per option; with two, four items
  cost 176 tokens instead of 496.
- `kv_prefix_holds()` is the guard that makes the snapshots safe: a
  snapshot is reused only when the prefix record still holds the same ids,
  because a K/V bank can be dropped between two options.
- Exactness is measured, not asserted: the logprobs read from a snapshot
  match a cold recomputation to 0.00e+00 on all nine tiny fixtures, and on
  the two real checkpoints available (qwen36 at 22 GB and DeepSeek V4.1
  Flash at 476 GB).
- Three clients: `POST /v1/brio` on the gateway, `/brio` in `syntara chat`,
  and a page in the dashboard. `docs/brio.md` has the request, the reply,
  the normalisation choice and the cases where the mode does not help.
- The endpoint takes three forms. `options` is one closed question.
  `questions` is many questions on one state, each with its own options,
  with the state photographed once and the snapshots ordered by the server.
  `schema` is an object of field to allowed values: the server writes the
  JSON skeleton and fills it one field at a time, so the object is valid by
  construction and every value is one the caller allowed, each with its own
  probability and entropy. Both were measured before they were exposed: the
  5.7x and the 2.4x above are these two forms.

### The dashboard and the landing page

- **#1633**: the web dashboard is redesigned around a workspace and a
  navigation dock, with a brio page that reads a document once and asks it
  several questions, each with its own option set, and a light and dark
  theme.
- **#1635**: the landing page lists the models as a searchable list instead
  of a card grid, gains a brio section, and gets a light and dark theme
  built on the mechanism proposed in #1551. The shipping version and the
  family names are generated from `c/version.py` and `c/family_registry.py`,
  so the page cannot claim eight families again while nine are running.
  The hero plays a recorded session rather than a mock-up.

### Performance

- **#1477**: one routed-expert kernel, `expert_ffn.h`, shared by the MoE
  engines and used by qwen36 first: int4 kept planar in RAM instead of
  unpacked to int8, and two OpenMP regions per layer instead of three per
  expert. 12.8 to 15.7 tok/s with the resident set down from 29 to 17 GB,
  output identical.
- **#1424**: a CUDA VRAM tier for Qwen3.8-Flash-Next, 43 % on one 8 GB card
  and 60 % on two.
- **#1553** and **#1558**: the previous turn's KV is reused instead of
  re-prefilling the transcript, on qwen36, olmoe and DeepSeek V4.1, with a
  resumed prefill that is exact.
- **#1521** and **#1524**: the mHC mix and the KDA convolution and head
  loops run in parallel, bit-identical, for 3.9 % and 3.0 %.
- **#1517**: the four engines that never sized their OpenMP team now do.
- **#1522**: the DeepSeek V4.1 expert stream can be read from more than one
  drive; **#1455** weights glm53 expert reads by disk and honours
  `SYNTARA_MODEL_MIRROR`; **#1543** fixes the V4 mirror cache on unified memory.
- **#1495**: less overhead in the sparse router's top-K selection.

### Fixed

- Requests that answered `500 engine failed` and now answer properly:
  a non-object `json_schema` (**#1587**), an unpaired surrogate escape
  (**#1589**), a non-object `tool_choice.function` (**#1598**), and a tool
  call whose arguments are not an object.
- **#1595**: the grammar draft walker switched itself off after about sixty
  repetitions. **#1596**: a nested array schema doubled the compiled
  grammar at every level.
- **#1483** and **#1514**: olmoe, inkling and glm53 refuse an over-long
  prompt with `CONTEXT_EXCEEDED` instead of failing late.
- **#1549**: the lazy shard-mapping table in `st.h` was published without
  synchronisation and glm53 reached it from an OpenMP region.
- **#1557**: a truncated multibyte tail made the qwen36 tokenizer read past
  the prompt. **#1530**: an integer overflow check in `kimi_k3.c`.
- **#1631**: `syntara serve` reaches the expert-history save when it is stopped
  with SIGTERM, not only on Ctrl-C. **#1628**: the expert grid is resent
  after every turn, so the dashboard stops showing the cold snapshot
  forever.
- **#1608**: `syntara doctor` matches core tensor roles by component instead of
  by one family's spelling.
- **#1526**, **#1584**, **#1585**, **#1536**: the planner, the auto-tuner
  and the registry agree about which engine is running, and stop advising
  GLM-only knobs on every family.
- **#1489**: `syntara bench` ran the GLM engine on any model. **#1503**: every
  engine is handed its model directory through `SNAP`. **#1486** and
  **#1488**: a directory without `config.json` names no engine, and
  `syntara convert` refuses an output directory that already holds one.

### Windows, macOS and locales

- **#1515**, **#1560**, **#1561**, **#1562**, **#1516**: the chat, `syntara
  run`, `syntara tune` and the datapoint harness no longer die when an engine
  line, a prompt or a dash does not fit the console code page.
- **#1537**, **#1579**, **#1535**: the qwen36 CUDA_DLL build on Windows gets
  its tier, is recognised, and the device probe loads the backend before
  counting devices. **#1563**: the Inkling dense int4 converter finishes.
- **#1599**: MacPorts libomp built every macOS engine single-threaded.
  **#1548**: Metal falls back to `MTLCopyAllDevices` when there is no
  system default device. **#1504**: olmoe measures available RAM on macOS
  and Windows too.

### Diagnostics

- **#1494**, **#1506**, **#1512**: `PROF` reports block time, head time,
  matmul, attention and lm_head, at microsecond resolution, on deepseek_v4,
  olmoe and qwen36. **#1555**: `CONSIST=1` checks prefill against decode.
- **#1482**: configurable generation statistics in `syntara chat`, with exact
  token throughput when the server reports it.
- **#1468**, **#1487**, **#1480**: a failure in the MoE step, a missing core
  tensor and duplicate tensor names are diagnosed by name instead of by a
  generic message.

### Docs and licence

- **#1540** and **#1541**: the copyright holder is named and a `NOTICE` file
  is added.
- **#1294**: a reproducible benchmarking protocol; **#1508**: a GPU-backend
  datapoint needs a correctness line to be accepted.
- **#1471** and **#1473**: the expired Discord invite is replaced in all
  four READMEs and on the site.

## [1.11.0] — 2026-09-13

56 pull requests since v1.10.2. A ninth model family, five real bugs closed
across four engines, and the two platforms the C tests never built on now
building them in CI.

### A ninth engine: DeepSeek V4.1 Flash

- **#1453**: DeepSeek V4.1 Flash (552B, 510 GB on disk) runs on a CPU box
  streaming experts from an SSD, with no conversion: the released checkpoint
  is read natively, fp8 dense with 32x32 ue8m0 tiles and fp4 experts whose
  layout is byte-identical to the mxfp4 the Kimi K3 engine already reads.
  Everything in the architecture that is not V4 is in: Engram (two n-gram
  memories of 384M rows, 203 GB, that never enter RAM), the DSA indexer with
  its two-level candidate source, hyper-connections, the compressor, the
  32-layer vision tower with its aligner, DSpark speculative decoding (3
  stages, blocks of 5, verified in one batched forward with a rollback for
  the rejected rows) and tool calling in the checkpoint's own DSML format.
- Held token-exact in CI against a torch-only CPU reference
  (`c/tools/dsv41_ref.py`, written because the vendor's own forward needs
  tilelang GPU kernels), at three cache capacities, on a short and a
  40-token prompt, under all three speculative modes; the vision tower is
  matched to 5e-06. The CI also asserts that the vendor's index-key
  republication policy and the tidy reading disagree, so the shipped default
  cannot be "corrected" by accident (`V41_INDEX_OWNER`).
- Measured on the released checkpoint, cold, caches dropped before every run,
  same prompt and seed: a turn went from 78.7 s to 25.1 s during the work
  (0.305 to 0.957 tok/s) through batched expert reads (`V41_READ_DEPTH`,
  default 8 is the measured knee), attention matrices read once per block of
  positions instead of once per token, and an expert-major MoE. Every step
  is bit-exact against what it replaced. A five-turn chat session runs at
  1.14 to 1.58 tok/s; an `image_url` part goes through the gateway into the
  vision tower on the same engine.
- Two ways of hiding the expert reads behind the matmuls were built,
  measured worse, and removed; both are written up in `docs/deepseek-v41.md`
  with the numbers, so the next attempt starts from them.
- `syntara chat`, `syntara serve` and `syntara web` work; `syntara run` is deliberately
  unwired for this family, as for qwen36 and qwen38. Per-turn accounting is
  behind `V41_STATS`, off by default, so the chat stays clean.

### Fixed

- **#1390** (@crichalchemist): the qwen36 GPU tier's `qt_fill_wait` returned
  when the upload queue was empty, but the uploader frees the ring slot at
  dequeue, before the backend copies anything, so the warmstart freed the RAM
  int8 copy of experts still in flight. An in-flight count that the uploader
  decrements only once the slot is resident (#1360).
- **#1434** (@njloof): `fmt=0` is raw f32 and has no scale array, but the
  Metal sizing helper returned a per-row scale size for it, so
  `syntara_metal_matmul` wrapped a NULL pointer and segfaulted inside
  `newBufferWithBytes`, or silently produced all-zero output when the size
  happened to be a page multiple. The kernel no longer applies a scale for
  `fmt=0`, and a fail-closed guard sized off the same helper falls back to
  the CPU path for any format that needs scales and got none.
- **#1389** (@bherald): GLM-5.3 teardown leaked the lazily allocated dashboard
  HITS table.
- **#1461**: `syntara cluster worker` could never start without an explicit
  `--cap`: the default is `None`, and `str(None)` reached the engine's
  argument check as the literal `"None"` (#1452). The worker now resolves the
  cap the way every other launcher does.
- **#1460**: olmoe's serve-mode `PROF` line published five literal zeros, so
  `/profile` reported `expert_disk_s = 0.0` on turns where the expert reads
  were the workload. The disk phase is measured now; the other four fields
  stay zero because they are unmeasured, not because a guess would look
  better (#1449, half of it).
- **#1445**: olmoe's `--ram` was inert and "no `--cap`" meant a constant eight
  slots per layer regardless of memory; the cap is derived from the RAM budget
  (#1443). On the reporter's box a 2,291-token prompt went from 675 s to 353 s
  with no flags (#1442).
- **#1377**: available RAM is measured on every platform (glm53 read
  `/proc/meminfo` unconditionally, so on Windows and macOS it read 0 and the
  expert budget collapsed to 1 GB, which is how `syntara tune` went OOM in
  #1375), and the Windows commit limit is respected.
- **#1381**: the context ceiling is announced, a request that cannot be
  honoured is refused up front, and the number reported is the right one
  (#1376).
- **#1393**: GLM-5.3 replies always start inside the think block (#1278).
- **#1414** (@dajiaohuang): the GLM-5.3 serve loop honours `CANCEL` while the
  turn is still running (#1332).
- **#1423** (@kreuzzelg): the lazy HITS table is built privately and published
  under a lock in qwen36, kimi_k3, glm53 and qwen38; the parallel warmstart
  segfaulted on first touch about one run in twelve (#1422).
- **#1404** (@Petsku01): the qwen36 tier offers int8 experts on the decode
  path (#1391). **#1388** (@crichalchemist): `QT_MAX_ROWS` replaces seven
  literal 32s that had to agree, and the int8 copy is freed by ownership
  rather than by format.
- **#1421** (@bherald): `syntara` no longer overwrites an explicit
  `CUDA_EXPERT_GB` when it decides to place the dense trunk on the card.
- **#1244** (@Unknown-Findout): the CUDA expert tier is charged real VRAM, not
  logical bytes (#687). **#1394**: the VRAM prefix is priced per row, not at
  the container's widest (#1351). **#1410**, **#1411**: on a single GPU the
  VRAM prefix is sized from the VRAM budget and the measured headroom, not
  from the RAM pin plan capped by the LRU reserve (#1409, #1405).
- **#1447** (@trigger2k20): `syntara mirror verify` accepts a complete mirror
  copied by other means, with no receipt, and fails closed on a short or
  corrupt shard.
- **#1456** (@trigger2k20): the planner reports `memory.unified` from the
  host, not from whether the selected engine has a placement-capable GPU, so
  a CPU-only engine on Apple Silicon no longer reads as non-unified; and
  `syntara tune` stops suggesting `DRAFT`/`PIPE`/`PIN`/`NUMA` to glm53, which
  ignores them.
- **#1396** (@dmoraesrs): the web reasoning selector drops "Medium" for
  GLM 5.3, which the engine renders identically to "High".
- **#1428**, **#1435** (@iiEliJas), **#1433** and **#1432** (@texasich),
  **#1440**, **#1459**, **#1458** (@trigger2k20), **#1463**: `setenv` visible
  to `getenv` in-process on Windows, `malloc_trim` guarded to glibc so the
  engines build on musl, a missing bench recipe restored, the per-test
  `_putenv_s` helpers dropped, tests including `compat.h` directly, and
  Clang warnings cleaned up.

### Added

- **#1462** (@trigger2k20): an opt-in Metal path for GLM-5.3-Flash's routed
  experts on Apple Silicon (`SYNTARA_METAL=1`): gate, up, clamped SwiGLU, down
  and the route-weighted scatter on the GPU, CPU path unchanged when Metal
  is off. Validated against the CPU implementation to 2.8e-09 and measured
  on an M4 Max: 0.469 to 0.621 tok/s at 32 tokens, up to 2.15 tok/s with
  the expert cache tuned. Also fixes `syntara run --cap N` being silently
  ignored on the glm53 one-shot path.
- **#1457** (@trigger2k20): GLM-5.3-Flash feeds the shared routing telemetry
  and writes `.syntara_usage`, so usage-driven placement and partial-mirror
  planning have data for it.
- **#1454** (@yuripourre): the qwen36 GPU tier compiles with `HIP=1`.
- **#1399** (@SebaWag): `TRUNK_RESIDENT_LAYERS=N` streams the dense trunk
  through mmap (#826).
- **#1361**, **#1374** (@kreuzzelg): the qwen36 dense trunk places itself
  (`SYNTARA_PLACE=auto`, priced in bytes saved per byte of VRAM), fp8 streaming
  mode, VRAM accounting at allocator granularity, thread affinity, `SYNTARA_GPU`.
- **#1383**, **#1385**, **#1386**, **#1387**: Brain and Profile tabs (EMAP,
  HITS, PROF) on every engine. **#1382** (@dmoraesrs): a reasoning depth
  selector in the web UI (#1311).
- **#1407**, **#1408**, **#1406**: CI builds the portable Windows CUDA DLL and
  publishes it as an artifact; the Makefile refuses the 32-bit `cl.exe` before
  nvcc runs (#1405).
- **#1436**: CI builds against musl (Alpine) and compiles the environment
  tests on Windows, the two holes that let #1430 and #1420 ship.
- **#1360** (@kreuzzelg): tier invariants on the fake backend, and the
  reservation leak they found. **#1419**, **#1415**, **#1418**
  (@dajiaohuang): the V4 and fp8 test harnesses build on Windows.
- **#1439** (@bherald): the planner tests no longer materialise four 3 GB
  zero-filled payloads. **#1358** (@monotophic): a raw-evidence adapter for
  the scoring corpus. **#1238** (@ZacharyZcR): reproducible performance
  records are validated.

### Docs

- **#1446**: the qwen36 `--ram` section said the engine does not stream at
  all. **#1392**: Azure GLM-5.2 benchmark rows (#1379, #1380, #1384), the rANS
  cross-reference (#1273), and the int8 probe pinned in CI (#1331).
- **#1427** (@ZH1995): README.zh-CN formatting. **#1438** (@iiEliJas): the
  `malloc_trim` comment.

## [1.10.2] — 2026-09-06

Patch release. Three of these fixes answer reports made against 1.10.1 in the
days after it shipped.

### Fixed

- `syntara convert` picks the converter from the checkpoint's `config.json`. It ran
  GLM-5.2's converter on everything; on GLM-5.3-Flash that quantized the nested
  embedding and the engine refused the result hours later inside `syntara web`.
  An option the target converter does not take is refused, not dropped (#1368,
  #1369). The converter also refuses a checkpoint it cannot serve, with a
  per-family pointer (#1305).
- `syntara doctor` no longer reports two missing core tensors on a healthy
  GLM-5.3-Flash: it matches roles, prefix-agnostically, instead of GLM-5.2's
  literal names (#1365, #1366).
- The release archive ships every file `syntara` reaches: `iq3_pack.py`, its grid
  data file, and `tools/convert_glm53.py`, which had never been packaged
  (#1359, #1364).
- The RSS guard counts anonymous memory, not reclaimable page cache, so a mapped
  container no longer evicts experts to free memory it was not using (#1350).
- `serve` honors CANCEL while a turn is still running (#1336), and the
  disconnect scenario is built rather than hoped for (#1329).
- Metal: bit-exact fp8-e4m3 decode (#1346). Qwen3.6: tokenizer merges in both
  spellings (#1319). macOS: Homebrew prefixes found when `brew` is off the PATH
  (#1320). DeepSeek V4 on macOS: real CPU and memory in HWINFO (#1308).
- `syntara doctor` omits the GPU plan for a CPU-only engine (#1322); a missing core
  tensor explains itself on every fatal path (#1318); GLM-5.3-Flash `--no-think`
  is the template's lowest effort level, not a shape of ours (#1327).
- GLM-5.3-Flash `serve` can use the 16 KV slots the engine has; the registry
  declared 1 (#1283).
- `image_url` local reads: `..` is refused, and with `SYNTARA_IMAGE_ROOT` set a
  path must resolve inside it, so an authenticated client of a non-loopback
  server cannot read arbitrary files through the image API. Error messages no
  longer confirm a path or its permissions (#1354).

### Changed

- The GLM family is named `GLM-5.2/5.3`: the two checkpoints share the base
  model and cannot be told apart from their configuration (#1367).
- DeepSeek V4 Flash REAP-150B (85 GB, 132 of 256 experts) loads with the same
  engine (#1310), is documented, and is announced by its measured geometry
  rather than the official checkpoint's 284B.
- The qwen36 VRAM tier promotes int8 experts instead of reserving for nothing
  (#1334), and the three tier bugs that surfaced with it are fixed: an `is_x`
  overrun with two or more GPUs, a shutdown that could hang, and a
  use-after-free on int8 containers (#1339, #1340, #1341, #1344). Kimi K3
  stops paying for a DSA indexer nothing reads (#1335).
- Opt-in: `SYNTARA_MAP_EXPERTS=1` serves experts through a per-shard file mapping
  (#1325). Off by default; output is byte-identical either way.

### Docs

- Windows DeepSeek V4 users are led to the release launcher (`syntara.cmd`)
  instead of a source build (#1291).

### Build and CI

- CI workflows run with `contents: read`, and third-party actions are pinned
  by commit SHA (#1354).
- Makefile lists the headers each engine includes as prerequisites (#1284,
  #1349). Site and READMEs carry the eight families with real RAM figures under
  a contract test (#1302).

## [1.10.1] — 2026-08-31

Packaging repair for the prebuilt archives; no engine changes.

## [1.10.0] — 2026-08-31

### A seventh engine: Qwen3.8-Flash-Next

- Added complete text-only inference for the official Qwen3.8-Flash-Next FP8
  checkpoint: four-stream Gated Residual, Gated DeltaNet, Qwen Sparse Attention,
  pageable hashed n-gram embeddings, top-10 routed MoE, and the shared expert.
- The original 131 safetensors shards run directly. Vision and MTP are not
  loaded or advertised; tools and non-text gateway content are refused.
- Added family/planner/doctor/build/release integration and a pinned upstream
  tiny oracle covering sparse selection, cached decode, LRU eviction, and
  sanitizer runs.
- Kept native FP8 expert payloads and normalized scale banks bounded, added
  cache-sized parallel demand loading, and made prompt MoE execution
  expert-major with bounded shared-expert and causal DeltaNet batching.
- Added exact single-slot hybrid prompt-prefix reuse across QSA, DeltaNet and
  PLE state, with persistent state and bounded workspace reflected explicitly
  in planner RAM accounting.
- Added the boundary-only Qwen3.8 Edge adapter and the seventh-family real
  Edge -> Segment -> Edge oracle gate without loading transformer, vision or
  MTP tensors into the Edge process.

## [1.7.0] — 2026-08-19
71 pull requests since v1.6.2. A sixth model family with its GPU tier, a
rebuilt expert-matmul path, and the CI that would have caught the class of bug
we shipped twice.

### A sixth engine: Qwen3.6-35B-A3B — CPU and GPU
- **#712** (@kreuzzelg) — hybrid Gated Attention + Gated DeltaNet + streaming
  MoE, in `c/qwen36.c`. Pre-converted containers published (int4-gs64
  recommended: cosine to the int8 anchor 0.98777 → 0.99313, KL 0.109 → 0.080
  vs per-row). The engine takes any architecture-identical checkpoint
  unchanged — KAT-Coder v2.5 runs on it with no code path of its own.
- **#713** (@kreuzzelg) — CUDA VRAM expert tier with heat-based placement
  across GPUs: **1.44 → 10.05 tok/s (7.0×) on 2× 8 GB cards, output
  bit-identical to CPU** (`cmp` over the full 200-token generation), measured
  cold with no heat table. A `qt_ready()` gate keeps CPU-only builds from
  allocating the packed int4 buffers they never read: **7.33 GB saved**.

### The expert matmul path, rebuilt (all bit-identical)
- **#1071 / #1075 / #1076 / #1077** — activation quantization hoisted to layer
  level across GLM, Kimi K3 and DeepSeek V4: the same vector was being
  re-quantized ~16× per layer, serially. Removes ~5.2 ms/token of serial time
  and every per-call `malloc` from the hot path.
- **#1079 / #1086** — **K1: plane-nibble int4 layout + unsigned-VNNI dot.**
  Storing element *k* and *k+32* in one byte deletes the unpack, and since
  nibbles are stored unsigned, `dot(v,x) = dot(u,x) − 8·Σx` feeds `vpdpbusd`
  natively. 8 uops per 64 MACs instead of 32: **1.45–2.65× on the IDOT
  kernels**, zero bytes added.
- **#1088** — **K2: 1×4 union tile.** The prefill union hands each expert
  2–16 rows; the weight block's load+mask is now paid once per four rows
  instead of once per row: **2.67–3.10× at S=4** (peak 253 GMAC/s).
- **#1093** — parallel silu and the down-side activation hoist.
- **#1094** — **K1b: grouped planar IDOT for gs64 containers** (`IDOT_GS=1`,
  opt-in): the recommended container format could not reach the integer
  kernels at any batch size before this.
- **#1082** (@outtodata) — `FUSED3=1` opt-in fused AVX2 expert matmul.

### Streaming and I/O
- **#1097** — DeepSeek V4 expert-loader pool default 3 → 9 lanes:
  **1.41× decode** on the real V4-Flash checkpoint (8 interleaved runs on a
  quiet 25 GB box). `V4_LOADER_LANES` still overrides.
- **#1056** (@dcutugno) — DeepGEMM sm120 headers fetched at a pinned commit on
  first build: 2.5× prefill on sm120 with nothing vendored in-tree.
- **#988 / #1054 / #1055** — DeepSeek V4 CUDA tier and dual-SSD mirror.

### Correctness and CI
- **#1083** — **ARM CI job** (`ubuntu-24.04-arm`) plus an integer-kernel
  bit-exactness gate that runs on both ISAs. Every tiny-oracle job ran on x86
  before this, so NEON-divergent paths were invisible — which is how the IDOT
  defaults below shipped. Closes #1081.
- **#1044 / #1080** — IDOT made opt-in in olmoe and inkling: the fast path is
  x86-only and quantizes activations, so the same model produced different
  tokens on x86 and ARM by default.
- **#1109** (@SebaWag) — ARM64 dotprod probed by *compiling* the intrinsic:
  GCC 11 defines `__ARM_FEATURE_DOTPROD` for a base it cannot emit
  `vdotq_s32` for. Fixes #1104.
- **#1111** — `__syncwarp()` after `grouped_s4_wmma`'s store (reported by
  @monotophic with `compute-sanitizer` evidence). Fixes #1099.
- **#1073 / #1074** (@bherald) — Kimi K3 cancels prefill between layers
  instead of holding the engine for a minutes-long prompt; cancelled requests
  no longer count as completed.

### Apple Silicon
- **#790 → #1113** (@RDouglasSharp) — **Metal backend for Kimi K3**: KDA state and
  window buffers aligned, wrap-once buffer cache, CPU-side MLA KV cache. 1.7×/2.4×
  on the compute-bound phases (KDA attention + projections dispatched to the GPU);
  MoE experts stay on the CPU. Kimi K3's first GPU backend.

### More correctness fixes
- **#1098** (@monotophic) — `__syncthreads()` missing from the absorb softmax
  reduction, with a determinism test that reproduces the hazard.
- **#1101** (@monotophic) — allocation and `snprintf` results checked on the
  checkpoint-load path (#798).
- **#1100 / #1108** (@monotophic) — fmt=8/fmt=6 scale-byte accounting in
  `tensor_bytes`/`tensor_free`, and `weights_owned` set before the host-to-device
  copy so a failed upload frees its buffer. Each ships with its own regression
  test; all four of this contributor's CUDA fixes landed in this release.
- **#1122** (@ZacharyZcR) — `USAGE_SAVE=0` honoured in every engine (#1039): the
  history was loaded but written back anyway, which quietly contaminated any A/B
  that shared a usage file between arms.
- **#1121** (@ZacharyZcR) — LRU victim selection now respects a lowered `ecap`
  (#1034): after an RSS-guard reduction the cache kept evicting against the old
  capacity.
- **#1123** (@ZacharyZcR) — the v1.6.2 warning-cleanup patches landed (#1032).
- **#1106** (@monotophic) — duplicate tensor names across indexed shards are now
  refused rather than silently resolved to one of them (untrusted containers).

### Interfaces
- **#829** (@aaristov) — GPU-vs-fallback counters and chat status made visible in
  `syntara serve`: the tier's behaviour is now observable instead of inferred.
- **#1095** (@benmaster82) — OLMoE planner geometry adapter, and **#1103**
  (@SebaWag) — Kimi K3, Inkling and DeepSeek V4 adapters with 23 tests: every
  family now has real planner geometry, so `syntara plan` stops guessing (#1066).
- **#1096** (@terrizoaguimor) — DeepSeek V4 serve framing on the shared codec,
  completing the codec migration across OLMoE, Kimi K3 and V4.
- **#1063 / #1068** (@terrizoaguimor) — model families are registry-owned:
  `syntara`, the gateway, `doctor` and the planner read one descriptor table.
- **#1087 / #1090 / #1096 / #1116** (@terrizoaguimor) — a shared serve framing
  codec, now adopted by **every engine**: OLMoE, Kimi K3, DeepSeek V4 and
  Inkling (whose audio payload rides as an opaque extension). Each migration
  landed behind a byte-exact wire-transcript freeze, so the gateway contract is
  provably unchanged. Byte framing had been duplicated five times, which is how
  Windows binary mode silently disappeared from sibling engines (#748).
- **#1036** (@lineape) — distributed expert workers (LAN, opt-in via
  `CLUSTER_WORKERS`).
- Planner: DeepSeek V4 expert naming now recognized, so `syntara plan` and
  `syntara doctor` stop counting every routed expert as dense (fixes #1110).

## [1.6.2] — 2026-08-14
Security release: **six privately-reported memory-safety issues fixed**, all reachable
from attacker-controlled input (malicious model file / `config.json`, or the kimi_k3
SERVE stdin). Every fix validates at the trust boundary — no behavioural change on
well-formed models or requests. Advisories: GHSA-gf38-c8fx-ppvv (kimi_k3 SERVE OOB
write), GHSA-2qrj-xjmh-mv74 (json.h OOB read), GHSA-w696-h9p7-6rgc (inkling audio
OOB), GHSA-7654-r78q-vc3r (deepseek_v4 indexer OOB R/W), and two more in the same
class. See the GitHub Security Advisories for details.

## [1.6.1] — 2026-08-13
- `--allowed-host '*'` lets an operator reach a public bind deliberately (#990, #993)
- OLMoE streaming no longer drops the answer into the reasoning channel (#984, #985)
- chat reasoning-channel fixes and pty test hardening (#980)

## [1.6.0] — 2026-08-12
**If you are on v1.5.0, update:** it shipped a performance regression on GLM-5.2
(#856), left up to ~60 GB of RAM unused with a 13-point expert hit-rate loss (#885),
and broke Kimi K3 outright on some machines (#888).
- #869 — the planner priced every expert row at the container's *widest* width;
  mixed-width containers had their cache silently halved
- #914 (bherald) — pin budgets accounted correctly
- prefill batch-union: each distinct expert is read **once** per chunk

## [1.5.0] — 2026-08-05
51 pull requests from 15 contributors.
- **Fifth engine: DeepSeek V4 Flash** (@DrewZt, #165) — MLA + DSA sparse attention,
  43 layers, 256 routed experts + 1 shared, top-6; official checkpoint streams with
  no conversion (fp4 experts, fp8-e4m3 dense with UE8M0 block scales)
- #839 — the rows16 fp4 fast path no longer requires AVX-512: consumer Intel/AMD
  CPUs since Alder Lake get the fast path

## [1.4.0] — 2026-08-01
162 commits, 29 pull requests (25 from contributors).
- **Release archives now contain every engine** — v1.3.0 archives shipped `c/syntara`
  alone while the README promised four families (#720); `inkling` and `kimi_k3` are
  built, packaged and smoke-tested per platform
- Third GPU backend lands

## [1.3.0] — 2026-07-29
Three MoE families on one engine, 744B → 2.8T.
- **Kimi K3** (#676) — 2.8T/104B active: KDA + gated-NoPE-MLA + AttnRes + LatentMoE,
  streams Moonshot's QAT MXFP4 experts straight from the original HF shards
- **Inkling** — a 975B model answers on a 25 GB machine

## [1.2.0] — 2026-07-28
- GB10 / DGX Spark unified-memory OOM fix (#653); AMD/ROCm recognized by `doctor`
  and `resource_plan` (#662, #663)
- AVX2 `matmul_e8` — fmt=6 was 92% of decode on the scalar kernel (#654); native
  SIMD fmt=6 encoder, 15× over numpy
- chat stop-set fix (#633/#381), async packed-int4 parity (#632), stable KV slot
  per conversation (#634, #639)

## [1.1.1] — 2026-07-23

A same-day patch release. **Windows users on v1.1.0 should upgrade**: Microsoft
Defender flags the v1.1.0 Windows binary, and the cause was ours.

### Fixed

- **107 KB of zeros were shipped inside every binary** (#527, #532) — and that is
  what antivirus ML heuristics were reacting to. `static GrDraft g_grd={.max=24};`
  looks harmless, but `GrDraft` is ~107 KB (the grammar's 1024 static rules plus the
  PDA walker) and **any** initializer moves the whole struct out of `.bss` and into
  `.data`, writing 106,848 bytes of near-zero-entropy data into the file — in a
  *writable* section, which is the classic shape of an unpacking buffer for a packed
  payload. Section forensics against v1.0.0 (clean on the same Defender definitions)
  isolated it: identical toolchain, identical PE layout, `.data` 1,840 → 108,752
  bytes. A Windows build with the fix scans clean where v1.1.0 does not. Every
  platform's binary also gets smaller: the Linux engine drops 474,904 → 368,016
  bytes, **-22.5%**.
- **`python3 openai_server.py` was broken on a clean checkout** (#526) — the gateway
  still looked for an engine named `glm` after the #391 rename. It resolves
  `syntara`/`syntara.exe` first now, falling back to `glm` for older trees.
  `syntara serve` was unaffected. Spotted by @RDouglasSharp while debugging #488.

### Added

- **Anthropic Messages API** on `/v1/messages` (#343, #525) — clients that only speak
  to Anthropic endpoints, Claude Code above all, now work against syntara with no
  shim: same port, nothing to enable. It is a translation layer over the same
  generation path, so tools, streaming and the KV cache behave exactly as on
  `/v1/chat/completions`. Covers system prompts, `text`/`tool_use`/`tool_result`
  blocks, `input_schema` tools, every `tool_choice` mode, the full named-event SSE
  sequence with protocol `ping` keepalives, `stop_reason` mapping, extended thinking,
  and `x-api-key` auth (`Bearer` still works). `stop_sequences`, `top_k` and non-text
  blocks are refused explicitly rather than silently ignored.
- **`SHA256SUMS.txt` published with every release** (#530) — verify a download is
  exactly what CI built from the tagged source.
- **The Windows engine is uploaded as a CI artifact** (#532) — an antivirus report can
  now be verified on a pull request instead of only after a release is published.

### Changed

- **Docs: "Get started" now starts by getting the program** (#521). The README told
  newcomers to download the 372 GB model *before* it told them how to obtain syntara —
  and for Linux/macOS it never told them at all. New order: get syntara (prebuilt
  archive or build from source) → get the model (372 GB stated up front) → run it.
  The obsolete "rename the engine to `glm.exe`" step is gone; archives have shipped a
  plainly-named `syntara.exe` since #508. Applied in all four languages.

## [1.1.0] — 2026-07-22

A community release. 27 pull requests from more than 20 contributors, 216 commits since
v1.0.0. Most of what follows was found, measured, or fixed by people who do not work on
this project and had nothing to gain from it.

### Added

- **AMD GPU support (HIP/ROCm)** (#339) — single-source `backend_gpu_compat.h` with a WMMA
  dispatch gate, so one codebase builds for CUDA and HIP. Validated on an RX 9070 XT
  (RDNA4, ROCm 7.2): token-exact against CPU on a real fmt=4 gs64 container, with resident
  dense *and* with routed experts in VRAM, plus a fail-injection control proving the GPU
  actually executed the work.
- **Dual-SSD streaming** (`SYNTARA_MODEL_MIRROR`, #421) — read the model from two drives at
  once, roughly doubling streaming bandwidth on a disk-bound host.
- **N-drive shard split** (`SYNTARA_MODEL_DIRS`, #469) — capacity aggregation: run a container
  no single drive can hold, spread across several with no duplication.
- **fmt=5 (int3-g64)** (#168) — 3-bit weights with per-64 group scales: measured 3.3x lower
  outlier-row error than per-row int4 at 25% fewer bytes.
- **fmt=6 (E8/IQ3 lattice)** (#465) — CPU decode kernel and dispatch; index codec tooling (#458).
- **`tools/try_tool_calling.py`** — dependency-free two-turn tool-calling probe that doubles
  as a smoke test.

### Fixed

- **Tool calling in coding clients** (#401), root cause found, in two parts:
  - **#506** — the engine capped prompt encoding at `CTX-2`, and the tokenizer stops dead at
    its limit *without reporting anything*. A prompt longer than the context was therefore
    silently truncated to its first `CTX-2` tokens and answered anyway. With the 4096 default
    that is 4094 — exactly the `prefill 4094` in the field report. The dropped tail was the
    tool instructions and the user's actual turn, so the model emitted a bare `<` and stopped;
    and because clients append to the *end* while truncation keeps the *head*, every retry
    re-sent a byte-identical prompt. Now refused with a 400 `context_length_exceeded`.
  - **#505** — a tool call whose closing `</tool_call>` never arrived was dropped whole,
    because the parser required both tags. Now recovered when unambiguous, on both the
    streamed and non-streamed paths.
  - **#437** — non-EOS role markers were armed as hard stops in serve mode and cut generation
    the instant a tool block started.
- **Grouped-int4 (fmt=4) produced garbage output on CUDA** with `CUDA_DENSE=1` (#298) — the
  dense and attention kernels applied per-group scales as if they were per-row. Hardware-verified.
- **OpenMP tuning re-exec preserved the CPU affinity mask** (#476), jailing every thread onto
  one core when `OMP_PROC_BIND`/`OMP_PLACES` were set: roughly a 20x slowdown.
- **Pilot eviction guard dropped ~100% of speculations** once the cache filled (#497),
  collapsing `PILOT_REAL` to a hint-only path.
- **Silent budget clamp** capped the CUDA expert tier at ~109 experts regardless of
  `CUDA_EXPERT_GB` (#495).
- fmt=4 guard at the per-row-only CUDA entry points (#464/#470); `SYNTARA_CUDA_MTP=1` and
  `SYNTARA_CUDA=0` are now honoured over implicit defaults (#468).

### Security

Threat model: model files come from mirrors that are not trusted.

- **#368** — server hardening, JSON and tokenizer parser hardening, build flags, downloader
  and dependency pinning.
- **#413** — the quant layout is resolved *and* validated against the on-disk byte counts
  (unknown layouts are refused rather than falling through to int2), shape-product overflow
  is rejected, and the olmoe dtype-3 path no longer trusts a crafted `nbytes` (heap overflow).

### Performance — all byte-identical

- **#481** +4.7x on the MLA-absorb score and value-mix reductions
- **#477** +13% decode on AVX-512 (`qt_addrow` / `qt_matvec_rows`)
- **#475** +11.6% with opt-in `XEXP=1` (one OpenMP region per expert block at S=1 full residency)
- **#473** +5.5% int4 IDOT at S=1 on AVX-512 VNNI

### Changed

- `glm.c` is now `syntara.c` plus header modules (#391); `make glm` remains as an alias.
- Serve stage 2 (#192): `response_format`, per-request grammars, grammar-forced drafts.

### Upgrade notes

- **`CTX` still defaults to 4096.** Coding clients send far more than that in a single system
  prompt. Use `CTX=32768`. Before this release an over-long prompt was silently truncated;
  now you get a clear 400 instead.

## [1.0.0] — 2026-07-19

First tagged release. The engine has been running in production since late June
2026; this tag marks the baseline for semantic versioning going forward.

### Highlights

- **GLM-5.2 (744B MoE)** runs on ~25 GB RAM in pure C, streaming experts from disk
- **Three-tier placement**: VRAM (hot) / RAM (warm) / NVMe (cold), with a learning
  cache that pins your workload's hottest experts automatically
- **CUDA backend**: multi-GPU expert tier, dense tensor distribution, batched
  ragged attention, resident pipeline (`SYNTARA_CUDA_PIPE=2`)
- **Metal backend** (Apple Silicon): batched expert SwiGLU + fused decode attention
  on unified memory GPU
- **MTP speculation**: native GLM-5.2 draft heads, grammar-forced drafts, kernel-
  pinned verification (`SPEC_PIN=1`)
- **OpenAI-compatible API**: `syntara serve` with SSE streaming, KV slots, bounded
  queue, web dashboard (`syntara web`)
- **Web UI**: chat with live metrics, expert cortex brain page, profiling breakdown,
  expert atlas 3-D galaxy
- **Cross-platform**: Linux, macOS, Windows 11 (native MinGW), PowerPC; CI on all three
- **Auto-tune**: `syntara plan --auto-tier` classifies the bottleneck and derives
  MTP/PIPE/NUMA/PIN settings with explanations

### Engine

- Token-exact validation against `transformers` oracle (teacher-forcing 32/32)
- Compressed MLA KV cache (576 floats/token, 57× smaller), persisted across
  restarts (`.syntara_kv`, zero re-prefill)
- DSA sparse attention (lightning indexer), faithfully implemented
- Router-lookahead prefetch (`PILOT=1`, 71.6% predictive)
- Async expert I/O pool (`PIPE=1`), io_uring batching (`URING=1`)
- NUMA-aware expert placement (`SYNTARA_NUMA=1`, +13–40% on multi-socket)
- AVX2 / AVX-512 / AVX-VNNI / ARM NEON / NEON-i8mm / POWER VSX kernels
- int4 / int8 / int2 / grouped-int4 (fmt=4) quantization formats

### Tools

- `syntara convert` — FP8→int4 one-shard-at-a-time converter
- `syntara doctor` — read-only setup diagnostics
- `syntara plan` — resource planner with auto-tune prescription
- `syntara bench` — MMLU / HellaSwag / ARC quality benchmarks
- Expert atlas (`tools/analyze.py --web`) — measured topic affinity for 19,456 experts

### Community

- 30+ hardware datapoints in the benchmark tracker
- Contributions from 20+ authors across engine, docs, tooling, and ports
