/**
 * O3: workers run as their own CLI in a terminal that ptyd holds. A real server, a real ptyd
 * and a fake CLI (fixtures/fake-terminal-cli.mjs) that records what it was given. Only the
 * terminal's start, its exit, the processes and git count: the fake's output has no format
 * C3Code knows, and the flow goes on regardless (ORCA-ROUTE-PLAN section 9, O3).
 */
import { execFileSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it, vi } from "vitest"
import { PROCESS_DETAIL, type Plan, type TerminalFrame } from "@c3code/contracts"
import { findPtyd } from "@c3code/ptyd/client"
import { isAlive, plan, World } from "./harness.ts"
import { rpcClient } from "./rpcClient.ts"
import { ptydSocket, stopWorldPtyd } from "./terminalWorld.ts"

vi.setConfig({ testTimeout: 60_000 })

const FAKE = join(import.meta.dirname, "fixtures", "fake-terminal-cli.mjs")

const worlds: Array<World> = []
const folders: Array<string> = []
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await stopWorldPtyd(w)
    await w.cleanup()
  }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true })
})

/** A task for a provider that runs in a terminal. */
const terminalTask = (taskId: string, provider: "claude" | "codex", goal = `goal of ${taskId}`) => ({
  taskId,
  goal,
  scope: [`src/${taskId}`],
  doneWhen: `${taskId} works`,
  provider,
})

const makeRepo = () => {
  const repo = mkdtempSync(join(tmpdir(), "o3-repo-"))
  folders.push(repo)
  mkdirSync(join(repo, "src"))
  writeFileSync(join(repo, "src", "a.txt"), "a\n")
  const git = (...args: Array<string>) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo })
  git("init", "-q", "-b", "main")
  git("add", ".")
  git("commit", "-q", "-m", "start")
  return repo
}

interface Options {
  readonly tasks: Plan["tasks"]
  readonly access?: "full" | "ask"
  readonly repo?: string
  readonly claude?: { readonly command: string; readonly args: ReadonlyArray<string> }
  readonly codex?: { readonly command: string; readonly args: ReadonlyArray<string> }
  readonly claudeEnv?: Readonly<Record<string, string>>
  readonly env?: Readonly<Record<string, string>>
  readonly crashAt?: string
  readonly maxFirstTurn?: number
}

/** A server whose Claude and Codex workers run the fake CLI in terminals. */
const setup = async (options: Options) => {
  const w = new World({ plan: plan(options.tasks), lifetimeMs: 60_000 })
  worlds.push(w)
  const cliLog = join(w.dir, "cli.jsonl")
  const fake = { command: process.execPath, args: [FAKE] }
  const server = {
    // Configured for chat too, so the plan may name them; their workers never use it.
    extraProviders: { claude: fake, codex: fake },
    terminal: {
      workers: { claude: options.claude ?? fake, codex: options.codex ?? fake },
      access: options.access,
      ...(options.maxFirstTurn === undefined ? {} : { maxFirstTurn: options.maxFirstTurn }),
    },
    providerEnv: { claude: { FAKE_CLI_LOG: cliLog, ...options.claudeEnv }, codex: { FAKE_CLI_LOG: cliLog } },
    ...(options.repo === undefined ? {} : { repo: options.repo }),
    ...(options.crashAt === undefined ? {} : { crashAt: options.crashAt }),
    env: {
      // In the user's shell; a terminal agent must not get the keys.
      ANTHROPIC_API_KEY: "sk-ant-test-not-a-key",
      OPENAI_API_KEY: "sk-test-not-a-key",
      // Where the user's own logins live, which it must get.
      CLAUDE_CONFIG_DIR: join(w.dir, "claude-config"),
      CODEX_HOME: join(w.dir, "codex-home"),
      HOME: process.env.HOME ?? "/",
      ...options.env,
    },
  }
  await w.start(server)
  const cli = () =>
    existsSync(cliLog)
      ? readFileSync(cliLog, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, any>)
      : []
  return { w, cli, server }
}

const running = (w: World, agentId: string) =>
  w.untilTeam(`${agentId} to run`, (t) => t.agents[agentId]?.process === "running")

describe("O3: a worker in a terminal", () => {
  it("starts the user's own CLI in its worktree, with its first turn as the last argument", async () => {
    const repo = makeRepo()
    // A task that a shell or an argument parser would misread.
    const tricky = `-x "quoted" 'single' $HOME \`cmd\`; rm -rf /\nsecond line\twith a tab`
    const { w, cli } = await setup({
      repo,
      tasks: [terminalTask("api", "claude", tricky), terminalTask("web", "codex")],
    })
    await w.begin()
    const team = await w.untilTeam(
      "both workers to run",
      (t) => t.agents["w-api"]?.process === "running" && t.agents["w-web"]?.process === "running",
    )
    await w.until("both programs to start", () => cli().filter((e) => e.event === "start").length === 2)
    const starts = cli().filter((e) => e.event === "start")
    const claude = starts.find((s) => s.env.C3_LAUNCH_ID === team.agents["w-api"]!.launchId)!
    const codex = starts.find((s) => s.env.C3_LAUNCH_ID === team.agents["w-web"]!.launchId)!

    // Claude: full access, then `--`, then the first turn, exactly as one argument.
    expect(claude.argv.slice(0, 3)).toEqual(["--permission-mode", "bypassPermissions", "--"])
    expect(claude.argv).toHaveLength(4)
    const first = claude.argv[3] as string
    expect(first).toContain("You are a worker in a C3Code team: you do one task")
    expect(first).toContain("Messages from C3Code (1):")
    expect(first).toContain(JSON.stringify(tricky).slice(1, -1))
    // Codex: its folder trusted for this run only, full access, then the turn.
    const trust = codex.argv[1] as string
    expect(codex.argv[0]).toBe("-c")
    expect(trust).toContain(JSON.stringify(codex.cwd))
    expect(trust).toMatch(/^projects=\{.*=\{trust_level="trusted"\}\}$/)
    expect(codex.argv.slice(2, 4)).toEqual(["-c", "features.shell_snapshot=false"])
    expect(codex.argv.slice(4, 6)).toEqual(["--dangerously-bypass-approvals-and-sandbox", "--"])
    expect(codex.argv[6]).toContain("goal of web")

    for (const [start, agentId] of [
      [claude, "w-api"],
      [codex, "w-web"],
    ] as const) {
      // In its own worktree, in a real terminal.
      expect(start.cwd).toBe(realpathSync(team.worktrees[agentId]!.path))
      expect(execFileSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: start.cwd }).toString().trim()).toBe(
        "true",
      )
      expect(start.tty).toBe(true)
      // The user's own login, and no key from C3Code or the user's shell.
      expect(start.env).toMatchObject({
        ANTHROPIC_API_KEY: null,
        OPENAI_API_KEY: null,
        CLAUDE_CONFIG_DIR: join(w.dir, "claude-config"),
        CODEX_HOME: join(w.dir, "codex-home"),
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
      })
      const agent = team.agents[agentId]!
      expect(agent).toMatchObject({ runtime: "terminal", ready: true, pid: start.pid })
      // Handed over with the program's start; the turn stays open until O4's hooks end it.
      expect(agent.turn?.phase).toBe("active")
      const messages = team.messages.filter((m) => m.to === agentId)
      expect(messages.map((m) => m.delivery)).toEqual(["delivered"])
    }
    // The lead stays in chat.
    expect(team.agents.lead?.runtime).toBe("chat")
    expect(team.status).toBe("active")
    // The user is told that these workers run in a terminal, unseen and unapproved by C3Code.
    const providers = await Effect.runPromise(
      Effect.scoped(Effect.flatMap(rpcClient(w.port, w.userToken), (client) => client.ListProviders({}))),
    )
    const by = Object.fromEntries(providers.map((p) => [p.provider, p.notices]))
    expect(by.claude).toContain("terminal-workers")
    expect(by.codex).toContain("terminal-workers")
    expect(by["sim-a"]).not.toContain("terminal-workers")
  })

  it('names each CLI\'s asking mode, and no flag that skips approvals, when access is "ask"', async () => {
    const { w, cli } = await setup({
      access: "ask",
      tasks: [terminalTask("api", "claude"), terminalTask("web", "codex")],
    })
    await w.begin()
    await w.until("both programs to start", () => cli().filter((e) => e.event === "start").length === 2)
    const starts = cli().filter((e) => e.event === "start")
    // Named on every start: with no mode, each CLI would use the user's own default.
    const claude = starts.find((s) => s.argv[0] === "--permission-mode")!
    // O5: only C3Code's own command is allowed without asking.
    expect(claude.argv.slice(0, 6)).toEqual([
      "--permission-mode",
      "manual",
      "--allowedTools",
      "Bash(c3code)",
      "Bash(c3code *)",
      "--",
    ])
    const codex = starts.find((s) => s.argv[0] === "-c")!
    // O8: its shell snapshot would write the user's keys to files in ~/.codex.
    expect(codex.argv.slice(2, 4)).toEqual(["-c", "features.shell_snapshot=false"])
    expect(codex.argv.slice(4, 9)).toEqual(["--ask-for-approval", "on-request", "--sandbox", "workspace-write", "-c"])
    // The user answers what it asks, whatever the user's own settings say (O4). O5: it may
    // also write its launch's folder for the c3code command.
    expect(codex.argv.slice(9, 11)).toEqual(['approvals_reviewer="user"', "--add-dir"])
    expect(codex.argv[11]).toBe(realpathSync(codex.env.C3CODE_CALLS))
    expect(codex.argv[12]).toBe("--")
    for (const start of starts) {
      expect(start.argv).not.toContain("bypassPermissions")
      expect(start.argv).not.toContain("--dangerously-bypass-approvals-and-sandbox")
      expect(start.argv.at(-2)).toBe("--")
    }
  })

  it("a program that exits ends its launch; one that cannot start is reported, its task not sent", async () => {
    const { w, cli } = await setup({
      tasks: [terminalTask("api", "claude"), terminalTask("web", "codex")],
      claudeEnv: { FAKE_CLI_EXIT: "3" },
      codex: { command: join(tmpdir(), "no-such-program-o3"), args: [] },
    })
    await w.begin()
    const team = await w.untilTeam(
      "both workers to end",
      (t) => t.agents["w-api"]?.process === "interrupted" && t.agents["w-web"]?.process === "interrupted",
    )
    expect(team.agents["w-api"]).toMatchObject({ detail: PROCESS_DETAIL.noneFound, turn: null })
    expect(team.agents["w-web"]).toMatchObject({ detail: PROCESS_DETAIL.noTerminal, turn: null })
    // Started with its task, so it may have read it; the other never started, so it did not.
    expect(team.messages.find((m) => m.to === "w-api")?.delivery).toBe("delivered")
    expect(team.messages.find((m) => m.to === "w-web")?.delivery).toBe("unsent")
    expect(cli().filter((e) => e.event === "start")).toHaveLength(1)
  })

  it("a first turn too long for the command line is not started, and says why", async () => {
    const { w, cli } = await setup({ tasks: [terminalTask("api", "claude")], maxFirstTurn: 200 })
    await w.begin()
    const team = await w.untilTeam("the worker to end", (t) => t.agents["w-api"]?.process === "interrupted")
    expect(team.agents["w-api"]).toMatchObject({ detail: PROCESS_DETAIL.tooLong, turn: null, pid: null })
    expect(team.messages.find((m) => m.to === "w-api")?.delivery).toBe("unsent")
    expect(cli()).toEqual([])
  })

  it("stopping the team hangs up the terminal, and the program ends", async () => {
    const { w, cli } = await setup({ tasks: [terminalTask("api", "claude")] })
    await w.begin()
    const { agents } = await running(w, "w-api")
    await w.until("the program to start", () => cli().some((e) => e.event === "start"))
    expect((await w.user({ _tag: "StopTeam" })).status).toBe(200)
    const team = await w.untilTeam("the team to stop", (t) => t.status === "stopped")
    expect(team.agents["w-api"]?.process).toBe("stopped")
    expect(cli().some((e) => e.event === "hup")).toBe(true)
    expect(await isAlive(agents["w-api"]!.pid!)).toBe(false)
  })

  it("after a server restart, a worker whose program still runs goes on, and its exit is still seen", async () => {
    const { w, cli, server } = await setup({ tasks: [terminalTask("api", "claude")] })
    await w.begin()
    const before = (await running(w, "w-api")).agents["w-api"]!
    await w.until("the program to start", () => cli().some((e) => e.event === "start"))
    await w.killServer()
    await w.start(server)
    const after = await w.untilTeam("the restart to be sorted out", (t) => t.agents.lead?.process !== "running")
    // The same launch and process, still running, with its turn open.
    expect(after.agents["w-api"]).toMatchObject({
      process: "running",
      launchId: before.launchId,
      pid: before.pid,
      runtime: "terminal",
    })
    expect(after.agents["w-api"]!.turn?.phase).toBe("active")
    expect(await isAlive(before.pid!)).toBe(true)
    // The chat lead ended with the server, so the team waits for the user.
    expect(after.status).toBe("interrupted")
    // The server watches it again: its exit is recorded.
    const ptyd = (await findPtyd(ptydSocket(w)))!
    await ptyd.write(before.launchId!, "EXIT")
    ptyd.close()
    const ended = await w.untilTeam("the worker to end", (t) => t.agents["w-api"]?.process === "interrupted")
    expect(ended.agents["w-api"]?.detail).toBe(PROCESS_DETAIL.noneFound)
    expect(cli().filter((e) => e.event === "start")).toHaveLength(1)
  })

  it("a crash after the first turn was begun, before the program started: may have been sent, never sent again", async () => {
    const { w, cli, server } = await setup({ tasks: [terminalTask("api", "claude")], crashAt: "before-spawn:worker" })
    await w.user({ _tag: "CreateTeam", goal: "build the thing", lead: "sim-a" })
    const { pending } = await w.untilTeam("the plan", (t) => t.pending !== null)
    await w.user({
      _tag: "DecidePlan",
      version: pending!.version,
      approve: true,
      note: null,
      inTerminal: { tasks: ["api"], reviewer: false },
    })
    expect(await w.serverExit()).toBe("SIGKILL")
    const { crashAt: _, ...again } = server
    await w.start(again)
    const team = await w.untilTeam("the restart to be sorted out", (t) => t.status === "interrupted")
    expect(team.agents["w-api"]?.process).toBe("unknown")
    expect(team.messages.find((m) => m.to === "w-api")?.delivery).toBe("unknown")
    // Nothing was started, and nothing is started by itself after the restart.
    await new Promise((done) => setTimeout(done, 1000))
    expect(cli().filter((e) => e.event === "start")).toHaveLength(0)
  })

  it("when ptyd goes away its programs end, the launches end, and nothing starts again", async () => {
    const { w, cli } = await setup({ tasks: [terminalTask("api", "claude")] })
    await w.begin()
    await running(w, "w-api")
    await w.until("the program to start", () => cli().some((e) => e.event === "start"))
    await stopWorldPtyd(w)
    const team = await w.untilTeam("the worker to end", (t) => t.agents["w-api"]?.process === "interrupted")
    expect(team.agents["w-api"]?.detail).toBe(PROCESS_DETAIL.noneFound)
    await new Promise((done) => setTimeout(done, 1000))
    expect(cli().filter((e) => e.event === "start")).toHaveLength(1)
  })

  it("a page that opens the terminal while it is still starting gets it once it opens", async () => {
    // A `git` that takes its time making the worktree, so the launch is saved well before
    // its terminal opens.
    const repo = makeRepo()
    const bin = mkdtempSync(join(tmpdir(), "o3-bin-"))
    folders.push(bin)
    const git = execFileSync("/usr/bin/which", ["git"]).toString().trim()
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncase " $* " in *" worktree add "*) sleep 2;; esac\nexec ${JSON.stringify(git)} "$@"\n`,
    )
    chmodSync(join(bin, "git"), 0o755)
    const { w } = await setup({
      repo,
      tasks: [terminalTask("api", "claude")],
      env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
    })
    await w.begin()
    await w.untilTeam("the launch to be saved", (t) => t.agents["w-api"]?.launchId != null)
    expect((await w.team()).agents["w-api"]?.process).toBe("starting")
    const frames: Array<TerminalFrame> = []
    const fiber = Effect.runFork(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* rpcClient(w.port, w.userToken)
          yield* client
            .WatchTerminal({ teamId: "team", agentId: "w-api", from: null })
            .pipe(Stream.runForEach((f) => Effect.sync(() => frames.push(f))))
        }),
      ),
    )
    await w.until("the terminal", () => frames.some((f) => f._tag === "Opened"))
    expect(frames.filter((f) => f._tag === "Absent")).toEqual([])
    await w.until("its output", () =>
      frames.some((f) => (f._tag === "Opened" || f._tag === "Output") && f.data.includes("thinking")),
    )
    await Effect.runPromise(Fiber.interrupt(fiber))
  })
})
