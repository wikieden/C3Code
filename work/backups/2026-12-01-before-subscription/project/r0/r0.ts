/**
 * R0: start one real CLI through C3Code, check its connection, identity, tools,
 * processes and credentials, then stop it. It never sends a prompt, so it should
 * not use the model, but the CLI may still go online.
 *
 * C3Code's server runs inside this process, so the API key stays in this process's
 * memory until it goes on stdin to the bridge. Every temporary file is under
 * `workDir`, which is searched for secrets and then deleted.
 */
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { createServer as createNetServer } from "node:net"
import { join, resolve } from "node:path"
import type { Event } from "../src/contracts.ts"
import { type Agent, type Team, toolsForRole } from "../src/domain.ts"
import { McpConnections, routes } from "../src/http.ts"
import { checkLaunch, findSurvivors, type Launch, listProcesses, MARKER, stopLaunch } from "../src/processes.ts"
import * as Supervisor from "../src/Supervisor.ts"
import * as TeamStore from "../src/TeamStore.ts"
import { type ProcessFinding, scanFiles, scanProcess, type Secret } from "./scan.ts"

export type RealProvider = "claude" | "codex"

export interface R0Options {
  readonly provider: RealProvider
  /** Full path to the CLI program. */
  readonly cli: string
  readonly model: string
  readonly apiKey: string
  /** A new, empty folder for every temporary file. It is deleted at the end. */
  readonly workDir: string
  /** Test only: extra bridge arguments, such as a test double for the SDK. */
  readonly bridgeArgs?: ReadonlyArray<string>
  /** Test only: the program allowed to hold the API key. Defaults to the CLI's real path. */
  readonly keyHolder?: string
  readonly readyLimitMs?: number
}

export interface CheckResult {
  readonly id: string
  readonly ok: boolean
  readonly detail: string
}

const projectRoot = resolve(import.meta.dirname, "..")
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const TEAM = "r0"

const freePort = () =>
  new Promise<number>((done, fail) => {
    const probe = createNetServer()
    probe.once("error", fail)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      probe.close(() =>
        typeof address === "object" && address !== null ? done(address.port) : fail(new Error("no port")),
      )
    })
  })

type Json = Readonly<Record<string, unknown>>
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value)
const get = (value: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), value)

/** Everything R0 saw. Secrets are never stored here, only where they were found. */
export interface Observed {
  readonly provider: RealProvider
  readonly cliProgram: string
  readonly lead: Agent | null
  readonly events: ReadonlyArray<Event>
  readonly bridge: Json | null
  readonly processes: ReadonlyArray<ProcessFinding>
  readonly files: ReturnType<typeof scanFiles>
  readonly finalCheck: string
}

const check = (id: string, ok: boolean, detail: string): CheckResult => ({ id, ok, detail })

/** Pure: decides each R0 check from what was observed. */
export const evaluate = (seen: Observed): ReadonlyArray<CheckResult> => {
  const { bridge, lead, provider } = seen
  const tags = seen.events.map((e) => e._tag)
  const faults = seen.events.flatMap((e) => (e._tag === "TeamFaulted" ? [e.reason] : []))
  const messages = isObject(bridge?.messages) ? Object.keys(bridge.messages) : []
  const errors = Array.isArray(bridge?.errors) ? bridge.errors : []
  const results: Array<CheckResult> = []

  if (provider === "claude") {
    const account = get(bridge, "account")
    const source = get(account, "apiKeySource")
    const ok =
      typeof source === "string" &&
      source !== "none" &&
      get(account, "hasSubscription") === false &&
      get(account, "hasEmail") === false &&
      (get(account, "tokenSource") === null || get(account, "tokenSource") === "none")
    results.push(check("uses-api-key", ok, `account: ${JSON.stringify(account ?? null)}`))
  } else {
    const type = get(bridge, "account.type")
    const ok = (type === null || type === "apiKey") && get(bridge, "thread.modelProvider") === "c3code-openai"
    results.push(
      check(
        "uses-api-key",
        ok,
        `account type: ${String(type)}, provider: ${String(get(bridge, "thread.modelProvider"))}`,
      ),
    )
  }

  results.push(
    check(
      "ready",
      lead?.ready === true && lead.mcpVersion !== null && faults.length === 0,
      `ready: ${String(lead?.ready)}, MCP version seen by the server: ${String(lead?.mcpVersion)}, faults: ${faults.join(",") || "none"}`,
    ),
  )

  const servers = Array.isArray(get(bridge, "mcpServers")) ? (get(bridge, "mcpServers") as Array<Json>) : []
  const names = servers.map((s) => String(s.name))
  const tools = servers
    .filter((s) => s.name === "c3code")
    .flatMap((s) => (Array.isArray(s.tools) ? s.tools.map(String) : []))
    .map((t) => t.replace("mcp__c3code__", ""))
    .toSorted()
  const expected = toolsForRole("lead")
  results.push(
    check(
      "only-c3code-tools",
      names.length === 1 && names[0] === "c3code" && JSON.stringify(tools) === JSON.stringify(expected),
      `MCP servers: ${names.join(",") || "none"}; tools: ${tools.join(",") || "none"}`,
    ),
  )

  if (provider === "codex") {
    const warnings = Array.isArray(get(bridge, "configWarnings"))
      ? (get(bridge, "configWarnings") as Array<unknown>)
      : []
    const expectations: ReadonlyArray<readonly [string, unknown]> = [
      ["thread.approvalsReviewer", "user"],
      ["thread.sandbox.type", "readOnly"],
      ["config.features.shell_tool", false],
      ["config.features.multi_agent", false],
      ["config.agents.enabled", false],
      ["config.web_search", "disabled"],
      ["config.analytics.enabled", false],
      ["config.shell_environment_policy.inherit", "none"],
    ]
    // The bridge records settings under their dotted names, such as "features.shell_tool".
    const setting = (path: string) => {
      const config = get(bridge, "config")
      return path.startsWith("config.") ? (isObject(config) ? config[path.slice(7)] : undefined) : get(bridge, path)
    }
    const wrong = expectations.filter(([path, want]) => setting(path) !== want)
    const sources = get(bridge, "thread.instructionSources")
    const noInstructions = Array.isArray(sources) && sources.length === 0
    results.push(
      check(
        "settings-applied",
        wrong.length === 0 && noInstructions && warnings.length === 0,
        [
          wrong.length === 0
            ? "all expected settings"
            : `not as expected: ${wrong.map(([p]) => `${p}=${JSON.stringify(setting(p) ?? null)}`).join(", ")}`,
          `instruction files: ${JSON.stringify(sources ?? null)}`,
          `config warnings: ${warnings.length}`,
        ].join("; "),
      ),
    )
  } else {
    const spawnNames = get(bridge, "spawn.envNames")
    const ok = Array.isArray(spawnNames) && spawnNames.includes("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC")
    results.push(
      check(
        "settings-applied",
        ok && JSON.stringify(get(bridge, "settings.tools")) === "[]",
        `built-in tools option: ${JSON.stringify(get(bridge, "settings.tools") ?? null)}; environment names passed: ${JSON.stringify(spawnNames ?? null)}. The built-in tool list appears only in a turn, so R1 checks it.`,
      ),
    )
  }

  const turnMessages = messages.filter((m) =>
    /^sdk:(assistant|user|result|stream_event|system\/init)|^notification:(turn|item|hook)\//.test(m),
  )
  results.push(
    check(
      "no-turn",
      !tags.includes("TurnSending") && !tags.includes("TurnStarted") && turnMessages.length === 0,
      `turn events: ${tags.filter((t) => t.startsWith("Turn")).join(",") || "none"}; turn messages: ${turnMessages.join(",") || "none"}`,
    ),
  )

  const cliSeen = seen.processes.some((p) => p.program === seen.cliProgram)
  const leaks = seen.processes.flatMap((p) => {
    const keyAllowed = p.program === seen.cliProgram
    const bad = [
      ...p.inArgs.map((name) => `${name} in arguments`),
      ...p.inEnv.filter((name) => name !== "api-key" || !keyAllowed).map((name) => `${name} in environment`),
    ]
    return bad.length === 0 ? [] : [`pid ${p.pid} (${p.program ?? "unknown"}): ${bad.join(", ")}`]
  })
  const unreadable = seen.processes.filter((p) => !p.readable).length
  results.push(
    check(
      "no-secrets-in-processes",
      cliSeen && leaks.length === 0 && unreadable === 0 && seen.processes.length > 0,
      `processes checked: ${seen.processes.length}; CLI process found: ${cliSeen}; unreadable: ${unreadable}; problems: ${leaks.join("; ") || "none"}`,
    ),
  )

  results.push(
    check(
      "no-secrets-in-files",
      seen.files.found.length === 0 && seen.files.unreadable.length === 0,
      `files checked: ${seen.files.files}; found: ${seen.files.found.map((f) => `${f.path} (${f.secrets.join(",")})`).join("; ") || "none"}; unreadable: ${seen.files.unreadable.length}`,
    ),
  )

  results.push(
    check(
      "stopped",
      lead?.process === "stopped" && seen.finalCheck === "exited",
      `state: ${String(lead?.process)}; final check: ${seen.finalCheck}`,
    ),
  )

  results.push(
    check("bridge-no-errors", errors.length === 0, `errors: ${errors.length === 0 ? "none" : errors.join(" | ")}`),
  )
  return results
}

export const runR0 = async (options: R0Options) => {
  const { provider, workDir } = options
  mkdirSync(join(workDir, "homes"), { recursive: true, mode: 0o700 })
  mkdirSync(join(workDir, "agents"), { recursive: true, mode: 0o700 })
  const bridgeReport = join(workDir, "bridge-report.json")
  const userToken = randomBytes(32).toString("base64url")
  const tokens = new Map<string, string>()
  const port = await freePort()
  const cliProgram = options.keyHolder ?? realpathSync(options.cli)

  const bridge = {
    command: process.execPath,
    args: [
      join(projectRoot, "agents", `${provider}-bridge.ts`),
      "--cli",
      options.cli,
      "--model",
      options.model,
      "--home-root",
      join(workDir, "homes"),
      "--report",
      bridgeReport,
      ...(options.bridgeArgs ?? []),
    ],
  }
  const supervisor = Supervisor.layer({
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    providers: { [provider]: bridge },
    secrets: { [provider]: options.apiKey },
    holdTurns: true,
    onLaunch: (launch) => tokens.set(launch.launchId, launch.token),
    workRoot: join(workDir, "agents"),
    readyTimeoutMs: options.readyLimitMs ?? 60_000,
  })
  const server = HttpRouter.serve(routes({ port, userToken }), { disableLogger: true }).pipe(
    Layer.provide(supervisor),
    Layer.provide(McpConnections.layer),
    Layer.provide(TeamStore.layerSqlite(join(workDir, "m1.db"))),
    Layer.provide(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port })),
  )
  const fiber = Effect.runFork(Layer.launch(server))

  const api = async (path: string, body?: unknown): Promise<Json> => {
    // A new server answers 503 until its routes are ready (M1 report 8.2).
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: { authorization: `Bearer ${userToken}`, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        if (response.status === 503 && attempt < 50) {
          await pause(100)
          continue
        }
        if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`)
        return (await response.json()) as Json
      } catch (error) {
        if (attempt >= 50) throw error
        await pause(100)
      }
    }
  }
  const command = (requestId: string, body: Json) => api("/user/command", { teamId: TEAM, requestId, command: body })
  const read = async () => {
    const out = await api(`/user/teams/${TEAM}`)
    const team = out.team as Team
    const lead = Object.values(team.agents).find((a) => a.role === "lead") ?? null
    return { team, lead, events: out.events as ReadonlyArray<Event> }
  }

  let processes: ReadonlyArray<ProcessFinding> = []
  let finalCheck = "not run"
  let state: Awaited<ReturnType<typeof read>> | null = null
  let launch: Launch | null = null
  try {
    await command("create", { _tag: "CreateTeam", goal: "R0 connection check. No work is sent.", lead: provider })
    const deadline = Date.now() + (options.readyLimitMs ?? 60_000) + 15_000
    for (;;) {
      state = await read()
      const lead = state.lead
      const done = lead?.ready === true || state.team.status !== "active" || lead?.process === "stopped"
      if (done || lead?.process === "interrupted" || Date.now() > deadline) break
      await pause(250)
    }

    const lead = state.lead
    const token = lead?.launchId == null ? undefined : tokens.get(lead.launchId)
    const secrets: Array<Secret> = [
      { name: "api-key", value: options.apiKey },
      { name: "user-token", value: userToken },
      ...(token === undefined ? [] : [{ name: "c3-token", value: token }]),
    ]
    launch = lead?.launchId == null ? null : { launchId: lead.launchId, pid: lead.pid, startTime: lead.startTime }
    if (launch !== null) {
      const list = await listProcesses()
      const own = list === null ? [] : findSurvivors(list, launch, new Set()).own
      processes = await Promise.all(own.map((p) => scanProcess(p.pid, secrets)))
    }

    if (state.team.status === "active") await command("stop", { _tag: "StopTeam" })
    const stopBy = Date.now() + 20_000
    for (;;) {
      state = await read()
      if (state.team.status === "stopped" || state.team.status === "interrupted" || Date.now() > stopBy) break
      await pause(250)
    }
    finalCheck = launch === null ? "no launch" : await checkLaunch(launch)
  } finally {
    // If anything went wrong, still stop every process this launch started.
    if (launch !== null && finalCheck !== "exited") finalCheck = `after cleanup: ${await stopLaunch(launch)}`
    await Effect.runPromise(Fiber.interrupt(fiber))
  }

  const lead = state?.lead ?? null
  const token = lead?.launchId == null ? undefined : tokens.get(lead.launchId)
  const secrets: Array<Secret> = [
    { name: "api-key", value: options.apiKey },
    { name: "user-token", value: userToken },
    ...(token === undefined ? [] : [{ name: "c3-token", value: token }]),
  ]
  const files = scanFiles(workDir, secrets)
  const bridgeData = existsSync(bridgeReport) ? (JSON.parse(readFileSync(bridgeReport, "utf8")) as Json) : null
  const seen: Observed = {
    provider,
    cliProgram,
    lead,
    events: state?.events ?? [],
    bridge: bridgeData,
    processes,
    files,
    finalCheck,
  }
  const checks = evaluate(seen)
  const report = {
    provider,
    model: options.model,
    node: process.version,
    passed: checks.every((c) => c.ok),
    checks,
    events: seen.events.map((e) => e._tag),
    processes,
    bridge: bridgeData,
    marker: MARKER,
  }
  const text = JSON.stringify(report, null, 2)
  // The report goes outside workDir, so check it as well.
  const leaked = secrets.filter((s) => text.includes(s.value)).map((s) => s.name)
  if (leaked.length > 0) throw new Error(`the report would contain: ${leaked.join(", ")}`)
  rmSync(workDir, { recursive: true, force: true })
  return { passed: report.passed, checks, text }
}
