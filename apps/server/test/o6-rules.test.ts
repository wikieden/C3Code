/**
 * O6: the team rules for what a terminal agent asks through its hook, what settles a request,
 * and how each CLI's calls are read (runtime/providers).
 */
import { spawnSync } from "node:child_process"
import { describe, expect, it } from "vitest"
import type { Actor, ApprovalRequest, Command, HookFact, TerminalAsk } from "@c3code/contracts"
import { decide, DEFAULT_GUARDED, emptyTeam, evolve, guardedBy, type Team } from "@c3code/core"
import { roughPattern } from "../src/infra/hooks/launchFiles.ts"
import { ANSWER_WAIT_S, ASKING_HOOK_TIMEOUT_S } from "../src/infra/hooks/script.ts"
import { CLAUDE_HOOKS } from "../src/runtime/providers/claude.ts"
import { CODEX_HOOKS } from "../src/runtime/providers/codex.ts"
import { capabilitiesOf } from "../src/runtime/providers/index.ts"

const context = { capabilities: capabilitiesOf() }
const user: Actor = { _tag: "User" }
const system: Actor = { _tag: "System" }
const lead = { agentId: "lead", launchId: "launch" } as const
const at = "2026-12-18T10:00:00.000Z"
const session = "s1"

const apply = (team: Team, actor: Actor, command: Command) => {
  const decision = decide(team, actor, command, context)
  if (decision._tag === "Rejected") throw new Error(decision.reason)
  return decision.events.reduce(evolve, team)
}
const refused = (team: Team, actor: Actor, command: Command) => {
  const decision = decide(team, actor, command, context)
  return decision._tag === "Rejected" ? decision.reason : null
}
const request = (command: string): ApprovalRequest => ({
  kind: "command",
  tool: "Bash",
  command,
  cwd: null,
  reason: null,
  files: null,
})
const hook = (team: Team, fact: HookFact, command?: string) =>
  apply(team, system, {
    _tag: "RecordHook",
    ...lead,
    at,
    fact,
    ...(command === undefined ? {} : { action: request(command) }),
  })
const OPEN: TerminalAsk = { _tag: "Question", open: true }
const HELD: TerminalAsk = { _tag: "Question", open: false }
const GUARD: TerminalAsk = { _tag: "Guarded", entry: "terraform apply" }
const asking = (team: Team, key: string, ask: TerminalAsk, command = "make") =>
  apply(
    ask._tag === "Question" ? hook(team, { _tag: "Ask", session, waitingFor: "permission", tool: "Bash" }) : team,
    system,
    { _tag: "RequestApproval", ...lead, key, request: request(command), ask },
  )
const answer = (team: Team, approvalId: string, approve: boolean, note: string | null = null) =>
  apply(team, user, { _tag: "DecideApproval", approvalId, approve, note })
const states = (team: Team) => team.approvals.map((a) => a.state)
const ran: HookFact = { _tag: "ToolEnd", session, tool: "Bash" }
const end = (outcome: "completed" | "interrupted", of = session): HookFact => ({
  _tag: "TurnEnd",
  session: of,
  prompt: null,
  outcome,
})

const launched = (runtime: "terminal" | "chat" = "terminal") => {
  let team = apply(emptyTeam, user, { _tag: "CreateTeam", goal: "g", lead: "sim-a" })
  team = apply(team, system, {
    _tag: "BeginLaunch",
    ...lead,
    tokenHash: "h",
    ...(runtime === "chat" ? {} : { runtime, hooks: "installed" as const }),
  })
  return apply(team, system, { _tag: "RecordProcess", ...lead, pid: 10, startTime: "s" })
}
const working = () => hook(launched(), { _tag: "Prompt", session, prompt: null })

describe("O6: what settles a request", () => {
  it("a terminal agent may ask outside a turn of C3Code's; a chat agent may not, and not this way", () => {
    expect(asking(working(), "1", GUARD).approvals[0]).toMatchObject({ turnId: "", ask: GUARD, state: "pending" })
    const command = { _tag: "RequestApproval", ...lead, key: "1", request: request("x") } as const
    expect(refused(working(), system, command)).toContain("has not started a turn")
    expect(refused(launched("chat"), system, { ...command, ask: OPEN })).toContain("not in a terminal")
  })

  it("the same call sent twice is one request", () => {
    expect(asking(asking(working(), "1", OPEN), "1", OPEN).approvals).toHaveLength(1)
  })

  it("approved and seen to end, it is done; the agent goes on meanwhile", () => {
    const approved = answer(asking(working(), "1", OPEN), "a1", true)
    expect(approved.agents.lead!.activity).toMatchObject({ state: "working", waitingFor: null })
    expect(states(hook(approved, ran, "other"))).toEqual(["approved"])
    expect(states(hook(approved, ran, "make"))).toEqual(["done"])
  })

  it("its question answered in the terminal, the request goes; a guarded one is still held", () => {
    const team = asking(asking(working(), "1", GUARD, "make"), "2", OPEN, "make")
    expect(states(hook(team, ran, "make"))).toEqual(["pending", "voided"])
    expect(states(hook(asking(working(), "1", HELD), ran, "make"))).toEqual(["pending"])
  })

  it("the end of the turn settles the rest: held ones only when it was interrupted", () => {
    const team = asking(asking(answer(asking(working(), "1", GUARD), "a1", true), "2", OPEN), "3", GUARD)
    expect(states(hook(team, end("completed")))).toEqual(["uncertain", "voided", "pending"])
    expect(states(hook(team, end("interrupted")))).toEqual(["uncertain", "voided", "voided"])
    // The end of an agent it runs itself settles nothing.
    expect(states(hook(team, end("interrupted", "nested")))).toEqual(["approved", "pending", "pending"])
  })

  it("the agent still waits while another question is open", () => {
    const team = answer(asking(asking(working(), "1", OPEN, "a"), "2", OPEN, "b"), "a1", true)
    expect(team.agents.lead!.activity?.state).toBe("waiting")
    expect(answer(team, "a2", false).agents.lead!.activity?.state).toBe("working")
  })

  it("the note goes back through the hook, whatever the chat adapter can do", () => {
    const team = answer(asking(working(), "1", GUARD), "a1", false, "no")
    expect(team.messages.filter((m) => m.kind === "approval-denied")).toEqual([])
  })

  it("only an open question can be left to the terminal, and nothing is answered twice", () => {
    const leave = { _tag: "AnswerInTerminal", approvalId: "a1" } as const
    expect(states(apply(asking(working(), "1", HELD), user, leave))).toEqual(["voided"])
    expect(refused(asking(working(), "1", GUARD), user, leave)).toContain("no question in a terminal")
    const done = answer(asking(working(), "1", HELD), "a1", true)
    expect(refused(done, user, leave)).toContain("not waiting")
    const withdrawn = apply(asking(working(), "1", HELD), system, { _tag: "WithdrawApproval", ...lead, key: "1" })
    expect(refused(withdrawn, user, { _tag: "DecideApproval", approvalId: "a1", approve: true, note: null })).toContain(
      "not waiting",
    )
    // Late: the user was faster.
    expect(states(apply(done, system, { _tag: "WithdrawApproval", ...lead, key: "1" }))).toEqual(["approved"])
  })
})

const LAUNCH = { folder: "/w", access: "ask" as const }
const call = (hook_event_name: string, tool_name: string, tool_input: unknown, more = {}) => ({
  session_id: "s",
  cwd: "/w",
  hook_event_name,
  tool_name,
  tool_input,
  ...more,
})

describe("O6: how each CLI's calls are read", () => {
  it("Claude: files by name only, other tools by what they are given, and its own choices stay in the terminal", () => {
    const ask = (tool: string, input: unknown) => CLAUDE_HOOKS.ask(call("PermissionRequest", tool, input), LAUNCH)
    expect(ask("Write", { file_path: "/w/a", content: "the text" })).toEqual({
      _tag: "Question",
      open: true,
      forUser: true,
      session: "s",
      request: { kind: "file-change", tool: "Write", command: null, cwd: "/w", reason: null, files: ["/w/a"] },
    })
    expect(ask("WebFetch", { url: "https://example.test", prompt: "read" })?.request).toMatchObject({
      kind: "tool",
      command: '{"url":"https://example.test","prompt":"read"}',
    })
    expect(ask("AskUserQuestion", { questions: [] })).toBe(null)
    expect(ask("ExitPlanMode", { plan: "p" })).toBe(null)
    expect(CLAUDE_HOOKS.ask(call("PreToolUse", "Write", { file_path: "x", content: "git push" }), LAUNCH)).toBe(null)
    expect(CLAUDE_HOOKS.ask(call("PreToolUse", "Bash", { command: "ls" }), LAUNCH)).toMatchObject({ command: "ls" })
    expect(CLAUDE_HOOKS.ask(call("PostToolUse", "Bash", { command: "ls" }), LAUNCH)).toBe(null)
  })

  it("Codex: a patch by its files; nothing from its own agents or with full access", () => {
    const patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-git push\n*** Add File: b.md\n+x\n*** End Patch"
    const ask = (more = {}) =>
      CODEX_HOOKS.ask(call("PermissionRequest", "apply_patch", { command: patch }, more), LAUNCH)
    expect(ask()).toMatchObject({
      open: false,
      forUser: true,
      request: { kind: "file-change", command: null, files: ["src/a.ts", "b.md"] },
    })
    expect(ask({ cwd: "/elsewhere" })).toBe(null)
    expect(ask({ permission_mode: "bypassPermissions" })).toBe(null)
    expect(CODEX_HOOKS.ask(call("PreToolUse", "apply_patch", { command: "git push origin main" }), LAUNCH)).toBe(null)
  })

  it("auto mode: Codex's questions go to its own reviewer, Claude's to the user", () => {
    const auto = { ...LAUNCH, access: "auto" as const }
    const asked = call("PermissionRequest", "Bash", { command: "make" })
    expect(CODEX_HOOKS.ask(asked, auto)).toMatchObject({ _tag: "Question", forUser: false })
    expect(CODEX_HOOKS.fact(asked, auto)).toBe(null)
    expect(CODEX_HOOKS.fact(asked, LAUNCH)).toMatchObject({ _tag: "Ask" })
    expect(CLAUDE_HOOKS.ask(asked, auto)).toMatchObject({ _tag: "Question", forUser: true })
    expect(CLAUDE_HOOKS.fact(asked, auto)).toMatchObject({ _tag: "Ask" })
    for (const hooks of [CLAUDE_HOOKS, CODEX_HOOKS])
      expect(hooks.ask(call("PreToolUse", "Bash", { command: "ls" }), auto)).toMatchObject({ _tag: "Command" })
  })

  it("a question and the end of its action are the same action", () => {
    const before = call("PermissionRequest", "Bash", { command: "make", description: "why" })
    for (const hooks of [CLAUDE_HOOKS, CODEX_HOOKS]) {
      const asked = hooks.ask(before, LAUNCH)!.request
      const after = hooks.action(call("PostToolUse", "Bash", { command: "make" }))!
      expect([after.tool, after.command, after.files]).toEqual([asked.tool, asked.command, asked.files])
    }
  })

  it("a hook stops waiting long before its CLI stops it, since the command would then run", () => {
    expect(ASKING_HOOK_TIMEOUT_S).toBeGreaterThan(ANSWER_WAIT_S * 5)
    // Node cannot wait longer than this at once.
    expect(ASKING_HOOK_TIMEOUT_S * 1000).toBeLessThan(2 ** 31)
    for (const hooks of [CLAUDE_HOOKS, CODEX_HOOKS]) {
      const long = hooks.plan({ HOME: "/h" }).events.filter((e) => e.timeout > 5)
      expect(long.map((e) => [e.name, e.timeout])).toEqual([
        ["PreToolUse", ASKING_HOOK_TIMEOUT_S],
        ["PermissionRequest", ASKING_HOOK_TIMEOUT_S],
      ])
    }
  })
})

const finds = (command: string, list: ReadonlyArray<string> = DEFAULT_GUARDED) =>
  spawnSync("/usr/bin/grep", ["-q", "-i", "-E", list.map(roughPattern).join("\n")], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
  }).status === 0

describe("O6: the rough list for when no server runs", () => {
  it.each([
    "git push origin main",
    "git -C x push",
    "cd a\ngit push",
    "/usr/bin/git push",
    'bash -c "terraform apply"',
    "terraform -chdir=x destroy",
    "GIT push",
    "x;git push",
  ])("finds %j, as the exact one does", (command) => {
    expect(guardedBy(command, DEFAULT_GUARDED)).not.toBe(null)
    expect(finds(command)).toBe(true)
  })

  it("leaves ordinary commands alone", () => {
    for (const command of ["git status", "terraform plan", "make push", "legit pushd x", "c3code submit 'done'"])
      expect(finds(command), command).toBe(false)
    expect(finds("rm -rf x", ["rm -rf"])).toBe(true)
    expect(finds("a.b x", ["a.b"])).toBe(true)
    expect(finds("aXb x", ["a.b"])).toBe(false)
  })
})
