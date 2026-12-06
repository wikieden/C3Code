/**
 * M4 R0 for an ACP agent (M4-TEST-PLAN.md section 4): start dsh or Antigravity through
 * C3Code and agents/acp-bridge.ts, let it answer `initialize` and open a session with
 * C3Code's MCP server, then stop the team. No prompt is sent, so the model is not used;
 * dsh gets no key (the user's decision 3).
 *
 * It checks: the agent's name and version; that the session opened with C3Code's MCP
 * server and the lead's tools; that nothing the agent listed is a subagent, swarm,
 * schedule, web or similar feature; that no turn ran; that the session was closed and no
 * process is left; that no C3Code credential is in a process or file; and that the user's
 * own agent folders (~/.dsh, ~/.gemini) and the shared temporary folders did not change,
 * apart from the agent's own logs and sessions, which are listed.
 *
 * C3Code's server runs inside this process. Every temporary file is under `workDir`, which
 * is searched for secrets and then deleted. The user's folders are compared only by name,
 * size and time: no file in them is opened.
 */
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { basename, join, relative, resolve } from "node:path"
import { promisify } from "node:util"
import type { Event, Role } from "../src/contracts.ts"
import { type Agent, type Team, toolsForRole } from "../src/domain.ts"
import { McpConnections, routes } from "../src/http.ts"
import { compareOutside, type FolderSnapshot, snapshotFolder } from "../src/outsideCheck.ts"
import { checkLaunch, findSurvivors, type Launch, listProcesses, MARKER, stopLaunch } from "../src/processes.ts"
import * as Supervisor from "../src/Supervisor.ts"
import { agentBaseEnv, type EnvSource } from "../src/shellEnv.ts"
import * as TeamStore from "../src/TeamStore.ts"
import type { CheckResult } from "./r0.ts"
import { type ProcessFinding, scanFiles, scanProcess, type Secret } from "./scan.ts"
import { freePort, get, isObject, type Json, pause, READY_LIMIT_MS } from "./shared.ts"

export type AcpProvider = "dsh" | "agy"

export interface AcpR0Options {
  readonly provider: AcpProvider
  /** The agent's command, program first, with absolute paths. `{launch}` becomes the launch id. */
  readonly agent: ReadonlyArray<string>
  /** Variables naming the launch's own folders, which the bridge creates. */
  readonly makeDirs?: ReadonlyArray<string>
  /** Real paths of the programs that may run in the launch's process group, besides the bridge's Node. */
  readonly agentPrograms: ReadonlyArray<string>
  /** Programs in the agent's own package that it may start, without its key (dsh's ripgrep). */
  readonly helperPrograms?: ReadonlyArray<string>
  /** What `initialize` must report. */
  readonly agentInfo: { readonly name: string; readonly version: string }
  /** A new, empty folder for every temporary file. It is deleted at the end. */
  readonly workDir: string
  /** Variables set (a string) or removed (null) for the bridge and the agent. Only names are reported. */
  readonly providerEnv?: Readonly<Record<string, string | null>>
  /** The user's own folders that must not change, compared by name, size and time. */
  readonly userFolders: ReadonlyArray<string>
  /**
   * Places in those folders where the agent keeps its own logs and sessions, relative to the
   * folder. Changes there are listed and are not a failure (M4-TEST-PLAN 4.1).
   */
  readonly agentOwn?: ReadonlyArray<string>
  /**
   * Login files in the user's folders, relative to each folder. They are never opened. Every
   * other file the run added or changed there is searched for C3Code's credentials.
   */
  readonly neverOpen?: ReadonlyArray<string>
  /** Shared temporary folders compared before and after (/tmp, $TMPDIR). */
  readonly sharedFolders: ReadonlyArray<string>
  /** Paths left out of the shared-folder comparison, such as another program's known file. */
  readonly ignore?: ReadonlyArray<string>
  readonly readyLimitMs?: number
  readonly shellEnv?: { readonly source: EnvSource; readonly env: Readonly<Record<string, string>> }
}

const projectRoot = resolve(import.meta.dirname, "..")
const TEAM = "r0"
const FORWARDER = join(projectRoot, "agents", "mcp-stdio-forward.ts")
const execFileP = promisify(execFile)
/** The bridge's 5 s for `session/close`, its 3 s before forcing the agent, and a margin. */
export const ACP_CLOSE_GRACE_MS = 10_000

/** Words that mark a feature C3Code must keep off: delegation, subagents, swarms, schedules, the web. */
export const FORBIDDEN_FEATURE =
  /sub-?agent|swarm|schedul|delegat|agent[-_ ]?team|workflow|web[-_ ]?(search|fetch)|browser|background[-_ ]?job/i
/** File names that may hold a login: never opened, wherever they are. */
export const LOGIN_NAME = /oauth|credential|token|secret|auth|account|cookie|keychain/i
/** Session updates that may come with no prompt in flight (the bridge's IDLE_UPDATES). */
const IDLE = new Set([
  "available_commands_update",
  "config_option_update",
  "session_info_update",
  "usage_update",
  "current_mode_update",
])

export interface FolderChanges {
  readonly root: string
  readonly agentOwn: ReadonlyArray<string>
  readonly other: ReadonlyArray<string>
  readonly incomplete: boolean
}

export interface ObservedAcp {
  readonly provider: AcpProvider
  readonly agentInfo: AcpR0Options["agentInfo"]
  /** The agent checked: the lead in R0, the worker in R1. */
  readonly lead: Agent | null
  /** R1: the role whose tools it must see (default lead), and that it had turns. */
  readonly role?: Role
  readonly turn?: boolean
  /** R1: folders whose programs an approved command may start. */
  readonly allowedProgramDirs?: ReadonlyArray<string>
  readonly events: ReadonlyArray<Event>
  readonly bridge: Json | null
  readonly processes: ReadonlyArray<ProcessFinding & { readonly forwarder: boolean }>
  readonly allowedPrograms: ReadonlyArray<string>
  readonly agentPrograms: ReadonlyArray<string>
  readonly files: ReturnType<typeof scanFiles>
  readonly userFolders: ReadonlyArray<FolderChanges>
  readonly sharedFolders: ReadonlyArray<FolderChanges>
  readonly finalCheck: string
}

const check = (id: string, ok: boolean, detail: string): CheckResult => ({ id, ok, detail })
const list = (value: unknown) => (Array.isArray(value) ? value : [])
const sample = (items: ReadonlyArray<string>, n = 15) =>
  items.length === 0 ? "none" : `${items.slice(0, n).join(", ")}${items.length > n ? `, … (${items.length})` : ""}`

/** Every string in a value whose text names a forbidden feature, with where it was. */
export const forbiddenIn = (value: unknown, where: string): ReadonlyArray<string> => {
  const found: Array<string> = []
  const walk = (v: unknown, path: string) => {
    if (typeof v === "string") {
      if (FORBIDDEN_FEATURE.test(v)) found.push(`${path}: ${v.slice(0, 80)}`)
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`))
    else if (isObject(v))
      for (const [k, x] of Object.entries(v)) {
        if (FORBIDDEN_FEATURE.test(k)) found.push(`${path}.${k} (key)`)
        walk(x, `${path}.${k}`)
      }
  }
  walk(value, where)
  return found
}

/** Pure: decides each check from what was observed. */
export const evaluateAcp = (seen: ObservedAcp): ReadonlyArray<CheckResult> => {
  const { bridge, lead } = seen
  const tags = seen.events.map((e) => e._tag)
  const faults = seen.events.flatMap((e) => (e._tag === "TeamFaulted" ? [e.reason] : []))
  const messages = isObject(bridge?.messages) ? (bridge.messages as Record<string, number>) : {}
  const init = get(bridge, "initialize")
  const results: Array<CheckResult> = []

  const info = get(init, "agentInfo")
  results.push(
    check(
      "agent-version",
      get(init, "protocolVersion") === 1 &&
        get(info, "name") === seen.agentInfo.name &&
        get(info, "version") === seen.agentInfo.version,
      `protocol: ${String(get(init, "protocolVersion"))}; agent: ${String(get(info, "name"))} ${String(get(info, "version"))} (expected ${seen.agentInfo.name} ${seen.agentInfo.version}); capabilities: ${JSON.stringify(get(init, "agentCapabilities") ?? null)}; sign-in methods: ${JSON.stringify(list(get(init, "authMethods")).map((m) => (isObject(m) ? m.id : m)))}`,
    ),
  )

  results.push(
    check(
      "ready",
      lead?.ready === true && lead.mcpVersion !== null && faults.length === 0,
      `ready: ${String(lead?.ready)}, MCP version seen by the server: ${String(lead?.mcpVersion)}, faults: ${faults.join(",") || "none"}`,
    ),
  )

  const tools = list(get(bridge, "c3codeTools")).map(String).toSorted()
  const expected = [...toolsForRole(seen.role ?? "lead")].toSorted()
  const route = get(bridge, "mcpForwarder") === true ? "stdio forwarder" : "HTTP"
  results.push(
    check(
      "session-with-c3code-tools",
      typeof get(bridge, "session.sessionId") === "string" && JSON.stringify(tools) === JSON.stringify(expected),
      `session: ${get(bridge, "session.sessionId") === undefined ? "not opened" : "opened"}; C3Code's MCP server through ${route}; tools for this launch: ${tools.join(",") || "none"} (expected ${expected.join(",")}). The bridge listed them with the launch's credential; ACP has no way for the agent to report its own list`,
    ),
  )

  const listed = [
    ...forbiddenIn(get(bridge, "sessionNew"), "session/new"),
    ...forbiddenIn(get(bridge, "availableCommands"), "commands"),
    ...forbiddenIn(get(bridge, "idleUpdates"), "update"),
    ...forbiddenIn(get(bridge, "otherNotifications"), "notification"),
  ]
  const commands = list(get(bridge, "availableCommands")).map((c) => String(get(c, "name") ?? c))
  results.push(
    check(
      "nothing-forbidden-listed",
      listed.length === 0,
      `commands the agent listed: ${sample(commands)}; config options: ${JSON.stringify(get(bridge, "session.configOptions") ?? null).slice(0, 400)}; forbidden words found: ${sample(listed, 10)}${seen.turn === true ? "" : ". ACP does not list the model's tools before a turn, so R1 checks the tool calls"}`,
    ),
  )
  if (seen.turn === true) {
    // The model's tool calls: none may be a subagent, a swarm, a schedule or the web.
    const calls = list(get(bridge, "toolCalls"))
    const bad = [
      ...forbiddenIn(calls, "tool calls"),
      ...calls.filter((c) => get(c, "kind") === "fetch").map((c) => `fetch: ${String(get(c, "title"))}`),
      ...(Number(messages["update:subagent_update"] ?? 0) > 0 ? ["subagent updates"] : []),
    ]
    results.push(
      check(
        "no-forbidden-tool-calls",
        bad.length === 0 && !faults.includes("forbidden-action"),
        `tool calls: ${sample(calls.map((c) => `${String(get(c, "kind"))} ${String(get(c, "title"))}`))}; forbidden: ${sample(bad, 10)}`,
      ),
    )
  }

  const busy = Object.keys(messages).filter(
    (m) => (m.startsWith("update:") && !IDLE.has(m.slice(7))) || m.startsWith("tool:") || m.startsWith("request:"),
  )
  if (seen.turn !== true)
    results.push(
      check(
        "no-turn",
        !tags.includes("TurnSending") && !tags.includes("TurnStarted") && busy.length === 0,
        `turn events: ${tags.filter((t) => t.startsWith("Turn")).join(",") || "none"}; turn messages from the agent: ${busy.join(",") || "none"}; all messages: ${JSON.stringify(messages)}`,
      ),
    )

  const close = get(bridge, "sessionClose")
  results.push(
    check(
      "session-closed",
      close === "closed" || close === "not-declared",
      `session/close: ${String(close)}${close === "not-declared" ? " (the agent does not offer it; the bridge ended the agent)" : ""}; agent exit: ${JSON.stringify(get(bridge, "agentExit") ?? null)}`,
    ),
  )

  const agentSeen = seen.processes.some((p) => p.program !== null && seen.agentPrograms.includes(p.program))
  const leaks = seen.processes.flatMap((p) => {
    const bad = [
      ...p.inArgs.map((name) => `${name} in arguments`),
      ...p.inEnv
        // The stdio forwarder gets its credential in the environment (M4-SIM-REPORT 3.3); the
        // agent gets its own key there (dsh: DEEPSEEK_API_KEY, decision 1).
        .filter((name) => !(name === "c3-token" && p.forwarder))
        .filter((name) => !(name === "cli-credential" && p.program !== null && seen.agentPrograms.includes(p.program)))
        .map((name) => `${name} in environment`),
    ]
    return bad.length === 0 ? [] : [`pid ${p.pid} (${p.program ?? "unknown"}): ${bad.join(", ")}`]
  })
  const forwarderEnv = seen.processes.filter((p) => p.forwarder && p.inEnv.includes("c3-token")).length
  const unreadable = seen.processes.filter((p) => !p.readable).length
  results.push(
    check(
      "no-secrets-in-processes",
      agentSeen && leaks.length === 0 && unreadable === 0,
      `processes checked: ${seen.processes.length}; agent process found: ${agentSeen}; unreadable: ${unreadable}; problems: ${leaks.join("; ") || "none"}${forwarderEnv > 0 ? `; the stdio forwarder's credential is in its environment (${forwarderEnv}, known limitation)` : ""}`,
    ),
  )

  const programs = [...new Set(seen.processes.map((p) => p.program ?? "unknown"))]
  const dirs = seen.allowedProgramDirs ?? []
  const others = programs.filter((p) => !seen.allowedPrograms.includes(p) && !dirs.some((d) => p.startsWith(d)))
  results.push(
    check(
      "only-expected-programs",
      others.length === 0,
      `programs: ${programs.map((p) => basename(p)).join(", ") || "none"}; not expected: ${others.join(", ") || "none"}`,
    ),
  )

  results.push(
    check(
      "no-secrets-in-files",
      seen.files.found.length === 0 && seen.files.unreadable.length === 0 && seen.files.files > 0,
      `files checked (the run's own, and those it changed in the user's folders): ${seen.files.files}; found: ${seen.files.found.map((f) => `${f.path} (${f.secrets.join(",")})`).join("; ") || "none"}; unreadable: ${seen.files.unreadable.length}`,
    ),
  )

  const folderNote = (f: FolderChanges) =>
    `${f.root}: ${f.incomplete ? "could not be read in full; " : ""}other changes: ${sample(f.other)}; the agent's own logs and sessions: ${sample(f.agentOwn, 5)}`
  results.push(
    check(
      "user-folders-unchanged",
      seen.userFolders.every((f) => !f.incomplete && f.other.length === 0),
      seen.userFolders.map(folderNote).join(" | ") || "no folders given",
    ),
  )
  results.push(
    check(
      "shared-temp-unchanged",
      seen.sharedFolders.every((f) => !f.incomplete && f.other.length === 0),
      seen.sharedFolders.map(folderNote).join(" | ") || "no folders given",
    ),
  )

  results.push(
    check(
      "stopped",
      lead?.process === "stopped" && seen.finalCheck === "exited",
      `state: ${String(lead?.process)}; final check: ${seen.finalCheck}`,
    ),
  )

  const errors = list(get(bridge, "errors"))
  const stderr = get(bridge, "stderrTail")
  results.push(
    check(
      "bridge-no-errors",
      errors.length === 0,
      `errors: ${errors.length === 0 ? "none" : errors.join(" | ")}; requests answered "method not found": ${sample(list(get(bridge, "unsupported")).map(String), 10)}${typeof stderr === "string" && stderr.trim() !== "" ? `; agent error output (end): ${JSON.stringify(stderr.slice(-600))}` : ""}`,
    ),
  )
  return results
}

/** Splits a folder's changes into the agent's own places and everything else. */
export const splitChanges = (
  before: FolderSnapshot,
  after: FolderSnapshot,
  agentOwn: ReadonlyArray<string> = [],
): FolderChanges => {
  const c = compareOutside({ folders: [before], repo: null }, { folders: [after], repo: null }).folders[0]!
  const all = [...c.added.map((p) => `+${p}`), ...c.changed.map((p) => `~${p}`), ...c.removed.map((p) => `-${p}`)]
  const own = (p: string) => agentOwn.some((o) => p.slice(1) === o || p.slice(1).startsWith(`${o}/`))
  return { root: before.root, agentOwn: all.filter(own), other: all.filter((p) => !own(p)), incomplete: c.incomplete }
}

/** Every file and folder under `root`, relative to it. */
const listTree = (root: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  const walk = (dir: string) => {
    let names: Array<string>
    try {
      names = readdirSync(dir, { withFileTypes: true }).map((d) => (d.isDirectory() ? `${d.name}/` : d.name))
    } catch {
      return
    }
    for (const name of names) {
      out.push(relative(root, join(dir, name)) + (name.endsWith("/") ? "/" : ""))
      if (name.endsWith("/")) walk(join(dir, name))
    }
  }
  walk(root)
  return out
}

const isFile = (path: string) => {
  try {
    return lstatSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * Searches the files a run added or changed in the user's folders for C3Code's credentials.
 * A file whose path suggests a login, or that is listed in `neverOpen`, is never opened.
 */
export const scanTouched = (
  folders: ReadonlyArray<FolderChanges>,
  secrets: ReadonlyArray<Secret>,
  neverOpen: ReadonlyArray<string>,
): ReturnType<typeof scanFiles> => {
  const touched = folders.flatMap((f) =>
    [...f.agentOwn, ...f.other]
      .filter((p) => !p.startsWith("-"))
      .map((p) => join(f.root, p.slice(1)))
      .filter((path) => !LOGIN_NAME.test(path.slice(f.root.length)) && !neverOpen.includes(basename(path)))
      .filter((path) => isFile(path)),
  )
  const scans = touched.map((path) => ({ path, result: scanFiles(path, secrets) }))
  return {
    files: scans.reduce((n, u) => n + u.result.files, 0),
    found: scans
      .filter((u) => u.result.found.length > 0)
      .map((u) => ({ path: u.path, secrets: u.result.found.flatMap((f) => f.secrets) })),
    unreadable: scans.filter((u) => u.result.unreadable.length > 0).map((u) => u.path),
  }
}

export const joinScans = (...parts: ReadonlyArray<ReturnType<typeof scanFiles>>): ReturnType<typeof scanFiles> => ({
  files: parts.reduce((n, p) => n + p.files, 0),
  found: parts.flatMap((p) => p.found),
  unreadable: parts.flatMap((p) => p.unreadable),
})

export const isForwarder = async (pid: number) => {
  try {
    const { stdout } = await execFileP("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)])
    return stdout.includes(FORWARDER)
  } catch {
    return false
  }
}

export const runAcpR0 = async (options: AcpR0Options) => {
  const { provider, workDir } = options
  mkdirSync(join(workDir, "agents"), { recursive: true, mode: 0o700 })
  const userToken = randomBytes(32).toString("base64url")
  const tokens = new Map<string, string>()
  const port = await freePort()
  const secretsFor = (token: string | undefined): ReadonlyArray<Secret> => [
    { name: "user-token", value: userToken },
    ...(token === undefined ? [] : [{ name: "c3-token", value: token }]),
  ]
  const ignore = [workDir, ...(options.ignore ?? [])]
  const userBefore = options.userFolders.filter((f) => existsSync(f)).map((f) => snapshotFolder(f))
  const sharedBefore = options.sharedFolders.map((f) => snapshotFolder(f, ignore))

  const bridge = {
    command: process.execPath,
    args: [
      join(projectRoot, "agents", "acp-bridge.ts"),
      "--agent",
      JSON.stringify(options.agent),
      "--report",
      join(workDir, "bridge-{launch}.json"),
      ...((options.makeDirs ?? []).length > 0 ? ["--make-dirs", (options.makeDirs ?? []).join(",")] : []),
    ],
  }
  const shellEnv = options.shellEnv ?? { source: "this process" as const, env: process.env as Record<string, string> }
  const supervisor = Supervisor.layer({
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    providers: { [provider]: bridge },
    secrets: {},
    holdTurns: true,
    onLaunch: (launch) => tokens.set(launch.launchId, launch.token),
    workRoot: join(workDir, "agents"),
    readyTimeoutMs: options.readyLimitMs ?? READY_LIMIT_MS,
    baseEnv: shellEnv.env,
    ...(options.providerEnv === undefined ? {} : { providerEnv: { [provider]: options.providerEnv } }),
    closeGraceMs: { [provider]: ACP_CLOSE_GRACE_MS },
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

  let finalCheck = "not run"
  let state: Awaited<ReturnType<typeof read>> | null = null
  let launch: Launch | null = null
  let workspace: ReadonlyArray<string> = []
  const found = new Map<number, ProcessFinding & { forwarder: boolean }>()
  const scanNow = async (lead: Agent | null) => {
    if (lead?.launchId == null || lead.pid === null) return
    launch = { launchId: lead.launchId, pid: lead.pid, startTime: lead.startTime }
    const all = await listProcesses()
    const own = all === null ? [] : findSurvivors(all, launch, new Set()).own
    const secrets = secretsFor(tokens.get(lead.launchId))
    const findings = await Promise.all(
      own.map(async (p) => {
        const finding = await scanProcess(p.pid, secrets)
        return finding === null ? null : { ...finding, forwarder: await isForwarder(p.pid) }
      }),
    )
    for (const finding of findings) {
      // A process that ended between listing and scanning is gone, not unreadable.
      if (finding !== null && (finding.readable || !found.has(finding.pid))) found.set(finding.pid, finding)
    }
  }
  try {
    await command("create", { _tag: "CreateTeam", goal: "R0 connection check. No work is sent.", lead: provider })
    const deadline = Date.now() + (options.readyLimitMs ?? READY_LIMIT_MS) + 15_000
    let lastScan = 0
    for (;;) {
      state = await read()
      const lead = state.lead
      const done = lead?.ready === true || state.team.status !== "active" || lead?.process === "stopped"
      if (done || lead?.process === "interrupted" || Date.now() > deadline) break
      if (lead?.process === "running" && Date.now() - lastScan > 2_000) {
        await scanNow(lead)
        lastScan = Date.now()
      }
      await pause(250)
    }
    // Give the agent a moment to send anything it sends after the session opens.
    if (state.lead?.ready === true) await pause(3_000)
    await scanNow(state.lead)
    const lead = state.lead
    if (launch === null && lead?.launchId != null)
      launch = { launchId: lead.launchId, pid: lead.pid, startTime: lead.startTime }
    workspace = lead === null ? [] : listTree(join(workDir, "agents", TEAM, lead.id))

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
  const secrets = secretsFor(token)
  const inWork = scanFiles(workDir, secrets)
  const userFolders = userBefore.map((b) => splitChanges(b, snapshotFolder(b.root), options.agentOwn))
  const files = joinScans(inWork, scanTouched(userFolders, secrets, options.neverOpen ?? []))
  const bridgePath = lead?.launchId == null ? null : join(workDir, `bridge-${lead.launchId}.json`)
  const bridgeData =
    bridgePath !== null && existsSync(bridgePath) ? (JSON.parse(readFileSync(bridgePath, "utf8")) as Json) : null
  const sharedFolders = sharedBefore.map((b) => splitChanges(b, snapshotFolder(b.root, ignore)))
  const seen: ObservedAcp = {
    provider,
    agentInfo: options.agentInfo,
    lead,
    events: state?.events ?? [],
    bridge: bridgeData,
    processes: [...found.values()],
    allowedPrograms: [realpathSync(process.execPath), ...options.agentPrograms, ...(options.helperPrograms ?? [])],
    agentPrograms: options.agentPrograms,
    files,
    userFolders,
    sharedFolders,
    finalCheck,
  }
  const checks = evaluateAcp(seen)
  const report = {
    stage: "R0",
    provider,
    agent: options.agent,
    node: process.version,
    passed: checks.every((c) => c.ok),
    checks,
    events: seen.events.map((e) => e._tag),
    processes: seen.processes,
    bridge: bridgeData,
    // Files the agent created in its own folder (Antigravity may add .gemini/skills, .agents/skills).
    workspace,
    userFolders,
    sharedFolders,
    marker: MARKER,
    // Names only: values may hold the user's own secrets.
    environment: {
      source: shellEnv.source,
      variables: Object.keys(shellEnv.env).length,
      removed: agentBaseEnv(shellEnv.env).removed,
      setForAgent: Object.keys(options.providerEnv ?? {}),
    },
  }
  const text = JSON.stringify(report, null, 2)
  // The report goes outside workDir, so check it as well.
  const leaked = secrets.filter((s) => text.includes(s.value)).map((s) => s.name)
  if (leaked.length > 0) throw new Error(`the report would contain: ${leaked.join(", ")}`)
  rmSync(workDir, { recursive: true, force: true })
  return { passed: report.passed, checks, text }
}
