/**
 * M4 simulated phase (M4-TEST-PLAN.md section 3): A1-A8 with the real server, HTTP, MCP,
 * SQLite, processes and git, the real ACP bridge (agents/acp-bridge.ts) and the official
 * ACP SDK on both sides, and a fake ACP agent (fixtures/fake-acp.ts) as the worker. The
 * fake is NOT dsh or Antigravity: it shows that C3Code handles what ACP allows.
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { Team } from "@c3code/core"
import { type FakeDshOptions, fakeDsh } from "./fakeDsh.ts"
import { isAlive, plan, World } from "./harness.ts"

let world: World
const repos: Array<string> = []
afterEach(async () => {
  await world.cleanup()
  for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const gitIn = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim()

const makeRepo = () => {
  const repo = mkdtempSync(join(tmpdir(), "m4-repo-"))
  repos.push(repo)
  mkdirSync(join(repo, "src", "api"), { recursive: true })
  writeFileSync(join(repo, "src", "api", "a.txt"), "a\n")
  gitIn(repo, "init", "-q", "-b", "main")
  gitIn(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", ".")
  gitIn(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "start")
  return repo
}

/**
 * A team whose one worker is the fake ACP agent behind the real bridge, in `mode`, installed
 * as a stand-in dsh (test/fakeDsh.ts) so the launch passes C3Code's dsh checks.
 */
const setup = async (mode: string, install: Omit<FakeDshOptions, "mode" | "log"> = {}) => {
  const repo = makeRepo()
  world = new World({
    plan: plan([{ taskId: "api", goal: "goal of api", scope: ["src/api"], doneWhen: "api works", provider: "dsh" }]),
    behavior: {},
  })
  const agentLog = join(world.dir, "acp.jsonl")
  const dsh = fakeDsh(join(world.dir, "install"), {
    ...install,
    mode,
    log: agentLog,
    bridgeArgs: ["--report", join(world.dir, "bridge-{launch}.json")],
  })
  await world.start({ access: "worker-tools", repo, extraProviders: { dsh } })
  await world.begin()
  const events = () =>
    existsSync(agentLog)
      ? readFileSync(agentLog, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { event: string; data: any; pid: number })
      : []
  return { repo, events, seen: (event: string) => events().filter((e) => e.event === event) }
}

const pending = (team: Team) => team.approvals.filter((a) => a.state === "pending")
const untilPending = () => world.untilTeam("a waiting request", (t) => pending(t).length > 0).then(pending)
const decide = (approvalId: string, approve: boolean, note: string | null = null) =>
  world.user({ _tag: "DecideApproval", approvalId, approve, note })
const worktreeOf = (team: Team) => team.worktrees["w-api"]!.path

describe("A1, A2: connect, ask, approve, close", () => {
  it("asks once with the command, runs it after approval, and closes the session on stop", async () => {
    const { seen } = await setup("ok")
    const [request] = await untilPending()
    expect(request!.request).toMatchObject({
      kind: "command",
      tool: "execute",
      command: "mkdir -p src/api && touch src/api/out.txt",
    })
    await decide(request!.id, true)
    // The result comes over MCP and the command's end over ACP, so either can be first.
    const team = await world.untilTeam(
      "the result and the command's end",
      (t) => t.results.api !== undefined && t.approvals.every((a) => a.state !== "approved"),
    )
    expect(team.approvals.map((a) => a.state)).toEqual(["done"])
    expect(existsSync(join(worktreeOf(team), "src/api/out.txt"))).toBe(true)
    expect(team.unapproved).toEqual([])
    // The bridge offers no client file system or terminal, and gives C3Code's MCP as HTTP.
    expect(seen("initialize")[0]!.data.clientCapabilities).toMatchObject({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    })
    // The real path (/var is /private/var on macOS), as dsh needs an absolute workspace.
    expect(seen("session/new")[0]!.data).toEqual({ cwd: realpathSync(worktreeOf(team)), mcp: ["http"] })
    // Only the one-time option was chosen.
    expect(seen("permission")[0]!.data).toEqual({ outcome: "selected", optionId: "yes" })
    const pid = seen("initialize")[0]!.pid
    await world.user({ _tag: "StopTeam" })
    await world.untilTeam("the stop", (t) => t.status === "stopped")
    await world.until("the session to close", () => seen("session/close").length === 1)
    await world.until("the agent to exit", async () => !(await isAlive(pid)))
  })

  it("a declined request does not run, and the note comes in the next turn", async () => {
    const { seen } = await setup("ok")
    const [request] = await untilPending()
    await decide(request!.id, false, "Use the existing file instead.")
    const team = await world.untilTeam("the result", (t) => t.results.api !== undefined)
    expect(existsSync(join(worktreeOf(team), "src/api/out.txt"))).toBe(false)
    expect(seen("permission")[0]!.data).toEqual({ outcome: "selected", optionId: "no" })
    expect(team.approvals[0]).toMatchObject({ state: "denied", note: "Use the existing file instead." })
    expect(team.messages.filter((m) => m.kind === "approval-denied").map((m) => m.delivery)).toEqual(["delivered"])
    expect(team.results.api).toContain("Use the existing file instead.")
  })
})

describe("A3: stop while a request waits", () => {
  it("voids the request, tells the agent it was cancelled, cancels the prompt and closes the session", async () => {
    const { seen } = await setup("wait")
    await untilPending()
    await world.user({ _tag: "StopTeam" })
    const team = await world.untilTeam("the stop", (t) => t.status === "stopped")
    expect(team.approvals.map((a) => a.state)).toEqual(["voided"])
    await world.until("the session to close", () => seen("session/close").length === 1)
    expect(seen("permission")[0]!.data).toEqual({ outcome: "cancelled" })
    expect(seen("session/cancel")).toHaveLength(1)
    expect(existsSync(join(worktreeOf(team), "src/api/out.txt"))).toBe(false)
  })
})

describe("A4: a change made without a request", () => {
  it("is recorded and found by the scope check, without stopping the team (cooperative)", async () => {
    await setup("unasked-write")
    // The record comes through the bridge's output and the result over HTTP, so either may be
    // saved first (seen under load): wait for both.
    const team = await world.untilTeam(
      "the result and the record",
      (t) => t.results.api !== undefined && t.unapproved.length > 0,
    )
    expect(team.unapproved.map((u) => [u.agentId, u.tool])).toEqual([["w-api", "edit"]])
    expect(team.faults).toEqual([])
    expect(readFileSync(join(worktreeOf(team), "src/api/sneak.txt"), "utf8")).toBe("x\n")
    // M6 criterion 6: the exit check lists the file and the unrecorded tool call, for the user to confirm.
    const recorded = await world.untilTeam("the record", (t) => t.git?.tasks.api?.record != null)
    const unapproved = recorded.git!.tasks.api!.record!.unapproved!
    expect(unapproved.files).toContain("src/api/sneak.txt")
    expect(unapproved.tools.map((u) => u.tool)).toEqual(["edit"])
    expect(recorded.git!.merge.commit).toBeNull()
  })
})

describe("A5: continuing on its own", () => {
  it("output after the turn ended stops the team", async () => {
    await setup("self-continue")
    const team = await world.untilTeam("the stop", (t) => t.status === "stopped")
    expect(team.faults).toEqual([{ agentId: "w-api", reason: "unexpected-turn" }])
  })
})

describe("A6: requests the bridge does not support", () => {
  it("are answered at once with method not found, and the agent goes on", async () => {
    const { seen } = await setup("ext-request")
    await world.untilTeam("the result", (t) => t.results.api !== undefined)
    expect(seen("ext-request-error").map((e) => e.data)).toEqual([-32601])
  })
})

describe("A7: an agent without HTTP MCP", () => {
  it("reaches C3Code's tools through the stdio forwarder, with this launch's credential", async () => {
    const { seen } = await setup("stdio-mcp")
    const [request] = await untilPending()
    await decide(request!.id, true)
    const team = await world.untilTeam("the result", (t) => t.results.api !== undefined)
    expect(team.results.api).toBe("done")
    expect(seen("session/new")[0]!.data.mcp).toEqual(["stdio"])
    expect(seen("stdio-tools")[0]!.data).toEqual(expect.arrayContaining(["ask_lead", "submit_result"]))
    // The credential went in the forwarder's environment, never its arguments.
    const args = JSON.stringify(seen("session/new"))
    for (const token of world.tokens()) expect(args).not.toContain(token)
  })
})

describe("A8: tools C3Code forbids", () => {
  it.each(["subagent", "fetch"])("%s stops the team", async (mode) => {
    await setup(mode)
    const team = await world.untilTeam("the stop", (t) => t.status === "stopped")
    expect(team.faults).toEqual([{ agentId: "w-api", reason: "forbidden-action" }])
  })
})

describe("M5 criterion 5: dsh only with C3Code's safeguards", () => {
  it.each([
    ["another dsh version", { version: "0.2.3" }, /not the tested version/],
    ["no ask plugin patch", { withoutAskPatch: true }, /must load C3Code's ask plugin/],
    ["no wait for the plugin", { withoutRequireStderr: true }, /wait for the dsh plugin/],
  ] as const)("is not started with %s", async (_, install, reason) => {
    const { events } = await setup("ok", install)
    const team = await world.untilTeam("the refusal", (t) => t.agents["w-api"]?.process === "interrupted")
    expect(team.agents["w-api"]!.detail).toMatch(reason)
    expect(team.agents["w-api"]!.pid).toBeNull()
    expect(events()).toEqual([])
  })

  it("is not started by another program with the right arguments", async () => {
    const { events } = await setup("ok", { command: "/bin/sh" })
    const team = await world.untilTeam("the refusal", (t) => t.agents["w-api"]?.process === "interrupted")
    expect(team.agents["w-api"]!.detail).toContain("must run with the Node that runs C3Code")
    expect(events()).toEqual([])
  })

  it("stops the team when the plugin does not report that it loaded", async () => {
    await setup("ok", { silentPlugin: true })
    // It takes about 11.7 s on an idle computer.
    const team = await world.untilTeam("the stop", (t) => t.status === "stopped", 30_000)
    expect(team.faults).toEqual([{ agentId: "w-api", reason: "safeguard-missing" }])
    expect(team.approvals).toEqual([])
  }, 45_000)
})
