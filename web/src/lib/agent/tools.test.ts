import { describe, expect, it } from "vitest"

import {
  agentToolsForMode,
  AGENT_TOOL_NAMES,
  AGENT_TOOL_SPECS,
  FRONTEND_TOOL_NAMES,
  READ_ONLY_TOOL_NAMES,
  SUBAGENT_TOOL_NAMES,
} from "./tools"
import { modePolicy } from "./sessions"

const names = (result: ReturnType<typeof agentToolsForMode>) =>
  result.map((tool) => tool.spec.function.name)

const functionSpec = (name: string) =>
  AGENT_TOOL_SPECS.find((tool) => tool.spec.function.name === name)!.spec.function

const params = (name: string) =>
  functionSpec(name).parameters as {
    properties: Record<string, { type?: string; description?: string }>
    required?: string[]
  }

describe("agentToolsForMode", () => {
  const available = { available: true, hasProject: true }

  it("binds nothing for chat and explain", () => {
    expect(names(agentToolsForMode(modePolicy("chat"), available))).toEqual([])
    expect(names(agentToolsForMode(modePolicy("explain"), available))).toEqual([])
  })

  it("plan/read-only includes fs reads/searches, todo and web_fetch — never writes, proc or subagent", () => {
    const bound = names(agentToolsForMode(modePolicy("plan"), available))
    expect(bound).toEqual(READ_ONLY_TOOL_NAMES)
    expect(bound).toContain("web_fetch")
    expect(bound).toContain("fs_grep")
    expect(bound).toContain("fs_glob")
    expect(bound).not.toContain("fs_write")
    expect(bound).not.toContain("fs_edit")
    expect(bound).not.toContain("proc_run")
    expect(bound).not.toContain("subagent")
  })

  it("build and debug bind the full surface", () => {
    expect(names(agentToolsForMode(modePolicy("build"), available))).toEqual(AGENT_TOOL_NAMES)
    expect(names(agentToolsForMode(modePolicy("debug"), available))).toEqual(AGENT_TOOL_NAMES)
  })

  it("binds only the frontend tools without the desktop shell or a project folder", () => {
    const frontend = [...FRONTEND_TOOL_NAMES].sort()
    const noShell = names(agentToolsForMode(modePolicy("build"), { available: false, hasProject: true })).sort()
    const noProject = names(agentToolsForMode(modePolicy("build"), { available: true, hasProject: false })).sort()
    expect(noShell).toEqual(frontend)
    expect(noProject).toEqual(frontend)
    for (const desktopOnly of [
      "fs_read",
      "fs_write",
      "fs_edit",
      "fs_list",
      "fs_grep",
      "fs_glob",
      "proc_run",
      "git",
      "subagent",
      "todo",
    ]) {
      expect(noShell).not.toContain(desktopOnly)
    }
  })

  it("the sub-agent surface is read-only without todo or nested sub-agents", () => {
    expect(SUBAGENT_TOOL_NAMES).toEqual(["fs_read", "fs_list", "fs_grep", "fs_glob", "web_fetch"])
    expect(AGENT_TOOL_NAMES).toContain("subagent")
    expect(AGENT_TOOL_NAMES).toContain("web_fetch")
  })
})

describe("search and edit tool specs", () => {
  it("defines fs_grep with a required literal pattern and honest defaults", () => {
    const grep = functionSpec("fs_grep")
    expect(grep.description).toContain("literal substring")
    expect(grep.description).toContain("2 MB")
    expect(params("fs_grep").required).toEqual(["pattern"])
    expect(params("fs_grep").properties.case_sensitive.type).toBe("boolean")
    expect(params("fs_grep").properties.max_results.type).toBe("number")
  })

  it("defines fs_glob with a required pattern", () => {
    const glob = functionSpec("fs_glob")
    expect(glob.description).toContain("**")
    expect(params("fs_glob").required).toEqual(["pattern"])
    expect(params("fs_glob").properties.max_results.type).toBe("number")
  })

  it("defines fs_edit with required path/old_string/new_string and an optional replace_all", () => {
    expect(params("fs_edit").required).toEqual(["path", "old_string", "new_string"])
    expect(params("fs_edit").properties.replace_all.type).toBe("boolean")
    expect(functionSpec("fs_edit").description).toContain("atomically")
    expect(AGENT_TOOL_NAMES).toEqual(expect.arrayContaining(["fs_grep", "fs_glob", "fs_edit"]))
  })
})
