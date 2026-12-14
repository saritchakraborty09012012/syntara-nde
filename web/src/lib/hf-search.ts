/* Live Hugging Face search for the model hub.
 *
 * The bundled catalog (model-catalog.ts) is generated at build time, so a
 * model released afterwards can never appear in it. This module asks the
 * public HF API instead: search repositories, list a repository's GGUF
 * files, and build the resolve URL the existing download engine already
 * knows how to fetch.
 *
 * Everything here is defensive: repository ids and file names come from a
 * remote service and end up in a URL and a save path, so they are validated
 * before use, and only huggingface.co is ever contacted.
 */

export const HF_ORIGIN = "https://huggingface.co"
export const HF_API = `${HF_ORIGIN}/api`

export interface HfModelSummary {
  id: string
  downloads?: number
  likes?: number
  tags?: string[]
  pipelineTag?: string
  updatedAt?: string
}

export interface HfFile {
  name: string
  size?: number
}

export interface HfFetchOptions {
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  limit?: number
}

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/

/* A repo id becomes part of a URL and of a model id: one or two path
   segments, no dot-dot, no separators beyond "/". */
export function isSafeRepoId(id: string): boolean {
  return REPO_RE.test(id) && !id.split("/").some((part) => part === ".." || part === ".")
}

/* A file name is relative to the repo: it may name subdirectories but must
   not escape them or smuggle Windows separators into the save path. */
export function isSafeFileName(name: string): boolean {
  if (!name || name.startsWith("/") || name.includes("\\")) return false
  return name.split("/").every((part) => part !== "" && part !== "." && part !== "..")
}

export function hfSearchUrl(query: string, limit = 20): string {
  const params = new URLSearchParams({
    search: query.trim(),
    limit: String(Math.max(1, Math.min(50, limit))),
    sort: "downloads",
    direction: "-1",
  })
  return `${HF_API}/models?${params.toString()}`
}

export function hfModelUrl(repo: string): string {
  if (!isSafeRepoId(repo)) throw new Error(`invalid Hugging Face repository id: ${repo}`)
  return `${HF_API}/models/${repo}?blobs=true`
}

export function hfResolveUrl(repo: string, file: string, revision = "main"): string {
  if (!isSafeRepoId(repo)) throw new Error(`invalid Hugging Face repository id: ${repo}`)
  if (!isSafeFileName(file)) throw new Error(`invalid file name in ${repo}: ${file}`)
  const encoded = file.split("/").map(encodeURIComponent).join("/")
  return `${HF_ORIGIN}/${repo}/resolve/${encodeURIComponent(revision)}/${encoded}`
}

async function getJson(url: string, options: HfFetchOptions): Promise<unknown> {
  const doFetch = options.fetchImpl ?? fetch
  const response = await doFetch(url, { signal: options.signal })
  if (!response.ok) {
    throw new Error(
      response.status === 404
        ? `not found on Hugging Face: ${url}`
        : `Hugging Face answered HTTP ${response.status}; retry in a moment or check the name`)
  }
  return response.json()
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export async function searchHfModels(query: string, options: HfFetchOptions = {}): Promise<HfModelSummary[]> {
  const q = query.trim()
  if (!q) return []
  const raw = await getJson(hfSearchUrl(q, options.limit), options)
  if (!Array.isArray(raw)) return []
  const out: HfModelSummary[] = []
  for (const entry of raw) {
    const record = asRecord(entry)
    const id = record && typeof record.id === "string" ? record.id : ""
    if (!isSafeRepoId(id)) continue
    out.push({
      id,
      downloads: typeof record?.downloads === "number" ? record.downloads : undefined,
      likes: typeof record?.likes === "number" ? record.likes : undefined,
      tags: Array.isArray(record?.tags) ? record.tags.filter((tag): tag is string => typeof tag === "string") : undefined,
      pipelineTag: typeof record?.pipeline_tag === "string" ? record.pipeline_tag : undefined,
      updatedAt: typeof record?.lastModified === "string" ? record.lastModified : undefined,
    })
  }
  return out
}

/* Only .gguf files are offered: the download engine speaks GGUF, and a
   repository often carries READMEs, safetensors and tokenizers too. */
export async function listHfGgufFiles(repo: string, options: HfFetchOptions = {}): Promise<HfFile[]> {
  const raw = await getJson(hfModelUrl(repo), options)
  const record = asRecord(raw)
  const siblings = record?.siblings
  if (!Array.isArray(siblings)) return []
  const files: HfFile[] = []
  for (const entry of siblings) {
    const sibling = asRecord(entry)
    const name = sibling && typeof sibling.rfilename === "string" ? sibling.rfilename : ""
    if (!name.toLowerCase().endsWith(".gguf") || !isSafeFileName(name)) continue
    files.push({ name, size: typeof sibling?.size === "number" ? sibling.size : undefined })
  }
  return files.sort((a, b) => (a.size ?? 0) - (b.size ?? 0))
}
