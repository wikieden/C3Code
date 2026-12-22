/** Starts real servers and simulated agents, and stops only the processes it can identify. */
import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { Capabilities, Event, Plan, Provider, TerminalAccess, UserCommand } from "@c3code/contracts"
import type { Team } from "@c3code/core"
import { listProcesses } from "../src/infra/processes.ts"
import { makeMcpClient } from "../sim/mcp.ts"
import type { LogEntry, Script } from "../sim/script.ts"

const root = resolve(import.meta.dirname, "..")

export const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

export const task = (taskId: string, provider: "sim-a" | "sim-b" = "sim-b") => ({
  taskId,
  goal: `goal of ${taskId}`,
  scope: [`src/${taskId}`],
  doneWhen: `${taskId} works`,
  provider,
})

export const isAlive = async (pid: number) => {
  const list = await listProcesses()
  if (list === null) throw new Error("cannot list processes")
  return list.some((p) => p.pid === pid)
}

const freePort = () =>
  new Promise<number>((done, fail) => {
    const probe = createServer()
    probe.once("error", fail)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      probe.close(() =>
        typeof address === "object" && address !== null ? done(address.port) : fail(new Error("no port")),
      )
    })
  })

export interface ServerOptions {
  readonly crashAt?: string
  /** R2: make the first n attempts of a step fail (`intent:<step>:<n>`), and the first retry pause. */
  readonly failAt?: string
  readonly retryDelayMs?: number
  /** Checkpoint budget: lower it to make a fixture take longer than its budget. */
  readonly checkpointBudgetMs?: number
  readonly gitTimeoutMs?: number
  /** How long an agent may work without a break, instead of 30 minutes. */
  readonly workLimitMs?: number
  /** The same as the user sets it. */
  readonly workLimitMinutes?: number
  readonly env?: Readonly<Record<string, string>>
  readonly readyTimeoutMs?: number
  /** Start agents through a separate launcher program. */
  readonly launcher?: boolean
  /** M3: worker tools, a repository for worktrees, and per-provider environment changes. */
  readonly access?: "none" | "worker-tools"
  readonly repo?: string
  /** M6: the HOME C3Code's git sees, and a log of its git calls. */
  readonly gitHome?: string
  readonly gitLog?: string
  readonly providerEnv?: Readonly<Record<string, Readonly<Record<string, string | null>>>>
  /** M4: more providers, such as an ACP bridge with a fake agent. */
  readonly extraProviders?: Readonly<Record<string, { readonly command: string; readonly args: ReadonlyArray<string> }>>
  /** M5: declare other capabilities for a provider. */
  readonly capabilityOverrides?: Readonly<Partial<Record<Provider, Capabilities>>>
  readonly launchCredentialTtlMs?: number
  /** False to leave the launch credential unused. */
  readonly exchange?: boolean
  /** M7: the built interface to serve at /. */
  readonly webDir?: string
  /**
   * O3: these providers' CLIs can run in a terminal. O5-3: `begin` chooses a terminal for the
   * workers of the providers named in `workers` (the config's name before O5-3), as a user
   * would when approving; `programs` (the name since) leaves every choice to the test.
   */
  readonly terminal?: {
    readonly workers?: Readonly<Record<string, { readonly command: string; readonly args?: ReadonlyArray<string> }>>
    readonly programs?: Readonly<Record<string, { readonly command: string; readonly args?: ReadonlyArray<string> }>>
    readonly access?: TerminalAccess | undefined
    readonly maxFirstTurn?: number
    readonly guarded?: ReadonlyArray<string> | undefined
  }
  /** O4: the folder the hooks were installed from, when not this World's own. */
  readonly home?: string
  /**
   * Starts the server in a process group of its own, so Ctrl+C in a terminal stops only the
   * script that started it (real runs, which then still read what the server knows).
   */
  readonly ownGroup?: boolean
}

export class World {
  readonly dir = mkdtempSync(join(tmpdir(), "m1-"))
  readonly workRoot = join(this.dir, "agents")
  /** Outside `dir`, so a search of `dir` finds only leaked tokens. */
  readonly secretsDir = mkdtempSync(join(tmpdir(), "m1-secrets-"))
  readonly secretsPath = join(this.secretsDir, "tokens")
  readonly logPath = join(this.dir, "agents.jsonl")
  /** The server's data directory: the database and the launch credential. */
  readonly dataDir = join(this.dir, "data")
  readonly dbPath = join(this.dataDir, "c3code.db")
  readonly tokenPath = join(this.dataDir, "launch-credential")
  port = 0
  /** The launch credential the server wrote, used up by `start`. */
  launchCredential = ""
  /** The user's session, from exchanging the launch credential. Kept only in memory. */
  userToken = ""
  server: ChildProcess | null = null
  output = ""
  #requests = 0

  constructor(script: Omit<Script, "log" | "secrets">) {
    this.writeScript(script)
  }

  writeScript(script: Omit<Script, "log" | "secrets">) {
    writeFileSync(
      join(this.dir, "script.json"),
      JSON.stringify({ ...script, log: this.logPath, secrets: this.secretsPath }),
    )
  }

  /** Reuses the port after a restart, so old agents can still reach the new server. */
  /** O5-3: providers whose workers `begin` puts in a terminal. */
  terminalWorkers: ReadonlyArray<string> = []

  async start(options: ServerOptions = {}) {
    if (this.port === 0) this.port = await freePort()
    this.terminalWorkers = Object.keys(options.terminal?.workers ?? {})
    const agent = (format: string) => ({
      command: process.execPath,
      args: [
        join(root, options.launcher === true ? "sim/launcher.ts" : "sim/agent.ts"),
        join(this.dir, "script.json"),
        format,
      ],
    })
    const config = {
      port: this.port,
      dataDir: this.dataDir,
      providers: { "sim-a": agent("sim-a"), "sim-b": agent("sim-b"), ...options.extraProviders },
      crashAt: options.crashAt,
      failAt: options.failAt,
      retryDelayMs: options.retryDelayMs,
      checkpointBudgetMs: options.checkpointBudgetMs,
      gitTimeoutMs: options.gitTimeoutMs,
      workLimitMs: options.workLimitMs,
      workLimitMinutes: options.workLimitMinutes,
      workRoot: this.workRoot,
      readyTimeoutMs: options.readyTimeoutMs,
      access: options.access,
      repo: options.repo,
      gitHome: options.gitHome,
      gitLog: options.gitLog,
      providerEnv: options.providerEnv,
      capabilityOverrides: options.capabilityOverrides,
      launchCredentialTtlMs: options.launchCredentialTtlMs,
      webDir: options.webDir,
      terminal: options.terminal,
      home: options.home ?? join(this.dir, "c3code"),
    }
    writeFileSync(join(this.dir, "config.json"), JSON.stringify(config))
    rmSync(this.tokenPath, { force: true })
    this.output = ""
    const child = spawn(process.execPath, [join(root, "src/main.ts"), join(this.dir, "config.json")], {
      env: {
        PATH: process.env.PATH ?? "",
        // O7: the interface can change the CLIs' settings, so a test never points at the user's own.
        CLAUDE_CONFIG_DIR: join(this.dir, "claude-config"),
        CODEX_HOME: join(this.dir, "codex-home"),
        ...options.env,
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: options.ownGroup === true,
    })
    this.server = child
    child.stdout.on("data", (chunk: Buffer) => (this.output += chunk.toString()))
    child.stderr.on("data", (chunk: Buffer) => (this.output += chunk.toString()))
    await this.until("the server to listen", () => {
      if (child.exitCode !== null) throw new Error(`the server exited:\n${this.output}`)
      return this.output.includes("Listening on")
    })
    this.launchCredential = readFileSync(this.tokenPath, "utf8")
    if (options.exchange !== false) this.userToken = await this.exchange(this.launchCredential)
    return this
  }

  /** Trades a launch credential for a session token, as a client without a browser does. */
  async exchange(credential: string) {
    const response = await fetch(this.url("/auth/session"), {
      method: "POST",
      headers: { authorization: `Bearer ${credential}` },
    })
    if (response.status !== 200) throw new Error(`exchanging the launch credential returned ${response.status}`)
    return ((await response.json()) as { token: string }).token
  }

  async serverExit() {
    const child = this.server
    if (child !== null && child.exitCode === null && child.signalCode === null) {
      await new Promise((done) => child.once("exit", done))
    }
    const signal = child?.signalCode ?? null
    this.server = null
    return signal
  }

  async killServer() {
    this.server?.kill("SIGKILL")
    return this.serverExit()
  }

  async until<A>(what: string, check: () => A | Promise<A>, timeoutMs = 12_000): Promise<NonNullable<A>> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const value = await check()
      if (value !== undefined && value !== null && value !== false) return value as NonNullable<A>
      if (Date.now() > deadline) {
        const team = await this.team().catch(() => null)
        throw new Error(
          `timed out waiting for ${what}\n${JSON.stringify({ team, log: this.log().slice(-12) }, null, 1)}\n${this.output}`,
        )
      }
      await pause(25)
    }
  }

  url(path: string) {
    return `http://127.0.0.1:${this.port}${path}`
  }

  async user(
    command: UserCommand | { readonly _tag: "RecheckAgent"; readonly agentId: string },
    options: { readonly requestId?: string; readonly teamId?: string } = {},
  ) {
    const response = await fetch(this.url("/user/command"), {
      method: "POST",
      headers: { authorization: `Bearer ${this.userToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        teamId: options.teamId ?? "team",
        requestId: options.requestId ?? `user-${process.pid}-${Date.now()}-${++this.#requests}`,
        command,
      }),
    })
    const text = await response.text()
    return { status: response.status, body: text === "" ? null : (JSON.parse(text) as any) }
  }

  async read(teamId = "team") {
    const response = await fetch(this.url(`/user/teams/${teamId}`), {
      headers: { authorization: `Bearer ${this.userToken}` },
    })
    if (response.status !== 200) throw new Error(`reading the team returned ${response.status}`)
    const body = (await response.json()) as {
      team: Team
      events: ReadonlyArray<{ readonly seq: number; readonly event: Event }>
    }
    return { team: body.team, events: body.events.map((e) => e.event) }
  }

  async team() {
    return (await this.read()).team
  }

  /** Waits until the saved team matches. */
  untilTeam(what: string, check: (team: Team) => boolean, timeoutMs?: number) {
    return this.until(
      what,
      async () => {
        const team = await this.team()
        return check(team) ? team : null
      },
      timeoutMs,
    )
  }

  log(): ReadonlyArray<LogEntry> {
    if (!existsSync(this.logPath)) return []
    return readFileSync(this.logPath, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as LogEntry)
  }

  calls(name?: string) {
    return this.log().filter((e) => e.event === "call" && (name === undefined || e.data.name === name))
  }

  /** Creates the team and approves its first plan. */
  async begin(
    lead: "sim-a" | "sim-b" | "claude" | "codex" = "sim-a",
    choose: { readonly lead?: boolean; readonly tasks?: ReadonlyArray<string>; readonly reviewer?: boolean } = {},
  ) {
    await this.user({
      _tag: "CreateTeam",
      goal: "build the thing",
      lead,
      ...(choose.lead === true ? { leadRuntime: "terminal" } : {}),
    })
    // M6: with a repository, C3Code checks it for this plan first; the user acknowledges every warning.
    const { pending, git } = await this.untilTeam(
      "the plan",
      (t) => t.pending !== null && (t.git === null || t.git.inspection?.version === t.pending.version),
    )
    const acknowledged = [...new Set((git?.inspection?.warnings ?? []).map((w) => w.kind))]
    // O5-3: the agents the user runs in a terminal, chosen when approving.
    const tasks =
      choose.tasks ?? pending!.plan.tasks.filter((t) => this.terminalWorkers.includes(t.provider)).map((t) => t.taskId)
    const reviewer = choose.reviewer === true
    return this.user({
      _tag: "DecidePlan",
      version: pending!.version,
      approve: true,
      note: null,
      ...(acknowledged.length > 0 ? { acknowledged } : {}),
      ...(tasks.length > 0 || reviewer ? { inTerminal: { tasks, reviewer } } : {}),
    })
  }

  /** Every agent token used in this test. */
  tokens(): ReadonlyArray<string> {
    return existsSync(this.secretsPath) ? readFileSync(this.secretsPath, "utf8").split("\n").filter(Boolean) : []
  }

  tokenFileMode() {
    return statSync(this.tokenPath).mode & 0o777
  }

  /**
   * Stops only processes started by this test. Agents need this test's launch marker.
   * Unmarked children need the PID and start time from this test's log.
   */
  async cleanup() {
    const started = this.log()
    await this.killServer()
    const launches = new Set(started.map((e) => e.launchId))
    const children = new Map(started.flatMap((e) => (e.event === "child" ? [[e.data.pid as number, e.at]] : [])))
    for (const p of (await listProcesses()) ?? []) {
      const marked = p.marker !== null && launches.has(p.marker)
      const loggedAt = children.get(p.pid)
      const child = loggedAt !== undefined && Math.abs(Date.parse(`${p.start} UTC`) - loggedAt) < 3_000
      if (!marked && !child) continue
      try {
        process.kill(p.pid, "SIGKILL")
      } catch {
        // Already gone.
      }
    }
    rmSync(this.dir, { recursive: true, force: true })
    rmSync(this.secretsDir, { recursive: true, force: true })
  }
}

export const mcpClient = (
  url: string,
  token: string | null,
  options: { readonly session?: string; readonly version?: string; readonly negotiate?: boolean } = {},
) => makeMcpClient({ url, token, ...options, version: options.version ?? "2025-06-18" })

export const plan = (tasks: Plan["tasks"], reviewer: Plan["reviewer"] = null): Plan => ({ tasks, reviewer })

/** Reads a dotted path from parsed JSON (from the prototype's r0/shared.ts). */
export const get = (value: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (at, key) =>
        typeof at === "object" && at !== null && !Array.isArray(at) ? (at as Record<string, unknown>)[key] : undefined,
      value,
    )
