/**
 * O5-3: the lead and the reviewer can run in a terminal too. The user chooses chat (the default)
 * or a terminal for each agent before it starts: the lead when creating the team, the workers
 * and the reviewer when approving the plan; only an agent whose own CLI can run in a terminal
 * here. A lead or reviewer in a terminal uses the `c3code` command for its own tools, under the
 * same rules as the MCP tools, and works in the folder it would have in chat.
 */
import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Actor, Capabilities, Command, Plan } from "@c3code/contracts"
import { decide, emptyTeam, evolve, type DecideContext, type Team } from "@c3code/core"
import { applyInstall, installChanges } from "../src/infra/hooks/install.ts"
import { CLAUDE_HOOKS } from "../src/runtime/providers/claude.ts"
import { CODEX_HOOKS } from "../src/runtime/providers/codex.ts"
import { capabilitiesOf } from "../src/runtime/providers/index.ts"
import { plan, World } from "./harness.ts"
import { stopWorldPtyd } from "./terminalWorld.ts"

vi.setConfig({ testTimeout: 120_000 })

const FAKE = join(import.meta.dirname, "fixtures", "fake-terminal-cli.mjs")

// ---- the rules -------------------------------------------------------------------------

const ok = (result: Team | string) => {
  if (typeof result === "string") throw new Error(result)
  return result
}
const approve = (inTerminal: { tasks: Array<string>; reviewer: boolean }, approveIt = true): Command => ({
  _tag: "DecidePlan",
  version: 1,
  approve: approveIt,
  note: approveIt ? null : "no",
  inTerminal,
})

describe("O5-3: who may run in a terminal", () => {
  const all: Capabilities = { ...capabilitiesOf()("sim-a"), roles: ["lead", "worker", "reviewer"] }
  const context: DecideContext = {
    capabilities: capabilitiesOf({ "sim-a": all, "sim-b": all }),
    terminals: (provider) => provider === "sim-a",
  }
  const user: Actor = { _tag: "User" }
  const system: Actor = { _tag: "System" }
  const run = (team: Team, actor: Actor, command: Command, at: DecideContext = context) => {
    const decision = decide(team, actor, command, at)
    if (decision._tag === "Rejected") return decision.reason
    return decision.events.reduce(evolve, team)
  }
  const create = (lead: "sim-a" | "sim-b", leadRuntime?: "chat" | "terminal") =>
    run(emptyTeam, user, {
      _tag: "CreateTeam",
      goal: "g",
      lead,
      ...(leadRuntime === undefined ? {} : { leadRuntime }),
    })
  const twoTasks: Plan = plan(
    [
      { taskId: "api", goal: "a", scope: ["src/api"], doneWhen: "d", provider: "sim-a" },
      { taskId: "web", goal: "w", scope: ["src/web"], doneWhen: "d", provider: "sim-b" },
    ],
    "sim-a",
  )
  /** A team whose terminal lead proposed `twoTasks`: it is the only one that may, in a turn. */
  const proposed = () => {
    let team = ok(create("sim-a", "terminal"))
    const launchId = "launch-lead"
    team = ok(
      run(team, system, { _tag: "BeginLaunch", agentId: "lead", launchId, tokenHash: "h", runtime: "terminal" }),
    )
    team = ok(run(team, system, { _tag: "BeginTurn", agentId: "lead", launchId, turnId: "t1" }))
    team = ok(run(team, system, { _tag: "RecordProcess", agentId: "lead", launchId, pid: 10, startTime: "s" }))
    return ok(run(team, { _tag: "Agent", agentId: "lead", launchId }, { _tag: "ProposePlan", plan: twoTasks }))
  }
  it("chat is the default; a terminal lead only where its CLI can run in one", () => {
    expect(ok(create("sim-a")).agents.lead!.runtime).toBe("chat")
    expect(ok(create("sim-a", "chat")).agents.lead!.runtime).toBe("chat")
    expect(ok(create("sim-a", "terminal")).agents.lead!.runtime).toBe("terminal")
    expect(create("sim-b", "terminal")).toBe("sim-b cannot run in a terminal on this server")
    // A server with no terminal programs at all.
    const none = { capabilities: context.capabilities }
    expect(run(emptyTeam, user, { _tag: "CreateTeam", goal: "g", lead: "sim-a", leadRuntime: "terminal" }, none)).toBe(
      "sim-a cannot run in a terminal on this server",
    )
  })

  it("workers and the reviewer are chosen when approving, and keep it when they start", () => {
    const team = proposed()
    expect(run(team, user, approve({ tasks: ["web"], reviewer: false }))).toBe(
      "sim-b cannot run in a terminal on this server",
    )
    expect(run(team, user, approve({ tasks: ["nope"], reviewer: false }))).toBe("the plan has no task nope")
    expect(run(team, user, approve({ tasks: ["api"], reviewer: false }, false))).toBe(
      "how agents run can be chosen only when approving",
    )
    // A task given to an agent that can run in one, when approving, may run in one.
    const moved = ok(
      run(team, user, {
        _tag: "DecidePlan",
        version: 1,
        approve: true,
        note: null,
        providers: { web: "sim-a" },
        inTerminal: { tasks: ["web"], reviewer: false },
      }),
    )
    expect(moved.approved!.inTerminal).toEqual({ tasks: ["web"], reviewer: false })

    const approved = ok(run(team, user, approve({ tasks: ["api", "api"], reviewer: true })))
    expect(approved.approved!.inTerminal).toEqual({ tasks: ["api"], reviewer: true })
    const lead: Actor = { _tag: "Agent", agentId: "lead", launchId: "launch-lead" }
    // The lead's turn that proposed the plan is still on; the assignments come in it.
    const assigned = ok(
      run(ok(run(approved, lead, { _tag: "AssignTask", taskId: "api" })), lead, {
        _tag: "AssignTask",
        taskId: "web",
      }),
    )
    expect(assigned.agents["w-api"]!.runtime).toBe("terminal")
    expect(assigned.agents["w-web"]!.runtime).toBe("chat")

    // Without a choice, nobody runs in a terminal.
    const plain = ok(run(team, user, { _tag: "DecidePlan", version: 1, approve: true, note: null }))
    expect(plain.approved!.inTerminal).toBeUndefined()
    expect(ok(run(plain, lead, { _tag: "AssignTask", taskId: "api" })).agents["w-api"]!.runtime).toBe("chat")
  })

  it("a plan without a reviewer has none to run in a terminal", () => {
    let team = ok(create("sim-a"))
    team = ok(run(team, system, { _tag: "BeginLaunch", agentId: "lead", launchId: "l", tokenHash: "h" }))
    team = ok(run(team, system, { _tag: "RecordProcess", agentId: "lead", launchId: "l", pid: 1, startTime: "s" }))
    team = ok(
      run(team, system, {
        _tag: "RecordReady",
        agentId: "lead",
        launchId: "l",
        sessionId: "s",
        tools: [
          "answer_question",
          "ask_user",
          "assign_task",
          "propose_plan",
          "propose_resolution",
          "request_rework",
          "start_review",
        ],
        mcpVersion: "2025-06-18",
      }),
    )
    team = ok(run(team, system, { _tag: "BeginTurn", agentId: "lead", launchId: "l", turnId: "t" }))
    team = ok(
      run(
        team,
        { _tag: "Agent", agentId: "lead", launchId: "l" },
        { _tag: "ProposePlan", plan: { ...twoTasks, reviewer: null } },
      ),
    )
    expect(run(team, user, approve({ tasks: [], reviewer: true }))).toBe("the plan has no reviewer")
  })
})

// ---- real server, real ptyd, the fake CLI as the lead or the reviewer -------------------

const worlds: Array<World> = []
const folders: Array<string> = []
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await stopWorldPtyd(w)
    await w.cleanup()
  }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true })
})

type Cli = "claude" | "codex"

/** One fake CLI program's log and control, for a provider whose agent runs in a terminal. */
const program = (w: World, provider: Cli) => {
  const log = join(w.dir, `cli-${provider}.jsonl`)
  const control = join(w.dir, `control-${provider}.jsonl`)
  const env = { FAKE_CLI_LOG: log, FAKE_CLI_CONTROL: control, FAKE_CLI_HOOKS: provider }
  const cli = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, any>)
      : []
  let lines = 0
  const send = async (fields: Readonly<Record<string, unknown>>) => {
    appendFileSync(control, `${JSON.stringify(fields)}\n`)
    const line = lines++
    await w.until(`${provider} control line ${line}`, () => cli().some((e) => e.event === "control" && e.line === line))
    return line
  }
  const run = async (command: string, input?: string) => {
    const line = await send({ run: command, ...(input === undefined ? {} : { input }) })
    const ran = cli().find((e) => e.event === "run" && e.line === line)!
    return { status: ran.status as number | null, stdout: ran.stdout as string, stderr: ran.stderr as string }
  }
  const input = () =>
    cli()
      .filter((e) => e.event === "input")
      .map((e) => e.data as string)
      .join("")
  return {
    env,
    cli,
    run,
    hook: (hook_event_name: string) => send({ hook_event_name }),
    input,
    start: () => cli().find((e) => e.event === "start"),
  }
}

const setup = async (options: { readonly plan: Plan; readonly repo?: string }) => {
  const w = new World({ plan: options.plan, lifetimeMs: 120_000 })
  worlds.push(w)
  const env = { CLAUDE_CONFIG_DIR: join(w.dir, "claude-config"), CODEX_HOME: join(w.dir, "codex-home"), HOME: w.dir }
  for (const dir of [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME]) mkdirSync(dir)
  const home = join(w.dir, "c3code")
  for (const hooks of [CLAUDE_HOOKS, CODEX_HOOKS]) applyInstall(installChanges(hooks.plan(env), home), home)
  const claude = program(w, "claude")
  const codex = program(w, "codex")
  const fake = { command: process.execPath, args: [FAKE] }
  await w.start({
    ...(options.repo === undefined ? {} : { repo: options.repo, access: "worker-tools" as const }),
    extraProviders: { claude: fake, codex: fake },
    // The name since O5-3: nothing runs in a terminal unless chosen.
    terminal: { programs: { claude: fake, codex: fake } },
    providerEnv: { claude: claude.env, codex: codex.env },
    env,
  })
  return { w, claude, codex }
}

const makeRepo = () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "o5-3-repo-")))
  folders.push(repo)
  mkdirSync(join(repo, "src", "api"), { recursive: true })
  execFileSync("sh", ["-c", "echo a > src/api/a.txt"], { cwd: repo })
  const git = (...args: Array<string>) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo })
  git("init", "-q", "-b", "main")
  git("add", ".")
  git("commit", "-q", "-m", "start")
  return repo
}

const apiTask = {
  taskId: "api",
  goal: "goal of api",
  scope: ["src/api"],
  doneWhen: "api works",
  provider: "sim-a" as const,
}

describe("O5-3: a lead in a terminal", () => {
  it("plans, assigns and reads results with c3code, in an empty folder of its own", async () => {
    const { w, claude } = await setup({ plan: plan([apiTask]) })
    expect(
      (await w.user({ _tag: "CreateTeam", goal: "build the thing", lead: "claude", leadRuntime: "terminal" })).status,
    ).toBe(200)
    await w.untilTeam("the lead's first turn", (t) => t.agents.lead?.turn?.phase === "active")
    await w.until("the program to start", () => claude.start() !== undefined)
    const started = claude.start()!
    expect(started.cwd).toBe(realpathSync(join(w.workRoot, "team", "lead")))
    const first = (started.argv as Array<string>).at(-1)!
    expect(first).toContain("c3code plan -")
    expect(first).toContain('[goal] {"goal":"build the thing"}')
    expect((await w.team()).agents.lead!.runtime).toBe("terminal")

    // Another role's command, and what is not JSON, are wrong use.
    expect(await claude.run('c3code submit "done"')).toMatchObject({ status: 2 })
    expect((await claude.run("c3code plan -", "{not json")).status).toBe(2)
    const bad = await claude.run("c3code plan -", JSON.stringify({ tasks: [] }))
    expect(bad.status).toBe(1)
    expect(bad.stdout).toContain("it does not match what C3Code expects")

    const proposed = await claude.run("c3code plan -", JSON.stringify(plan([apiTask])))
    expect(proposed).toMatchObject({ status: 0 })
    expect(proposed.stdout).toContain("Plan version 1 was proposed.")
    await claude.hook("Stop")
    const pending = await w.untilTeam("the plan", (t) => t.pending !== null && t.agents.lead?.turn === null)
    expect(pending.pending!.plan.tasks.map((t) => t.taskId)).toEqual(["api"])

    expect((await w.user({ _tag: "DecidePlan", version: 1, approve: true, note: null })).status).toBe(200)
    await w.until("the pointer", () => claude.input().includes("You have 1 new message from C3Code (plan-approved)"))
    await w.untilTeam("the lead's turn", (t) => t.agents.lead?.turn?.phase === "active")
    const approved = await claude.run("c3code check")
    expect(approved.stdout).toContain("1. [plan-approved]")
    expect(approved.stdout).toContain("Task api (sim-a): not assigned")

    const assigned = await claude.run("c3code assign api")
    expect(assigned).toMatchObject({ status: 0 })
    expect(assigned.stdout).toContain("The task was given to w-api.")
    await claude.hook("Stop")

    // The worker, in chat, submits; the lead is told in one line and reads it.
    await w.until("the result's pointer", () => claude.input().includes("(result)"))
    await w.untilTeam("the lead's turn", (t) => t.agents.lead?.turn?.phase === "active")
    const result = await claude.run("c3code check")
    expect(result.stdout).toContain('[result] {"taskId":"api"')
    expect(result.stdout).toContain("Task api (sim-a): result: api done")
    expect((await w.team()).agents["w-api"]!.runtime).toBe("chat")
  })
})

describe("O5-3: a reviewer in a terminal", () => {
  it("works in the merged result and submits its review, with comments, with c3code", async () => {
    const repo = makeRepo()
    const { w, codex } = await setup({ plan: plan([apiTask], "codex"), repo })
    await w.begin("sim-a", { tasks: [], reviewer: true })
    await w.untilTeam("the reviewer", (t) => t.agents.reviewer?.turn?.phase === "active")
    await w.until("the reviewer's program", () => codex.start() !== undefined)
    const team = await w.team()
    expect(team.agents.reviewer!.runtime).toBe("terminal")
    expect(team.agents["w-api"]!.runtime).toBe("chat")
    expect(codex.start()!.cwd).toBe(realpathSync(team.git!.review!.path))
    const first = (codex.start()!.argv as Array<string>).at(-1)!
    expect(first).toContain("c3code submit-review -")
    expect(first).toContain("[review-request]")

    expect((await codex.run("c3code check")).stdout).toContain("Goal: build the thing")
    const wrong = await codex.run("c3code submit-review -", JSON.stringify({ verdict: "maybe", summary: "x" }))
    expect(wrong.status).toBe(1)
    expect(wrong.stdout).toContain("it does not match what C3Code expects")
    const comments = [{ path: "src/api/a.txt", line: 1, text: "check the empty case" }]
    const review = { verdict: "issues", summary: "one thing to fix", comments }
    const sent = await codex.run("c3code submit-review -", JSON.stringify(review))
    expect(sent).toMatchObject({ status: 0, stdout: "Your review was submitted. End your turn now.\n" })
    await codex.hook("Stop")
    const reviewed = await w.untilTeam("the review", (t) => t.review !== null)
    expect(reviewed.review).toEqual(review)
    const told = reviewed.messages.find((m) => m.to === "lead" && m.kind === "review")
    expect(told?.body).toEqual(review)
  })
})
