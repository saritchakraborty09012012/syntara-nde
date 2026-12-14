import { describe, expect, it, vi } from "vitest"

import {
  hfResolveUrl,
  hfSearchUrl,
  isSafeFileName,
  isSafeRepoId,
  listHfGgufFiles,
  searchHfModels,
} from "./hf-search"

const reply = (body: unknown, ok = true, status = 200): Response =>
  ({ ok, status, json: async () => body }) as Response

describe("hugging face search", () => {
  it("accepts only relative, well-formed repository ids", () => {
    expect(isSafeRepoId("Qwen/Qwen3-8B-GGUF")).toBe(true)
    expect(isSafeRepoId("TheBloke/Llama-2-7B-GGUF")).toBe(true)
    expect(isSafeRepoId("single-name")).toBe(true)
    for (const bad of ["", "../evil", "a/../../b", "a/b/c", "/abs", "a\\b", "a b"]) {
      expect(isSafeRepoId(bad), bad).toBe(false)
    }
  })

  it("rejects file names that could escape the model directory", () => {
    expect(isSafeFileName("model.gguf")).toBe(true)
    expect(isSafeFileName("Q4/model.gguf")).toBe(true)
    for (const bad of ["", "../x.gguf", "a/../../x.gguf", "/abs.gguf", "a\\b.gguf", "a//b.gguf"]) {
      expect(isSafeFileName(bad), bad).toBe(false)
    }
  })

  it("builds the search URL against the public API", () => {
    const url = hfSearchUrl("qwen gguf", 10)
    expect(url.startsWith("https://huggingface.co/api/models?")).toBe(true)
    expect(url).toContain("search=qwen+gguf")
    expect(url).toContain("limit=10")
    expect(url).toContain("sort=downloads")
  })

  it("builds a resolve URL and refuses unsafe parts", () => {
    expect(hfResolveUrl("Qwen/Qwen3-8B-GGUF", "sub/model q4.gguf"))
      .toBe("https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/sub/model%20q4.gguf")
    expect(() => hfResolveUrl("../evil", "m.gguf")).toThrow(/repository/)
    expect(() => hfResolveUrl("Qwen/Qwen3-8B-GGUF", "../m.gguf")).toThrow(/file/)
  })

  it("searches and drops malformed entries", async () => {
    const fetchImpl = vi.fn(async () => reply([
      { id: "Qwen/Qwen3-8B-GGUF", downloads: 42, likes: 3, tags: ["gguf"], pipeline_tag: "text-generation" },
      { id: "../evil" },
      { not: "a model" },
    ]))
    const models = await searchHfModels("qwen", { fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(models).toHaveLength(1)
    expect(models[0]).toMatchObject({ id: "Qwen/Qwen3-8B-GGUF", downloads: 42, likes: 3 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("does not fetch for an empty query", async () => {
    const fetchImpl = vi.fn()
    expect(await searchHfModels("   ", { fetchImpl: fetchImpl as unknown as typeof fetch })).toEqual([])
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("lists only safe GGUF files, smallest first", async () => {
    const fetchImpl = vi.fn(async () => reply({
      id: "Qwen/Qwen3-8B-GGUF",
      siblings: [
        { rfilename: "README.md" },
        { rfilename: "Qwen3-8B-Q8_0.gguf", size: 9000 },
        { rfilename: "Qwen3-8B-Q4_K_M.gguf", size: 5000 },
        { rfilename: "../escape.gguf", size: 1 },
      ],
    }))
    const files = await listHfGgufFiles("Qwen/Qwen3-8B-GGUF", { fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(files.map((file) => file.name)).toEqual(["Qwen3-8B-Q4_K_M.gguf", "Qwen3-8B-Q8_0.gguf"])
  })

  it("explains an HTTP failure instead of returning an empty list", async () => {
    const fetchImpl = vi.fn(async () => reply({ error: "nope" }, false, 404))
    await expect(searchHfModels("missing", { fetchImpl: fetchImpl as unknown as typeof fetch }))
      .rejects.toThrow(/not found/)
  })
})
