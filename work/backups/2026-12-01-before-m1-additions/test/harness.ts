/** Starts real servers and simulated agents, and stops only the processes it can identify. */
import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { Event, Plan, UserCommand } from "../src/contracts.ts"
import type { Team } from "../src/domain.ts"
import { listProcesses } from "../src/processes.ts"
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
  readonly env?: Readonly<Record<string, string>>
}

export class World {
  readonly dir = mkdtempSync(join(tmpdir(), "m1-"))
  readonly logPath = join(this.dir, "agents.jsonl")
  readonly dbPath = join(this.dir, "m1.db")
  readonly tokenPath = join(this.dir, "user-token")
  port = 0
  userToken = ""
  server: ChildProcess | null = null
  output = ""
  #requests = 0

  constructor(script: Omit<Script, "log">) {
    this.writeScript(script)
  }

  writeScript(script: Omit<Script, "log">) {
    writeFileSync(join(this.dir, "script.json"), JSON.stringify({ ...script, log: this.logPath }))
  }

  /** Reuses the port after a restart, so old agents can still reach the new server. */
  async start(options: ServerOptions = {}) {
    if (this.port === 0) this.port = await freePort()
    const agent = (format: string) => ({
      command: process.execPath,
      args: [join(root, "sim/agent.ts"), join(this.dir, "script.json"), format],
    })
    const config = {
      port: this.port,
      dbPath: this.dbPath,
      userTokenPath: this.tokenPath,
      providers: { "sim-a": agent("sim-a"), "sim-b": agent("sim-b") },
      crashAt: options.crashAt,
    }
    writeFileSync(join(this.dir, "config.json"), JSON.stringify(config))
    rmSync(this.tokenPath, { force: true })
    this.output = ""
    const child = spawn(process.execPath, [join(root, "src/main.ts"), join(this.dir, "config.json")], {
      env: { PATH: process.env.PATH ?? "", ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
    })
    this.server = child
    child.stdout.on("data", (chunk: Buffer) => (this.output += chunk.toString()))
    child.stderr.on("data", (chunk: Buffer) => (this.output += chunk.toString()))
    await this.until("the server to listen", () => {
      if (child.exitCode !== null) throw new Error(`the server exited:\n${this.output}`)
      return this.output.includes("Listening on")
    })
    this.userToken = readFileSync(this.tokenPath, "utf8")
    return this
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
    return (await response.json()) as { team: Team; events: ReadonlyArray<Event> }
  }

  async team() {
    return (await this.read()).team
  }

  /** Waits until the saved team matches. */
  untilTeam(what: string, check: (team: Team) => boolean) {
    return this.until(what, async () => {
      const team = await this.team()
      return check(team) ? team : null
    })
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
  async begin(lead: "sim-a" | "sim-b" = "sim-a") {
    await this.user({ _tag: "CreateTeam", goal: "build the thing", lead })
    const { pending } = await this.untilTeam("the plan", (t) => t.pending !== null)
    return this.user({ _tag: "DecidePlan", version: pending!.version, approve: true, note: null })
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
  }
}

/** A small MCP client for calls that a normal agent would not make. */
export const mcpClient = (url: string, token: string | null, options: { readonly session?: string } = {}) => {
  let session = options.session ?? null
  let id = 0
  const post = async (method: string, params?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(session === null ? {} : { "mcp-session-id": session }),
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        ...(method.startsWith("notifications/") ? {} : { id: ++id }),
        method,
        params,
      }),
    })
    session ??= response.headers.get("mcp-session-id")
    const text = await response.text()
    return { status: response.status, body: text === "" ? null : (JSON.parse(text) as any) }
  }
  return {
    post,
    session: () => session,
    connect: async () => {
      const clientInfo = { name: "test", version: "0" }
      const first = await post("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo })
      if (first.status === 200) await post("notifications/initialized")
      return first
    },
    tools: async () =>
      ((await post("tools/list")).body.result.tools as ReadonlyArray<{ name: string }>).map((t) => t.name).toSorted(),
    call: async (name: string, args: unknown) => {
      const { status, body } = await post("tools/call", { name, arguments: args })
      const result = body?.result
      if (status === 200 && result !== undefined && result.isError !== true) {
        return { status, ok: result.structuredContent as any, error: null }
      }
      return { status, ok: null, error: String(body?.error?.message ?? result?.content?.[0]?.text ?? status) }
    },
  }
}

export const plan = (tasks: Plan["tasks"], reviewer: Plan["reviewer"] = null): Plan => ({ tasks, reviewer })
