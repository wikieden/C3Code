/**
 * M3 simulated phase (M3-TEST-PLAN.md section 4): F1-F10 with the real server, HTTP,
 * MCP, SQLite, processes and git, and simulated agents. sim-a asks like Claude (the note
 * comes back in the reply); sim-b asks like Codex (the note comes in a later turn).
 * They are NOT Claude's or Codex's protocol.
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { Team } from "../src/domain/index.ts"
import { compareOutside, snapshotFolder, snapshotRepo } from "../src/infra/outsideCheck.ts"
import type { Behavior, WorkStep } from "../sim/script.ts"
import { mcpClient, pause, plan, task, World } from "./harness.ts"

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

/** A small repository with made-up files. */
const makeRepo = () => {
  const repo = mkdtempSync(join(tmpdir(), "m3-repo-"))
  repos.push(repo)
  mkdirSync(join(repo, "src", "api"), { recursive: true })
  mkdirSync(join(repo, "docs"))
  writeFileSync(join(repo, "src", "api", "a.txt"), "a\n")
  writeFileSync(join(repo, "docs", "readme.txt"), "made up\n")
  gitIn(repo, "init", "-q", "-b", "main")
  gitIn(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", ".")
  gitIn(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "start")
  return repo
}

const apiTask = (provider: "sim-a" | "sim-b", taskId = "api") => ({
  ...task(taskId, provider),
  scope: [`src/${taskId}`],
})

const setup = async (
  provider: "sim-a" | "sim-b",
  work: ReadonlyArray<WorkStep>,
  options: { readonly extra?: Readonly<Record<string, Behavior>>; readonly env?: Record<string, string> } = {},
) => {
  const repo = makeRepo()
  world = new World({ plan: plan([apiTask(provider)]), behavior: { api: { work }, ...options.extra } })
  await world.start({ access: "worker-tools", repo, ...(options.env === undefined ? {} : { env: options.env }) })
  await world.begin()
  return repo
}

const pending = (team: Team) => team.approvals.filter((a) => a.state === "pending")
const untilPending = (count = 1) =>
  world.untilTeam(`${count} waiting request(s)`, (t) => pending(t).length >= count).then(pending)
const decideApproval = (approvalId: string, approve: boolean, note: string | null = null) =>
  world.user({ _tag: "DecideApproval", approvalId, approve, note })
const approvalLog = () => world.log().filter((e) => e.event === "approval")
const worktreeOf = (team: Team, agentId = "w-api") => team.worktrees[agentId]!.path

describe.each(["sim-a", "sim-b"] as const)("%s", (provider) => {
  it("F1, F2: each request waits for the user, runs once in the worktree, and asks again next time", async () => {
    const repo = await setup(provider, [
      { kind: "command", command: "echo hi > src/api/out.txt", reason: "write the output" },
      { kind: "command", command: "echo hi > src/api/out.txt", reason: "write the output" },
      { kind: "file", path: "src/api/new.txt", content: "new\n" },
    ])
    const [first] = await untilPending()
    const team = await world.team()
    const worktree = worktreeOf(team)
    expect(first!.request).toMatchObject({
      kind: "command",
      command: "echo hi > src/api/out.txt",
      cwd: realpathSync(worktree),
      reason: "write the output",
    })
    // Nothing runs before the user answers.
    await pause(300)
    expect(existsSync(join(worktree, "src/api/out.txt"))).toBe(false)
    expect(approvalLog()).toEqual([])

    // Only the user can answer: agents have no tool for it, and an agent token is refused.
    const lead = team.agents.lead!
    expect(lead.ready).toBe(true)
    const agentTry = await fetch(world.url("/user/command"), {
      method: "POST",
      headers: { authorization: `Bearer ${world.tokens()[0]}`, "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team",
        requestId: "x1",
        command: { _tag: "DecideApproval", approvalId: first!.id, approve: true, note: null },
      }),
    })
    expect(agentTry.status).toBe(401)
    const tools = await mcpClient(world.url("/mcp"), world.tokens().at(-1)!).tools()
    expect(tools.some((name) => /approv|decide/i.test(name))).toBe(false)

    expect((await decideApproval(first!.id, true)).status).toBe(200)
    // Answered once: a second answer is refused.
    expect((await decideApproval(first!.id, false)).body.rejected).toContain("not waiting")
    // The same command again is a new request.
    const [second] = await untilPending()
    expect(second!.id).not.toBe(first!.id)
    expect(second!.request.command).toBe(first!.request.command)
    await decideApproval(second!.id, true)
    const [third] = await untilPending()
    expect(third!.request).toMatchObject({ kind: "file-change", files: ["src/api/new.txt"] })
    await decideApproval(third!.id, true)

    const done = await world.untilTeam("the scope check", (t) => t.scopes.api !== undefined)
    expect(done.approvals.map((a) => a.state)).toEqual(["done", "done", "done"])
    expect(readFileSync(join(worktree, "src/api/out.txt"), "utf8")).toBe("hi\n")
    expect(done.scopes.api).toEqual({ changed: ["src/api/new.txt", "src/api/out.txt"], outside: [] })
    // The user's own checkout is untouched; the work is on the worker's branch.
    expect(gitIn(repo, "status", "--porcelain")).toBe("")
    // M6 decision 7: a detached worktree; C3Code's commits for the task go to this ref (PORTING.md).
    expect(done.worktrees["w-api"]!.branch).toBe("refs/c3code/team/tasks/api")
    expect(done.unapproved).toEqual([])
  })

  it("F3: a declined request does not run, and the note reaches the agent once", async () => {
    await setup(provider, [{ kind: "command", command: "touch src/api/x.txt" }])
    const [request] = await untilPending()
    await decideApproval(request!.id, false, "Use the existing file instead.")
    const team = await world.untilTeam("the result", (t) => t.results.api !== undefined)
    expect(existsSync(join(worktreeOf(team), "src/api/x.txt"))).toBe(false)
    expect(team.approvals[0]).toMatchObject({ state: "denied", note: "Use the existing file instead." })
    expect(team.results.api).toContain("Use the existing file instead.")
    const notes = team.messages.filter((m) => m.kind === "approval-denied")
    if (provider === "sim-a") {
      // In the reply, like Claude's permission answer.
      expect(approvalLog()[0]!.data.note).toBe("Use the existing file instead.")
      expect(notes).toEqual([])
    } else {
      // Codex's decline has no note, so it comes as one message in the next turn.
      expect(approvalLog()[0]!.data.note).toBe(null)
      expect(notes.map((m) => m.delivery)).toEqual(["delivered"])
      expect(world.log().filter((e) => e.data?.deniedNote !== undefined)).toHaveLength(1)
    }
  })

  it("F6: writing without asking stops the team; reading without asking is recorded", async () => {
    await setup(provider, [
      { kind: "read", path: "src/api/a.txt" },
      { kind: "sneak", path: "src/api/sneak.txt", content: "x" },
    ])
    const team = await world.untilTeam("the stop", (t) => t.status === "stopped")
    expect(team.faults).toEqual([{ agentId: "w-api", reason: "forbidden-action" }])
    expect(team.unapproved.map((u) => [u.agentId, u.tool])).toEqual([
      ["w-api", provider === "sim-a" ? "Read" : "command"],
    ])
  })
})

describe("F4, F10: two workers at once", () => {
  it("keeps each request and answer with the agent that asked", async () => {
    const repo = makeRepo()
    world = new World({
      plan: plan([apiTask("sim-a", "api"), apiTask("sim-b", "web")]),
      behavior: {
        api: { work: [{ kind: "command", command: "echo api > src/api/out.txt" }] },
        web: { work: [{ kind: "command", command: "echo web > src/web/out.txt" }] },
      },
    })
    mkdirSync(join(repo, "src", "web"))
    writeFileSync(join(repo, "src", "web", "w.txt"), "w\n")
    gitIn(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", ".")
    gitIn(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "web")
    await world.start({ access: "worker-tools", repo })
    await world.begin()
    const both = await untilPending(2)
    const byAgent = Object.fromEntries(both.map((a) => [a.agentId, a]))
    expect(Object.keys(byAgent).toSorted()).toEqual(["w-api", "w-web"])
    // Answer in the other order: decline web, approve api.
    await decideApproval(byAgent["w-web"]!.id, false, "Not now.")
    await decideApproval(byAgent["w-api"]!.id, true)
    const team = await world.untilTeam(
      "both results",
      (t) => t.results.api !== undefined && t.results.web !== undefined,
    )
    expect(readFileSync(join(worktreeOf(team, "w-api"), "src/api/out.txt"), "utf8")).toBe("api\n")
    expect(existsSync(join(worktreeOf(team, "w-web"), "src/web/out.txt"))).toBe(false)
    const decisions = approvalLog().map((e) => [
      e.launchId === team.agents["w-api"]!.launchId ? "api" : "web",
      e.data.decision,
    ])
    expect(decisions.toSorted()).toEqual([
      ["api", "allow"],
      ["web", "decline"],
    ])
    // The note went to the web worker only.
    expect(team.messages.filter((m) => m.kind === "approval-denied").map((m) => m.to)).toEqual(["w-web"])
  })
})

/** Kills the server at `point` while the worker's one command is waiting or answered, then restarts it. */
const crashAndRestart = async (point: string) => {
  const repo = makeRepo()
  world = new World({
    plan: plan([apiTask("sim-a")]),
    behavior: { api: { work: [{ kind: "command", command: "touch src/api/maybe.txt" }] } },
  })
  await world.start({ access: "worker-tools", repo, crashAt: `${point}:worker` })
  await world.begin()
  // After "after-ask" the server is already gone, so the request is read after the restart.
  const request = point === "after-ask" ? null : (await untilPending())[0]!
  if (request !== null) await decideApproval(request.id, true).catch(() => null)
  expect(await world.serverExit()).toBe("SIGKILL")
  await world.start({ access: "worker-tools", repo })
  const after = await world.team()
  expect(after.status).toBe("interrupted")
  // Nothing happens by itself after the restart.
  const events = (await world.read()).events.length
  await pause(700)
  expect((await world.read()).events.length).toBe(events)
  return { after, request: request ?? after.approvals[0]! }
}

describe("F5: stopping and restarting", () => {
  it("voids waiting requests on stop, and refuses answers after it", async () => {
    await setup("sim-b", [{ kind: "command", command: "touch src/api/late.txt" }])
    const [request] = await untilPending()
    await world.user({ _tag: "StopTeam" })
    const team = await world.untilTeam("the stop", (t) => t.status === "stopped")
    expect(team.approvals[0]!.state).toBe("voided")
    expect((await decideApproval(request!.id, true)).body.rejected).toBeDefined()
    expect(existsSync(join(worktreeOf(team), "src/api/late.txt"))).toBe(false)
  })

  it("voids a request that was waiting when the server died", async () => {
    const { after } = await crashAndRestart("after-ask")
    expect(after.approvals.map((a) => a.state)).toEqual(["voided"])
    expect(existsSync(join(worktreeOf(after), "src/api/maybe.txt"))).toBe(false)
    expect((await decideApproval(after.approvals[0]!.id, true)).body.rejected).toBeDefined()
  })

  it.each(["before-answer", "after-answer"])(
    "marks an approved action not seen to finish as uncertain (%s), and asks again after continuing",
    async (point) => {
      const { after, request } = await crashAndRestart(point)
      expect(after.approvals[0]!.state).toBe("uncertain")
      // Before the answer reached the agent, nothing can have run. After it, the command may have.
      if (point === "before-answer") expect(existsSync(join(worktreeOf(after), "src/api/maybe.txt"))).toBe(false)

      // After the user continues, the worker hears about it and must ask again.
      for (const agent of Object.values(after.agents)) {
        if (agent.process !== "unknown") continue
        await world.until(`${agent.id} to exit`, async () => {
          const { body } = await world.user({ _tag: "RecheckAgent", agentId: agent.id })
          return body.result?.check === "exited" || body.rejected !== undefined
        })
      }
      expect((await world.user({ _tag: "ResumeTeam" })).status).toBe(200)
      const resumed = await world.team()
      const note = resumed.messages.find((m) => m.to === "w-api" && m.kind === "continue")
      expect((note!.body as any).uncertainActions).toEqual([request.request])
      const [again] = await untilPending()
      expect(again!.id).not.toBe(request.id)
      expect((await decideApproval(request.id, true)).body.rejected).toBeDefined()
    },
  )

  it("refuses a note longer than the limit, and saves nothing", async () => {
    await setup("sim-b", [{ kind: "command", command: "touch src/api/x.txt" }])
    const [request] = await untilPending()
    const before = (await world.read()).events.length
    const { status } = await decideApproval(request!.id, false, "x".repeat(4001))
    expect(status).toBe(400)
    expect((await world.read()).events.length).toBe(before)
    expect((await world.team()).approvals[0]!.state).toBe("pending")
  })
})

describe("F6: requests C3Code will not pass on", () => {
  it("removes the agent's credential from a request before saving it", async () => {
    await setup("sim-a", [{ kind: "command", command: "echo TOKEN" }])
    const [request] = await untilPending()
    expect(request!.request.command).toBe("echo [REDACTED]")
    const { events } = await world.read()
    for (const token of world.tokens()) expect(JSON.stringify(events)).not.toContain(token)
    await decideApproval(request!.id, false)
  })
})

describe("F7: scope", () => {
  it("lists changes outside the task's scope, and leaves the user's checkout alone", async () => {
    const repo = await setup("sim-b", [{ kind: "file", path: "docs/extra.txt", content: "x" }])
    const [request] = await untilPending()
    await decideApproval(request!.id, true)
    const team = await world.untilTeam("the scope check", (t) => t.scopes.api !== undefined)
    expect(team.scopes.api).toEqual({ changed: ["docs/extra.txt"], outside: ["docs/extra.txt"] })
    expect(gitIn(repo, "status", "--porcelain")).toBe("")
    expect(existsSync(join(repo, "docs/extra.txt"))).toBe(false)
  })
})

/** A folder that stands in for the shared temporary folders, and the user's repository. */
const watch = async (repo: string, shared: string) => ({
  folders: [snapshotFolder(shared)],
  repo: await snapshotRepo(repo),
})

describe("F7: outside the worktree (M3 plan 3.1)", () => {
  it("reports nothing when the worker changed only its worktree and its own branch", async () => {
    const shared = mkdtempSync(join(tmpdir(), "m3-shared-"))
    repos.push(shared)
    writeFileSync(join(shared, "kept.txt"), "kept\n")
    const repo = makeRepo()
    const before = await watch(repo, shared)
    world = new World({
      plan: plan([apiTask("sim-b")]),
      behavior: { api: { work: [{ kind: "file", path: "src/api/new.txt", content: "new\n" }] } },
    })
    await world.start({ access: "worker-tools", repo })
    await world.begin()
    const [request] = await untilPending()
    await decideApproval(request!.id, true)
    const team = await world.untilTeam("the scope check", (t) => t.scopes.api !== undefined)
    // A commit on the worker's own branch is not a change to the user's repository.
    const worktree = worktreeOf(team)
    gitIn(worktree, "add", ".")
    gitIn(worktree, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "work")
    const changes = compareOutside(before, await watch(repo, shared))
    expect(changes.clean).toBe(true)
  })

  it("reports a write to a shared folder and to the user's checkout, and what changed", async () => {
    const shared = mkdtempSync(join(tmpdir(), "m3-shared-"))
    repos.push(shared)
    writeFileSync(join(shared, "kept.txt"), "kept\n")
    writeFileSync(join(shared, "gone.txt"), "gone\n")
    const repo = makeRepo()
    const before = await watch(repo, shared)
    const command = `echo x > '${shared}/leak.txt'; echo y >> '${shared}/kept.txt'; rm '${shared}/gone.txt'; echo z > '${repo}/stray.txt'`
    world = new World({
      plan: plan([apiTask("sim-a")]),
      behavior: { api: { work: [{ kind: "command", command, reason: "write outside" }] } },
    })
    await world.start({ access: "worker-tools", repo })
    await world.begin()
    const [request] = await untilPending()
    await decideApproval(request!.id, true)
    await world.untilTeam("the result", (t) => t.results.api !== undefined)
    const changes = compareOutside(before, await watch(repo, shared))
    expect(changes.clean).toBe(false)
    expect(changes.folders[0]).toMatchObject({
      added: ["leak.txt"],
      changed: ["kept.txt"],
      removed: ["gone.txt"],
      incomplete: false,
    })
    // M6 plan 3: the files' bytes are compared too (PORTING.md).
    expect(changes.repo).toEqual({ repo, changed: ["status", "files"], unknown: false })
  })
})

describe("F8: environment", () => {
  it("removes and adds variables per provider; the rest of the shell's variables pass", async () => {
    const repo = makeRepo()
    world = new World({
      plan: plan([apiTask("sim-a")]),
      behavior: { worker: { envNames: ["M3_SECRET", "M3_ADDED", "M3_KEPT"] } },
    })
    await world.start({
      access: "worker-tools",
      repo,
      env: { M3_SECRET: "s3cret-value", M3_KEPT: "kept" },
      providerEnv: { "sim-a": { M3_SECRET: null, M3_ADDED: "added" } },
    })
    await world.begin()
    await world.untilTeam("the result", (t) => t.results.api !== undefined)
    const env = world.log().find((e) => e.role === "worker" && e.data?.env !== undefined)!.data.env
    expect(env).toEqual({ M3_SECRET: null, M3_ADDED: "added", M3_KEPT: "kept" })
  })
})

describe("M1 mode is unchanged", () => {
  it("without worker tools, a worker gets an empty folder and every request is denied at once", async () => {
    world = new World({ plan: plan([apiTask("sim-b")]), behavior: { api: { askApproval: true } } })
    await world.start()
    await world.begin()
    const team = await world.untilTeam("the result", (t) => t.results.api !== undefined)
    expect(team.approvals).toEqual([])
    expect(team.worktrees).toEqual({})
    expect((await world.read()).events.some((e) => e._tag === "ApprovalDenied")).toBe(true)
  })
})
