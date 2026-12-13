# references/

Read-only third-party checkouts kept for study and comparison. Nothing in
this directory is imported at runtime, shipped in a release, or built by this
repository; the contents are git-ignored so the Syntara tree stays lean.
Only this README is tracked.

| Folder | Upstream | What it is used for |
|---|---|---|
| `colibri-main/` | Colibri (upstream engine) | Comparing the native C engine's architecture and streaming design |
| `deepseek-harness/` | <https://github.com/deepseek-ai/deepseek-harness> (MIT) | Agent-loop, tool and session design |
| `ollama-main/` | Ollama | How llama.cpp is embedded and tuned; GGUF runtime ergonomics |
| `open-webui-main/` | Open WebUI | Chat/agent UX and API-surface ideas |
| `opencode-dev/` | OpenCode | Agent tools, permissions and harness structure |
| `QDM-main/` | <https://github.com/PBhadoo/QDM> (MIT) | The download engine ported into `desktop/src-tauri/src/qdm/` |

Fetch example (shallow clone):

```sh
git clone --depth 1 <upstream-url> references/<folder>
```

Syntara does not vendor this code. Any idea taken from a reference is
re-implemented in Syntara's own style, and the upstream licence/attribution
is kept in `THIRD_PARTY_NOTICES.md` where code is derived from it.
