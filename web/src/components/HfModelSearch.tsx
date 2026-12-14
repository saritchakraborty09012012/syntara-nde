/* Live Hugging Face search inside the model hub.
 *
 * The bundled catalog is generated at build time, so it can never list a
 * model released afterwards. This panel queries the public HF API for any
 * repository the user names, lists its GGUF files and hands the chosen file
 * to the same download path the catalog uses (onInstall -> startUrlDownload).
 */

import { useState } from "react"
import { Download, ExternalLink, Loader2, Search } from "lucide-react"

import {
  listHfGgufFiles,
  searchHfModels,
  type HfFile,
  type HfModelSummary,
} from "@/lib/hf-search"

function sizeLabel(bytes?: number): string {
  if (!bytes) return ""
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export function HfModelSearch({ onInstall }: { onInstall: (repo: string, file: string) => void }) {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<HfModelSummary[] | null>(null)
  const [openRepo, setOpenRepo] = useState<string | null>(null)
  const [files, setFiles] = useState<Record<string, HfFile[]>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  const search = async () => {
    if (!query.trim()) return
    setBusy(true)
    setError("")
    setOpenRepo(null)
    try {
      setResults(await searchHfModels(query))
    } catch (cause) {
      setError(errorText(cause))
      setResults([])
    } finally {
      setBusy(false)
    }
  }

  const open = async (repo: string) => {
    if (openRepo === repo) {
      setOpenRepo(null)
      return
    }
    setOpenRepo(repo)
    setError("")
    if (files[repo]) return
    setBusy(true)
    try {
      const listed = await listHfGgufFiles(repo)
      setFiles((current) => ({ ...current, [repo]: listed }))
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card-panel">
      <div className="panel-title">
        <span>Find any model on Hugging Face</span>
        {busy ? <Loader2 size={15} className="spin" /> : <Search size={15} />}
      </div>
      <p className="panel-note">
        The built-in catalog is a snapshot. Search here for models released after it -
        GGUF repositories only, downloaded straight into your model folder.
      </p>
      <div className="search-row">
        <div className="search-box">
          <Search size={15} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void search()
            }}
            placeholder="e.g. Qwen3-8B-GGUF, DeepSeek-V4-GGUF, bartowski…"
          />
        </div>
        <button className="ghost-btn" onClick={() => void search()} disabled={busy}>
          Search
        </button>
      </div>
      {error && <p className="panel-note">{error}</p>}
      {results !== null && results.length === 0 && !busy && !error && (
        <p className="panel-note">
          No repositories matched. Try the full repo name, e.g. “Qwen/Qwen3-8B-GGUF”.
        </p>
      )}
      {results?.map((model) => (
        <div key={model.id} className="hf-repo">
          <button className="ghost-btn" onClick={() => void open(model.id)}>
            <span className="mono">{model.id}</span>
            <span className="panel-note">
              {model.downloads ? `${model.downloads} downloads` : ""}
              {model.pipelineTag ? ` · ${model.pipelineTag}` : ""}
            </span>
          </button>
          {openRepo === model.id && (
            <div className="hf-files">
              {(files[model.id] ?? []).map((file) => (
                <div key={file.name} className="hf-file">
                  <span className="mono">{file.name}</span>
                  <span className="panel-note">{sizeLabel(file.size)}</span>
                  <button className="ghost-btn" onClick={() => onInstall(model.id, file.name)}>
                    <Download size={14} /> Download
                  </button>
                </div>
              ))}
              {files[model.id] && files[model.id].length === 0 && (
                <p className="panel-note">This repository has no .gguf files.</p>
              )}
              <a className="panel-note" href={`https://huggingface.co/${model.id}`}
                 target="_blank" rel="noreferrer">
                open on huggingface.co <ExternalLink size={12} />
              </a>
            </div>
          )}
        </div>
      ))}
    </section>
  )
}
