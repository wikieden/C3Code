/**
 * v0.1.2 (DIRECT-TASK-DESIGN.md, 3b): a direct task. The user works with one agent: no lead,
 * plan or review. The agents are the real bridges with fake CLIs behind them, or simulated.
 */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Capabilities, Command, Event, Provider } from "@c3code/contracts"
import { decide, type DecideContext, emptyTeam, evolve, recentConversation, type Team } from "@c3code/core"
import { capabilitiesOf } from "../src/runtime/providers/index.ts"
import { fakeDsh } from "./fakeDsh.ts"
import { World } from "./harness.ts"
import { autoApprove, gitIn, makeRepo } from "./m6World.ts"
import { setup as terminalSetup } from "./o5World.ts"
import { realBridges } from "./realBridges.ts"

vi.setConfig({ testTimeout: 120_000 })

// ---- the rules -------------------------------------------------------------------------

const COMMIT = "a".repeat(40)
const fresh: Capabilities = { ...capabilitiesOf()("sim-b"), resumesSession: false }
const context: DecideContext = { capabilities: capabilitiesOf({ "sim-b": fresh }), git: true }

/** Applies commands one after another; throws the reason of one that is refused. */
class Rules {
  team: Team = emptyTeam
  events: Array<Event> = []
  intents: Array<string> = []
  run(actor: "User" | "System", command: Command, at = context) {
    const decision = decide(this.team, { _tag: actor }, command, at)
    if (decision._tag === "Rejected") throw new Error(decision.reason)
    this.events.push(...decision.events)
    this.team = decision.events.reduce(evolve, this.team)
    this.intents = decision.intents.map((i) => i._tag)
    return this
  }
  inspected(version: number, fields: { readonly refused?: string; readonly warnings?: ReadonlyArray<any> } = {}) {
    const { refused = null, warnings = [] } = fields
    const head = refused === null ? COMMIT : null
    return this.run("System", { _tag: "RecordInspection", version, head, refused, warnings, configHash: "c" })
  }
  launched(launchId: string) {
    const launch = { agentId: "agent", launchId }
    this.run("System", { _tag: "BeginLaunch", ...launch, tokenHash: `h-${launchId}` })
    this.run("System", { _tag: "RecordProcess", ...launch, pid: 1, startTime: "s" })
    const ready = { sessionId: launchId, tools: [], mcpVersion: "2025-06-18" }
    return this.run("System", { _tag: "RecordReady", ...launch, ...ready })
  }
  turn(launchId: string, turnId: string, says: string) {
    const launch = { agentId: "agent", launchId }
    this.run("System", { _tag: "BeginTurn", ...launch, turnId })
    this.run("System", { _tag: "TurnStarted", ...launch, turnId, providerTurnId: turnId })
    this.run("System", { _tag: "RecordSaid", ...launch, text: says })
    return this.run("System", { _tag: "TurnEnded", ...launch, turnId, providerTurnId: turnId, outcome: "completed" })
  }
}
const START = { _tag: "StartDirect", task: "fix the typo", provider: "sim-b" } as const
const say = (text: string) => ({ _tag: "SendToAgent", agentId: "agent", text }) as const

describe("the rules of a direct task", () => {
  it("one agent, which starts once the repository was checked; warnings do not hold it back", () => {
    const r = new Rules().run("User", START)
    expect(r.intents).toEqual(["InspectRepo"])
    expect(Object.values(r.team.agents).map((a) => [a.id, a.role, a.process])).toEqual([["agent", "solo", "requested"]])
    r.inspected(1, { warnings: [{ kind: "uncommitted-changes", detail: "1 file" }] })
    expect(r.intents).toEqual(["StartLaunch"])
    expect([r.team.mode, r.team.git?.base, r.team.git?.inspection?.warnings.length]).toEqual(["direct", COMMIT, 1])
  })

  it("a repository that cannot be used starts nothing; continuing checks it again", () => {
    const r = new Rules().run("User", START).inspected(1, { refused: "it has no commits" })
    expect(r.intents).toEqual([])
    expect(r.team.agents.agent).toMatchObject({ process: "interrupted", detail: "the repository cannot be used" })
    r.run("User", { _tag: "ResumeTeam" })
    expect(r.intents).toEqual(["InspectRepo"])
    expect(() => r.inspected(1)).toThrow("no longer waited for")
    r.inspected(2)
    expect(r.intents).toEqual(["StartLaunch"])
  })

  it("a check that comes after the user stopped the task changes nothing", () => {
    const r = new Rules().run("User", START).run("User", { _tag: "StopTeam" })
    expect(r.team.status).toBe("stopped")
    expect(() => r.inspected(1)).toThrow("no longer waited for")
  })

  it("messages go to the agent only; there is no lead, and no C3Code tool", () => {
    const r = new Rules().run("User", START).inspected(1).launched("l1").turn("l1", "t1", "Fixed.")
    expect(() => r.run("User", { _tag: "SendToLead", text: "hi" })).toThrow("no lead")
    r.run("User", say("and the other one"))
    expect(r.intents).toEqual(["SendTurn"])
    expect(r.team.messages.map((m) => [m.to, m.kind])).toEqual([
      ["agent", "goal"],
      ["agent", "user"],
    ])
    r.run("System", { _tag: "BeginTurn", agentId: "agent", launchId: "l1", turnId: "t2" })
    const submit = { _tag: "SubmitResult", summary: "done" } as const
    const refused = decide(r.team, { _tag: "Agent", agentId: "agent", launchId: "l1" }, submit, context)
    expect(refused).toMatchObject({ _tag: "Rejected", reason: "this role cannot do that" })
  })

  it("work the user gives it directly in its terminal asks for a snapshot when it ends, and holds back saving", () => {
    const inTerminal: DecideContext = { ...context, terminals: () => true }
    const r = new Rules().run("User", { ...START, runtime: "terminal" }, inTerminal).inspected(1)
    const launch = { agentId: "agent", launchId: "l1" }
    r.run("System", { _tag: "BeginLaunch", ...launch, tokenHash: "h", runtime: "terminal" })
    r.run("System", { _tag: "RecordWorktree", agentId: "agent", path: "/w", branch: "b", base: COMMIT })
    r.run("System", { _tag: "RecordProcess", ...launch, pid: 1, startTime: "s" })
    const seen = (state: "idle" | "working") => {
      const activity = {
        state,
        waitingFor: null,
        tool: null,
        source: "hook",
        at: "t",
        session: "s",
        prompt: null,
      } as const
      r.team = evolve(r.team, { _tag: "ActivityObserved", ...launch, activity })
      return r.team.git!.tasks.task?.attempt ?? 0
    }
    expect([seen("idle"), seen("working")]).toEqual([0, 0])
    const save = { _tag: "SaveResult", branch: "work", newFiles: [] } as const
    expect(() => r.run("User", save)).toThrow("the agent is working")
    expect(seen("idle")).toBe(1)
    expect(() => r.run("User", save)).toThrow("still reading the changes")
  })

  it("only an agent that can work alone, and in a terminal only one that can run there", () => {
    const leads: DecideContext = { capabilities: () => ({ ...fresh, roles: ["lead"] }) }
    expect(() => new Rules().run("User", START, leads)).toThrow("sim-b cannot work on a task alone")
    const inTerminal = { ...START, runtime: "terminal" } as const
    expect(() => new Rules().run("User", inTerminal)).toThrow("sim-b cannot run in a terminal on this server")
  })

  it("a new session is told what was said, newest kept when it is too long, and not what never arrived", () => {
    const r = new Rules().run("User", START).inspected(1).launched("l1").turn("l1", "t1", "First.")
    r.run("User", say("second?")).turn("l1", "t2", "Second.")
    // Stopped before it was sent: the user can still send it, so it is not told as said.
    r.run("User", say("never sent")).run("User", { _tag: "StopTeam" })
    const all = recentConversation(r.team, "agent", r.events)
    expect(all).toEqual({
      conversation: [
        { from: "you", text: "First." },
        { from: "user", text: "second?" },
        { from: "you", text: "Second." },
      ],
    })
    expect(recentConversation(r.team, "agent", r.events, 14)).toEqual({
      conversation: [
        { from: "user", text: "second?" },
        { from: "you", text: "Second." },
      ],
      earlierLeftOut: true,
    })
  })
})

// ---- real servers ----------------------------------------------------------------------

const worlds: Array<World> = []
const dirs: Array<string> = []
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.cleanup()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** What the agent said it was told, turn by turn. */
const said = async (w: World) => (await w.read()).events.flatMap((e) => (e._tag === "AgentSaid" ? [e.text] : []))
const idle = (t: Team) => t.agents.agent?.process === "running" && t.agents.agent.ready && t.agents.agent.turn === null
const talk = async (w: World, text: string, spoken: number) => {
  expect((await w.user(say(text))).status).toBe(200)
  await w.until(`answer ${spoken}`, async () => (await said(w)).length === spoken)
  await w.untilTeam("the turn's end", idle)
}

describe("a direct task, from the first message on", () => {
  it.each(["claude", "codex", "dsh"] as const)(
    "%s: five turns in one session; continued after a stop, it is told what was said",
    async (provider: Provider) => {
      const dir = mkdtempSync(join(tmpdir(), "c3-direct-"))
      dirs.push(dir)
      const repo = makeRepo(dirs, { dirty: true })
      const bridges = realBridges(dir)
      const w = new World({ plan: { tasks: [], reviewer: null } })
      worlds.push(w)
      await w.start({
        access: "worker-tools",
        repo,
        extraProviders: {
          claude: bridges.claude("fake-t2"),
          codex: bridges.codex("fake-t2"),
          dsh: fakeDsh(join(dir, "dsh-install"), { mode: "direct", log: join(dir, "acp.jsonl") }),
        },
      })
      await w.user({ _tag: "StartDirect", task: "/fix the typo", provider })
      await w.until("the first answer", async () => (await said(w)).length === 1, 40_000)
      await w.untilTeam("the first turn's end", idle)
      for (const n of [2, 3, 4, 5]) await talk(w, `message ${n}`, n)
      const words = await said(w)
      // Word for word, with the line before it. (Codex and dsh get their instructions with the first.)
      expect(words[0]).toMatch(/The user says:\n\n\/fix the typo$/)
      expect(words.slice(1)).toEqual([2, 3, 4, 5].map((n) => `Heard: The user says:\n\nmessage ${n}`))

      // It works in a worktree of the last commit. The user's unsaved changes are named and not in it.
      const before = await w.team()
      expect(before.git!.inspection!.warnings.map((x) => x.kind)).toContain("uncommitted-changes")
      const { path, base } = before.worktrees.agent!
      expect(base).toBe(gitIn(repo, "rev-parse", "HEAD"))
      expect(readFileSync(join(path, "src/api/a.txt"), "utf8")).toBe("committed\n")
      expect(existsSync(join(path, "src/api/new.txt"))).toBe(false)
      expect(Object.keys(before.agents)).toEqual(["agent"])

      await w.user({ _tag: "StopTeam" })
      await w.untilTeam("the stop", (t) => t.status === "stopped")
      await w.user({ _tag: "ResumeTeam" })
      await w.until("the answer after the stop", async () => (await said(w)).length === 6, 40_000)
      const told = (await said(w))[5]!
      const body = JSON.parse(told.slice(told.indexOf("[continue] ") + "[continue] ".length))
      expect(body).toMatchObject({ session: "new", task: "/fix the typo" })
      expect(body.conversation.filter((c: any) => c.from === "user").map((c: any) => c.text)).toEqual(
        [2, 3, 4, 5].map((n) => `message ${n}`),
      )
      expect(body.conversation.filter((c: any) => c.from === "you")).toHaveLength(5)
      const after = await w.team()
      expect([after.worktrees.agent!.path, after.faults]).toEqual([path, []])
      // The conversation is read from the log each time, not saved again with the message.
      expect(after.messages.at(-1)!.body).not.toHaveProperty("conversation")
      // And it goes on.
      await w.untilTeam("the turn's end", idle)
      await talk(w, "message 7", 7)
    },
  )

  it("changes files in its worktree once the user approves; the checkout stays as it is", async () => {
    const repo = makeRepo(dirs)
    const w = new World({
      plan: { tasks: [], reviewer: null },
      behavior: { solo: { work: [{ kind: "file", path: "src/api/a.txt", content: "changed\n" }] } },
    })
    worlds.push(w)
    await w.start({ access: "worker-tools", repo })
    const approver = autoApprove(w)
    await w.user({ _tag: "StartDirect", task: "change it", provider: "sim-b" })
    const team = await w.untilTeam("the change", (t) => t.approvals[0]?.state === "done" && idle(t))
    await approver.stop()
    expect(readFileSync(join(team.worktrees.agent!.path, "src/api/a.txt"), "utf8")).toBe("changed\n")
    expect(gitIn(repo, "status", "--porcelain")).toBe("")
  })

  it("says why when the repository cannot be used, and starts after it is corrected", async () => {
    const repo = makeRepo(dirs, { commit: false })
    const w = new World({ plan: { tasks: [], reviewer: null } })
    worlds.push(w)
    await w.start({ access: "worker-tools", repo })
    await w.user({ _tag: "StartDirect", task: "change it", provider: "sim-b" })
    const refused = await w.untilTeam("the refusal", (t) => t.agents.agent?.process === "interrupted")
    expect(refused.git!.inspection!.refused).toMatch(/commit/)
    gitIn(repo, "add", ".")
    gitIn(repo, "commit", "-q", "-m", "start")
    await w.user({ _tag: "ResumeTeam" })
    await w.untilTeam("its turn", (t) => idle(t) && t.messages.at(-1)?.delivery === "delivered")
    const told = w.log().find((e) => e.event === "turn")!.data
    expect(told.at(-1).kind).toBe("continue")
  })
})

it("a direct task in a terminal: the task on its command line, then c3code check for each message", async () => {
  const repo = makeRepo(dirs)
  const t = await terminalSetup({ repo })
  await t.w.user({ _tag: "StartDirect", task: "fix the typo", provider: "claude", runtime: "terminal" })
  const team = await t.w.untilTeam("its first turn", (x) => x.agents.agent?.turn?.phase === "active", 40_000)
  await t.w.until("the program to start", () => t.start() !== undefined)
  expect(t.start().cwd).toBe(realpathSync(team.worktrees.agent!.path))
  const first = (t.start().argv as Array<string>).at(-1)!
  expect(first).toMatch(/The user says:\n\nfix the typo$/)
  expect(first).not.toMatch(/c3code (submit|ask|plan)\b/)
  expect((await t.run('c3code submit "done"')).status).toBe(2)
  await t.hook("Stop")
  await t.w.untilTeam("the turn's end", (x) => x.agents.agent?.turn === null)
  await t.w.user(say("and the other one"))
  await t.w.until("the pointer", () => t.input().includes("You have 1 new message from C3Code (user)"))
  const checked = await t.run("c3code check")
  expect(checked.stdout).toContain('[user] {"text":"and the other one"}')
  expect(checked.stdout).toContain("The user's task: fix the typo")
})
