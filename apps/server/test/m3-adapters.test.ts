/**
 * M3: the real Claude and Codex adapters with worker tools, from the message shapes in
 * M3-TEST-PLAN.md section 2 (T3 Code's source and Codex 0.174.0's schema). These shapes
 * are not yet checked against the real CLIs; T0 and T1 do that.
 */
import { describe, expect, it } from "vitest"
import {
  configToml,
  isReviewerRead,
  reviewerConfigToml,
  rulesLoadedFrom,
  sharedOverrides,
  WORKER_RULES,
  WORKER_THREAD_POLICY,
  workerConfigToml,
} from "../agents/codexConfig.ts"
import { claude, codex } from "../src/runtime/chat/realAdapters.ts"

const rpc = (message: unknown) => JSON.stringify({ kind: "rpc", message })
const sdk = (message: unknown) => JSON.stringify({ kind: "sdk", message })
const forbidden = [{ type: "fault", reason: "forbidden-action" }]

const startCodex = (access: "none" | "worker-tools" = "worker-tools") => {
  const a = codex({ access })
  a.turn("t1", [])
  a.decode(rpc({ id: "t1", result: { turn: { id: "c1" } } }))
  return a
}
const item = (entry: Record<string, unknown>, method = "item/completed") =>
  rpc({ method, params: { threadId: "th", turnId: "c1", item: entry } })

describe("Codex with worker tools", () => {
  it("lets Codex list MCP resources, and forbids reading one or any other server's tool (M8 run 8)", () => {
    for (const access of ["none", "worker-tools"] as const) {
      const a = startCodex(access)
      for (const tool of ["list_mcp_resources", "list_mcp_resource_templates"])
        for (const method of ["item/started", "item/completed"])
          expect(
            a.decode(
              item(
                { id: `${tool}-${method}`, type: "mcpToolCall", server: "codex", tool, status: "completed" },
                method,
              ),
            ),
            `${access} ${tool} ${method}`,
          ).toEqual([])
      for (const [server, tool] of [
        ["codex", "read_mcp_resource"],
        ["github", "list_mcp_resources"],
        ["other", "anything"],
      ])
        expect(
          a.decode(item({ id: `${server}-${tool}`, type: "mcpToolCall", server, tool, status: "completed" })),
          `${access} ${server} ${tool}`,
        ).toEqual(forbidden)
    }
  })

  it("passes a command request to the user and accepts only after approval", () => {
    const a = startCodex()
    const params = { threadId: "th", turnId: "c1", itemId: "i1", command: "ls -la", cwd: "/w", reason: "look" }
    expect(a.decode(rpc({ id: 7, method: "item/commandExecution/requestApproval", params }))).toEqual([
      {
        type: "ask",
        key: "n:7",
        request: { kind: "command", tool: null, command: "ls -la", cwd: "/w", reason: "look", files: null },
      },
    ])
    expect(JSON.parse(a.answer("n:7", true, null))).toEqual({
      kind: "reply",
      message: { id: 7, result: { decision: "accept" } },
    })
    expect(
      a.decode(rpc({ method: "item/commandExecution/outputDelta", params: { turnId: "c1", itemId: "i1" } })),
    ).toEqual([])
    expect(a.decode(item({ id: "i1", type: "commandExecution", status: "completed", commandActions: [] }))).toEqual([
      { type: "done", key: "n:7" },
    ])
  })

  it("lists a file change's files, and treats a declined one as not run", () => {
    const a = startCodex()
    const change = {
      id: "f1",
      type: "fileChange",
      status: "inProgress",
      changes: [{ path: "src/a.ts", kind: "update", diff: "" }],
    }
    expect(a.decode(item(change, "item/started"))).toEqual([])
    const [ask] = a.decode(
      rpc({ id: "r1", method: "item/fileChange/requestApproval", params: { itemId: "f1", turnId: "c1" } }),
    )
    expect(ask).toMatchObject({ type: "ask", key: "s:r1", request: { kind: "file-change", files: ["src/a.ts"] } })
    expect(JSON.parse(a.answer("s:r1", false, "no")).message.result.decision).toBe("decline")
    expect(a.decode(item({ ...change, status: "declined" }))).toEqual([])
  })

  it("stops the team when a declined or never-asked change completes", () => {
    const a = startCodex()
    a.decode(rpc({ id: 1, method: "item/fileChange/requestApproval", params: { itemId: "f1" } }))
    a.answer("n:1", false, null)
    expect(a.decode(item({ id: "f1", type: "fileChange", status: "completed", changes: [] }))).toEqual(forbidden)
    expect(a.decode(item({ id: "f2", type: "fileChange", status: "completed", changes: [] }))).toEqual(forbidden)
  })

  it("records a read the sandbox ran without asking; anything else unasked is forbidden", () => {
    const a = startCodex()
    const reads = [
      { type: "read", command: "cat a", name: "a", path: "a" },
      { type: "listFiles", command: "ls" },
    ]
    expect(
      a.decode(
        item({ id: "x", type: "commandExecution", status: "completed", command: "cat a", commandActions: reads }),
      ),
    ).toEqual([{ type: "unapproved", tool: "command", detail: "cat a" }])
    expect(
      a.decode(
        item({
          id: "y",
          type: "commandExecution",
          status: "completed",
          command: "rm a",
          commandActions: [{ type: "unknown", command: "rm a" }],
        }),
      ),
    ).toEqual(forbidden)
  })

  it("refuses a write grant for a whole folder, other permissions, and any automatic reviewer", () => {
    const a = startCodex()
    expect(
      a
        .decode(rpc({ id: 2, method: "item/fileChange/requestApproval", params: { itemId: "f", grantRoot: "/" } }))
        .map((s) => s.type),
    ).toEqual(["approval", "fault"])
    const [perm] = a.decode(rpc({ id: 3, method: "item/permissions/requestApproval", params: { itemId: "p" } }))
    expect(perm?.type === "approval" && JSON.parse(perm.reply).message.result).toEqual({
      permissions: {},
      scope: "turn",
    })
    expect(a.decode(rpc({ method: "item/autoApprovalReview/started", params: { turnId: "c1" } }))).toEqual(forbidden)
    expect(a.decode(rpc({ method: "autoApprovalReview/strictReviewRequired", params: {} }))).toEqual(forbidden)
    expect(JSON.parse(a.cancel("n:9")).message).toEqual({ id: 9, result: { decision: "cancel" } })
  })

  it("keeps M1's rules without worker tools", () => {
    const a = startCodex("none")
    expect(a.decode(rpc({ method: "item/commandExecution/outputDelta", params: { turnId: "c1" } }))).toEqual(forbidden)
    const [deny] = a.decode(rpc({ id: 4, method: "item/commandExecution/requestApproval", params: { itemId: "i" } }))
    expect(deny?.type === "approval" && JSON.parse(deny.reply).message.result).toEqual({ decision: "decline" })
  })
})

const startClaude = (access: "none" | "worker-tools" = "worker-tools") => {
  const a = claude({ access })
  a.turn("t1", [])
  return a
}
const toolUse = (id: string, name: string) => ({
  type: "assistant",
  user_message_uuid: "t1",
  parent_tool_use_id: null,
  message: { content: [{ type: "tool_use", id, name, input: {} }] },
})
const toolResult = (id: string) => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, content: "" }] },
})
const canUse = (id: string, toolName: string, toolUseID: string, input: Record<string, unknown>) =>
  JSON.stringify({ kind: "can-use-tool", id, toolName, toolUseID, input, cwd: "/w" })

describe("Claude with worker tools", () => {
  it("passes a Bash request to the user; the result counts only after approval", () => {
    const a = startClaude()
    expect(a.decode(sdk(toolUse("u1", "Bash")))).toEqual([{ type: "started", turnId: "t1", providerTurnId: "t1" }])
    expect(a.decode(canUse("p1", "Bash", "u1", { command: "npm test", description: "run tests" }))).toEqual([
      {
        type: "ask",
        key: "p1",
        request: { kind: "command", tool: "Bash", command: "npm test", cwd: "/w", reason: "run tests", files: null },
      },
    ])
    expect(JSON.parse(a.answer("p1", true, null))).toEqual({ kind: "permission", id: "p1", behavior: "allow" })
    expect(a.decode(sdk(toolResult("u1")))).toEqual([{ type: "done", key: "p1" }])
  })

  it("sends the note with a denial, and a denied tool's result is not an action", () => {
    const a = startClaude()
    a.decode(sdk(toolUse("u2", "Edit")))
    const [ask] = a.decode(canUse("p2", "Edit", "u2", { file_path: "src/a.ts" }))
    expect(ask).toMatchObject({ request: { kind: "file-change", files: ["src/a.ts"] } })
    expect(JSON.parse(a.answer("p2", false, "Not that file."))).toEqual({
      kind: "permission",
      id: "p2",
      behavior: "deny",
      message: "Not that file.",
    })
    expect(a.decode(sdk(toolResult("u2")))).toEqual([])
  })

  it("records reads that were not asked about, and stops on writes that were not", () => {
    const a = startClaude()
    a.decode(sdk(toolUse("r1", "Read")))
    expect(a.decode(sdk(toolResult("r1")))).toEqual([{ type: "unapproved", tool: "Read", detail: null }])
    a.decode(sdk(toolUse("w1", "Write")))
    expect(a.decode(sdk(toolResult("w1")))).toEqual(forbidden)
  })

  it("asks about each use of the web, with the address or the search, and stops on one it did not ask about", () => {
    const a = startClaude()
    a.decode(sdk(toolUse("f1", "WebFetch")))
    const input = { url: "https://example.test/docs", prompt: "what changed" }
    expect(a.decode(canUse("p1", "WebFetch", "f1", input))).toMatchObject([
      { type: "ask", key: "p1", request: { kind: "tool", tool: "WebFetch", command: JSON.stringify(input) } },
    ])
    a.answer("p1", true, null)
    expect(a.decode(sdk(toolResult("f1")))).toEqual([{ type: "done", key: "p1" }])
    a.decode(sdk(toolUse("s1", "WebSearch")))
    expect(a.decode(canUse("p2", "WebSearch", "s1", { query: "effect 4 streams" }))).toMatchObject([
      { type: "ask", request: { kind: "tool", tool: "WebSearch", command: '{"query":"effect 4 streams"}' } },
    ])
    a.decode(sdk(toolUse("s2", "WebSearch")))
    expect(a.decode(sdk(toolResult("s2")))).toEqual(forbidden)
  })

  it("F9: stops on any other tool, in the tool list or in use", () => {
    const a = startClaude()
    const init = (tools: Array<string>) => sdk({ type: "system", subtype: "init", tools })
    expect(a.decode(init(["mcp__c3code__submit_result", "Bash", "Read"]))).toEqual([])
    expect(a.decode(init(["mcp__c3code__submit_result", "Task"]))).toEqual([{ type: "fault", reason: "wrong-tools" }])
    expect(startClaude().decode(sdk(toolUse("t", "Task")))).toEqual(forbidden)
    expect(
      startClaude()
        .decode(canUse("p", "NotebookEdit", "x", {}))
        .map((s) => s.type),
    ).toEqual(["approval", "fault"])
  })

  it("keeps M1's rules without worker tools", () => {
    const a = startClaude("none")
    expect(a.decode(sdk(toolUse("u", "Bash")))).toEqual(forbidden)
    const [deny] = startClaude("none").decode(canUse("p", "Bash", "u", { command: "ls" }))
    expect(deny?.type === "approval" && JSON.parse(deny.reply)).toEqual({
      kind: "permission",
      id: "p",
      behavior: "deny",
    })
  })
})

describe("Codex settings for a worker with tools", () => {
  it("writes only in the worktree, has no network, and starts with a policy Codex accepts", () => {
    const toml = workerConfigToml("m", "subscription")
    for (const line of [
      // Codex refuses "untrusted" here; the thread asks for it instead (WORKER_THREAD_POLICY).
      'approval_policy = "on-request"',
      'sandbox_mode = "workspace-write"',
      "network_access = false",
      "exclude_slash_tmp = true",
      "shell_tool = true",
      'inherit = "all"',
    ])
      expect(toml).toContain(line)
    expect(toml).not.toMatch(/untrusted|read-only|danger|never/)
    // Plain agents keep M1's settings.
    expect(configToml("m", "subscription")).toContain('sandbox_mode = "read-only"')
  })

  it("gives each override key once, the worker's value winning", () => {
    const overrides = sharedOverrides("m", true)
    const keys = overrides.map((o) => o.slice(0, o.indexOf("=")))
    expect(new Set(keys).size).toBe(keys.length)
    expect(overrides).toContain('approval_policy="on-request"')
    expect(overrides.join(" ")).not.toContain("untrusted")
    expect(overrides).toContain('shell_environment_policy.inherit="all"')
    expect(overrides).toContain("sandbox_workspace_write.exclude_slash_tmp=true")
    expect(sharedOverrides("m")).toContain('shell_environment_policy.inherit="none"')
  })

  it("gives a reviewer the shell to read, still read-only, without network or environment (finding 10)", () => {
    const toml = reviewerConfigToml("m", "subscription")
    for (const line of [
      'sandbox_mode = "read-only"',
      "shell_tool = true",
      'inherit = "none"',
      'approval_policy = "on-request"',
    ])
      expect(toml).toContain(line)
    expect(toml).not.toMatch(/workspace-write|network_access = true|danger|never/)
    const overrides = sharedOverrides("m", false, true)
    const keys = overrides.map((o) => o.slice(0, o.indexOf("=")))
    expect(new Set(keys).size).toBe(keys.length)
    expect(overrides).toContain("features.shell_tool=true")
    expect(overrides).toContain('sandbox_mode="read-only"')
    expect(overrides).toContain('shell_environment_policy.inherit="none"')
    // The lead keeps no shell.
    expect(sharedOverrides("m")).toContain("features.shell_tool=false")
    expect(configToml("m", "subscription")).toContain("shell_tool = false")
  })

  it("accepts a reviewer's request only when every action reads and nothing more is asked (finding 10)", () => {
    const ask = "item/commandExecution/requestApproval"
    const read = { type: "read", command: "cat a", name: "a", path: "a" }
    expect(isReviewerRead(ask, { commandActions: [read] })).toBe(true)
    expect(isReviewerRead(ask, { commandActions: [read, { type: "listFiles" }, { type: "search" }] })).toBe(true)
    for (const params of [
      { commandActions: [] },
      {},
      { commandActions: [read, { type: "unknown", command: "git diff" }] },
      { commandActions: [read], grantRoot: "/" },
      { commandActions: [read], networkApprovalContext: { host: "x" } },
      { commandActions: [read], additionalPermissions: { fileSystem: {} } },
    ])
      expect(isReviewerRead(ask, params), JSON.stringify(params)).toBe(false)
    expect(isReviewerRead("item/fileChange/requestApproval", { commandActions: [read] })).toBe(false)
  })

  it("asks for untrusted in the thread, with rules that make Codex ask or refuse", () => {
    expect(WORKER_THREAD_POLICY).toBe("untrusted")
    expect(WORKER_RULES).toMatch(/prefix_rule\(pattern=\[\["sh", "bash",[^\n]*decision="prompt"/)
    expect(WORKER_RULES).toContain('prefix_rule(pattern=["git", "push"], decision="forbidden"')
    expect(WORKER_RULES).not.toContain('decision="allow"')
  })

  it("reads the folders Codex says it loaded rules from, and nothing else", () => {
    const line =
      '\u001b[2m2026-12-05T04:52:23Z\u001b[0m DEBUG app_server.request{rpc.method="thread/start"}:thread_spawn: codex_core::exec_policy: loaded 1 .rules files in /w/a b/.codex/rules'
    expect(rulesLoadedFrom(line)).toBe("/w/a b/.codex/rules")
    expect(rulesLoadedFrom("codex_core::exec_policy: loaded rules from 2 files")).toBeNull()
    expect(rulesLoadedFrom("Error: something failed")).toBeNull()
  })
})
