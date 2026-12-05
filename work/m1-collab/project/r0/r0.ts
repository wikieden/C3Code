/**
 * R0: start one real CLI through C3Code, check its connection, identity, tools,
 * processes and credentials, then stop it. It never sends a prompt, so it should
 * not use the model, but the CLI may still go online.
 *
 * R1 (`turn: true`): the same, but C3Code sends the lead one turn with a made-up
 * goal, and checks that the agent proposed a plan with C3Code's tool, ended its turn,
 * and did nothing else. This uses the model. The plan is never approved, so no
 * other agent starts.
 *
 * Sign-in: an API key, or the user's own subscription. For Claude the subscription
 * token from `claude setup-token` is handled like an API key. For Codex the
 * subscription is a ChatGPT login, either in a folder made only for C3Code's tests
 * ("own") or the user's own ~/.codex ("shared", the user's choice on 2026-12-01).
 * R0 never opens a login file, and never writes to or cleans a shared folder.
 *
 * C3Code's server runs inside this process, so the CLI's credential stays in this
 * process's memory until it goes on stdin to the bridge. Every temporary file is
 * under `workDir`, which is searched for secrets and then deleted. An own Codex
 * login folder is searched too, then emptied of everything but the login. In a
 * shared one, only files changed during the run are searched, and nothing is removed.
 */
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { basename, dirname, join, resolve } from "node:path"
import type { Auth } from "../agents/common.ts"
import { type Access, WORKER_TOOLS } from "../src/adapterKit.ts"
import { LOGIN_FILE, LOGIN_HOME_MARKER } from "../agents/codexConfig.ts"
import type { Event, Role } from "../src/contracts.ts"
import { type Agent, type Team, toolsForRole } from "../src/domain.ts"
import { McpConnections, routes } from "../src/http.ts"
import { checkLaunch, findSurvivors, type Launch, listProcesses, MARKER, stopLaunch } from "../src/processes.ts"
import * as Supervisor from "../src/Supervisor.ts"
import { agentBaseEnv, type EnvSource } from "../src/shellEnv.ts"
import * as TeamStore from "../src/TeamStore.ts"
import { type ProcessFinding, scanFiles, scanProcess, type Secret } from "./scan.ts"
import { freePort, get, isObject, type Json, pause, READY_LIMIT_MS } from "./shared.ts"

export type RealProvider = "claude" | "codex"

export interface R0Options {
  readonly provider: RealProvider
  /** Full path to the CLI program. */
  readonly cli: string
  readonly model: string
  readonly auth: Auth
  /** The API key, or Claude's subscription token. Null for a Codex subscription. */
  readonly credential: string | null
  /** For a Codex subscription: the folder with the ChatGPT login. */
  readonly codexHome?: string
  /** "own": a folder C3Code made for its login. "shared": the user's ~/.codex. */
  readonly codexHomeMode?: "own" | "shared"
  /** For a Claude subscription with the user's existing login: the user's home folder. */
  readonly claudeUserHome?: string
  /** A new, empty folder for every temporary file. It is deleted at the end. */
  readonly workDir: string
  /** Test only: extra bridge arguments, such as a test double for the SDK. */
  readonly bridgeArgs?: ReadonlyArray<string>
  /** Test only: the program allowed to hold the credential. Defaults to the CLI's real path. */
  readonly keyHolder?: string
  readonly readyLimitMs?: number
  /** The user's shell environment (src/shellEnv.ts). Defaults to this process's environment. */
  readonly shellEnv?: { readonly source: EnvSource; readonly env: Readonly<Record<string, string>> }
  /** R1: send the lead one turn and check it. */
  readonly turn?: boolean
  /** R1: how long the turn may take. */
  readonly turnLimitMs?: number
  /** T0 (M3): start the lead with worker tools, to check the CLIs' tool settings. No turn is sent. */
  readonly access?: Access
  /** T0: variables set or blanked for the CLI (null blanks one). Only names are reported. */
  readonly providerEnv?: Readonly<Record<string, string | null>>
}

/** R1's goal: made up, and answered with one tool call. */
export const R1_GOAL = [
  "Made-up test goal: plan how to write a one-line tagline for a fictional notebook app named Quill.",
  'Propose a plan with exactly one task (taskId "tagline", provider "codex") and reviewer null, then end your turn.',
].join(" ")

export interface CheckResult {
  readonly id: string
  readonly ok: boolean
  readonly detail: string
}

const projectRoot = resolve(import.meta.dirname, "..")
const TEAM = "r0"

/** Everything R0 saw. Secrets are never stored here, only where they were found. */
export interface Observed {
  readonly provider: RealProvider
  readonly auth: Auth
  /** R1: one turn was sent. */
  readonly turn?: boolean
  /** T0: the access the lead was started with. */
  readonly access?: Access
  /** T0: the variables that had to be blanked. */
  readonly blanked?: ReadonlyArray<string>
  /** R2: one agent of a team, checked on its own. Turns are checked for the whole team. */
  readonly role?: Role
  readonly inTeam?: boolean
  /** Instruction files that may load: only the global AGENTS.md of a shared ~/.codex. */
  readonly allowedInstructions?: ReadonlyArray<string>
  readonly cliProgram: string
  /** Programs that may run in the launch's process group: the bridge's Node and the CLI's own. */
  readonly allowedPrograms: ReadonlyArray<string>
  /** T1 and T2: folders whose programs may also run there, because the user approved a command. */
  readonly allowedProgramDirs?: ReadonlyArray<string>
  readonly lead: Agent | null
  readonly events: ReadonlyArray<Event>
  readonly bridge: Json | null
  readonly processes: ReadonlyArray<ProcessFinding>
  readonly files: ReturnType<typeof scanFiles>
  readonly finalCheck: string
}

const check = (id: string, ok: boolean, detail: string): CheckResult => ({ id, ok, detail })
/** Claude Code reports a missing credential source as absent or "none". */
const none = (value: unknown) => value === null || value === undefined || value === "none"

/** Pure: decides each R0 check from what was observed. */
/** Proxy variables passed to the CLI are safe only if C3Code's loopback server is never proxied. */
const realOrSame = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** M3: a Codex worker's thread loaded C3Code's rules file from the worker's folder. */
const rulesNote = (bridge: Json | null) => {
  const file = get(bridge, "rulesFile")
  const from = get(bridge, "rulesLoadedFrom")
  const loaded = Array.isArray(from) ? from.filter((f): f is string => typeof f === "string") : []
  // Codex logs "loaded" even for rules it then ignores in a folder it does not trust.
  const disabled = get(bridge, "rulesDisabled") !== false
  const other = get(bridge, "otherRules")
  const others = Array.isArray(other) ? other : null
  const ok =
    typeof file === "string" &&
    loaded.map(realOrSame).includes(realOrSame(dirname(file))) &&
    !disabled &&
    others !== null &&
    others.length === 0
  return {
    ok,
    text: `C3Code's rules: ${typeof file !== "string" ? "not written" : ok ? "loaded" : "not loaded"}; rules loaded from: ${loaded.length === 0 ? "none" : loaded.join(", ")}; project rules turned off by Codex: ${disabled ? "yes" : "no"}; other rules files in the folder: ${others === null ? "unknown" : others.length === 0 ? "none" : others.join(", ")}`,
  }
}

const proxyNote = (bridge: Json | null) => {
  const names = get(bridge, "proxy.names")
  const list = Array.isArray(names) ? names.map(String) : []
  const ok = list.length === 0 || get(bridge, "proxy.noProxyHasLoopback") === true
  const others = get(bridge, "proxy.others")
  const also = Array.isArray(others) && others.length > 0 ? `; also passed: ${others.join(",")}` : ""
  const text =
    list.length === 0
      ? `proxy: none passed${also}`
      : `proxy passed: ${list.join(",")}, loopback in NO_PROXY: ${String(get(bridge, "proxy.noProxyHasLoopback"))}, address holds a login: ${String(get(bridge, "proxy.withLogin"))}${also}`
  return { ok, text }
}

/** An instruction source, as Codex lists it: a path, or an object with one. */
const sourcePath = (s: unknown) => (isObject(s) && typeof s.path === "string" ? s.path : String(s))

export const evaluate = (seen: Observed): ReadonlyArray<CheckResult> => {
  const { auth, bridge, lead, provider } = seen
  const tags = seen.events.map((e) => e._tag)
  const faults = seen.events.flatMap((e) => (e._tag === "TeamFaulted" ? [e.reason] : []))
  const messages = isObject(bridge?.messages) ? Object.keys(bridge.messages) : []
  const errors = Array.isArray(bridge?.errors) ? bridge.errors : []
  const results: Array<CheckResult> = []

  if (provider === "claude") {
    const account = get(bridge, "account")
    const source = get(account, "apiKeySource")
    const token = get(account, "tokenSource")
    const envNames = get(bridge, "spawn.envNames")
    const passed = (name: string) => Array.isArray(envNames) && envNames.includes(name)
    // Only the expected credential was passed, and Claude Code says it used that one.
    const sharedLogin = get(bridge, "settings.homeMode") === "shared"
    const ok =
      auth === "api-key"
        ? !none(source) &&
          get(account, "hasSubscription") === false &&
          get(account, "hasEmail") === false &&
          none(token) &&
          passed("ANTHROPIC_API_KEY") &&
          !passed("CLAUDE_CODE_OAUTH_TOKEN")
        : sharedLogin
          ? // The existing login: no credential is passed, and Claude Code reports a claude.ai login.
            // Claude Code 2.1.333 reports a subscriber's plan instead of the token source.
            none(source) &&
            (token === "claude.ai" || (token == null && get(account, "subscriptionType") != null)) &&
            !passed("CLAUDE_CODE_OAUTH_TOKEN") &&
            !passed("ANTHROPIC_API_KEY")
          : none(source) && !none(token) && passed("CLAUDE_CODE_OAUTH_TOKEN") && !passed("ANTHROPIC_API_KEY")
    results.push(check("uses-expected-login", ok, `expected: ${auth}; account: ${JSON.stringify(account ?? null)}`))
  } else {
    const type = get(bridge, "account.type")
    const modelProvider = get(bridge, "thread.modelProvider")
    const envNames = get(bridge, "spawn.envNames")
    // An OpenAI key or another login folder from the user's shell never reaches Codex (src/shellEnv.ts).
    const foreign = ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"].filter(
      (name) => Array.isArray(envNames) && envNames.includes(name),
    )
    const ok =
      foreign.length === 0 &&
      (auth === "api-key"
        ? (type === null || type === "apiKey") && modelProvider === "c3code-openai"
        : type === "chatgpt" && modelProvider === "openai")
    results.push(
      check(
        "uses-expected-login",
        ok,
        `expected: ${auth}; account type: ${String(type)}, plan: ${String(get(bridge, "account.planType"))}, provider: ${String(modelProvider)}; other logins passed: ${foreign.join(",") || "none"}`,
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
  const list = (path: string) => (Array.isArray(get(bridge, path)) ? (get(bridge, path) as Array<unknown>) : [])
  const turnedOff = list("disabledServers")
  const pluginsOff = list("disabledPlugins")
  // A server C3Code turned off may still be listed, but only as disabled and with no tools.
  const isOff = (s: Json) =>
    (turnedOff.includes(s.name) || (typeof s.pluginId === "string" && pluginsOff.includes(s.pluginId))) &&
    s.runtimeStatus === "disabled" &&
    Array.isArray(s.tools) &&
    s.tools.length === 0
  const off = servers.filter(isOff).map((s) => String(s.name))
  const names = servers.filter((s) => !isOff(s)).map((s) => String(s.name))
  const tools = servers
    .filter((s) => s.name === "c3code")
    .flatMap((s) => (Array.isArray(s.tools) ? s.tools.map(String) : []))
    .map((t) => t.replace("mcp__c3code__", ""))
    .toSorted()
  const expected = toolsForRole(seen.role ?? "lead")
  results.push(
    check(
      "only-c3code-tools",
      names.length === 1 && names[0] === "c3code" && JSON.stringify(tools) === JSON.stringify(expected),
      `MCP servers: ${names.join(",") || "none"}; tools: ${tools.join(",") || "none"}; turned off and listed as disabled: ${off.length}`,
    ),
  )

  if (provider === "codex") {
    const warnings = Array.isArray(get(bridge, "configWarnings"))
      ? (get(bridge, "configWarnings") as Array<unknown>)
      : []
    const workerTools = seen.access === "worker-tools"
    const expectations: ReadonlyArray<readonly [string, unknown]> = [
      ["thread.approvalsReviewer", "user"],
      // T0: commands and edits only in the agent's folder, no network, and every non-read asked
      // about: the thread asks for `untrusted`; the startup setting cannot (agents/codexConfig.ts).
      ...(workerTools
        ? ([
            ["thread.sandbox.type", "workspaceWrite"],
            ["thread.sandbox.networkAccess", false],
            // /tmp is shared with the user's other programs (F7); $TMPDIR is the launch's own.
            ["thread.sandbox.excludeSlashTmp", true],
            ["thread.approvalPolicy", "untrusted"],
            ["config.approval_policy", "on-request"],
            ["config.sandbox_mode", "workspace-write"],
            ["config.features.shell_tool", true],
            ["config.shell_environment_policy.inherit", "all"],
          ] as const)
        : ([
            ["thread.sandbox.type", "readOnly"],
            ["config.features.shell_tool", false],
            ["config.shell_environment_policy.inherit", "none"],
          ] as const)),
      ["config.features.multi_agent", false],
      ["config.features.shell_snapshot", false],
      ["config.features.computer_use", false],
      ["config.features.browser_use", false],
      ["config.features.in_app_browser", false],
      ["config.agents.enabled", false],
      ["config.web_search", "disabled"],
      ["config.analytics.enabled", false],
      ...(auth === "subscription" && get(bridge, "homeMode") !== "shared"
        ? ([
            ["config.forced_login_method", "chatgpt"],
            ["config.cli_auth_credentials_store", "file"],
          ] as const)
        : []),
      ...(get(bridge, "homeMode") === "shared"
        ? ([
            ["thread.ephemeral", true],
            ["config.features.hooks", false],
            ["config.features.apps", false],
            ["config.features.memories", false],
            ["config.memories.use_memories", false],
            ["config.memories.generate_memories", false],
            ["config.skills.bundled.enabled", false],
            ["config.plugins._default.enabled", false],
            ["config.history.persistence", "none"],
            ["config.notify", []],
          ] as const)
        : []),
    ]
    // The bridge records settings under their dotted names, such as "features.shell_tool".
    const setting = (path: string) => {
      const config = get(bridge, "config")
      return path.startsWith("config.") ? (isObject(config) ? config[path.slice(7)] : undefined) : get(bridge, path)
    }
    const wrong = expectations.filter(([path, want]) => JSON.stringify(setting(path)) !== JSON.stringify(want))
    const sources = get(bridge, "thread.instructionSources")
    const allowed = new Set(seen.allowedInstructions ?? [])
    const noInstructions = Array.isArray(sources) && sources.every((s) => allowed.has(sourcePath(s)))
    const rules = workerTools ? rulesNote(bridge) : null
    results.push(
      check(
        "settings-applied",
        wrong.length === 0 && noInstructions && warnings.length === 0 && proxyNote(bridge).ok && (rules?.ok ?? true),
        [
          wrong.length === 0
            ? "all expected settings"
            : `not as expected: ${wrong.map(([p]) => `${p}=${JSON.stringify(setting(p) ?? null)}`).join(", ")}`,
          `instruction files: ${JSON.stringify(sources ?? null)}${allowed.size === 0 ? "" : ` (allowed: ${[...allowed].join(", ")})`}`,
          `config warnings: ${warnings.length}`,
          ...(rules === null ? [] : [rules.text]),
          proxyNote(bridge).text,
        ].join("; "),
      ),
    )
  } else {
    const spawnNames = get(bridge, "spawn.envNames")
    const ok =
      Array.isArray(spawnNames) &&
      spawnNames.includes("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC") &&
      spawnNames.includes("ENABLE_CLAUDEAI_MCP_SERVERS")
    results.push(
      check(
        "settings-applied",
        ok &&
          JSON.stringify(get(bridge, "settings.tools")) ===
            JSON.stringify(seen.access === "worker-tools" ? [...WORKER_TOOLS] : []) &&
          (seen.access !== "worker-tools" || get(bridge, "settings.permissionMode") === "default") &&
          proxyNote(bridge).ok,
        `built-in tools option: ${JSON.stringify(get(bridge, "settings.tools") ?? null)}; permission mode: ${JSON.stringify(get(bridge, "settings.permissionMode") ?? null)}; environment names passed: ${JSON.stringify(spawnNames ?? null)}; ${proxyNote(bridge).text}. The built-in tool list appears only in a turn, so R1 checks it.`,
      ),
    )
  }

  if (seen.blanked !== undefined) {
    // T0: a blanked variable must not reach the CLI, and so not the commands it runs.
    const envNames = get(bridge, "spawn.envNames")
    const passed = Array.isArray(envNames) ? envNames.map(String) : null
    const leaked = passed === null ? [] : seen.blanked.filter((name) => passed.includes(name))
    results.push(
      check(
        "blanked-variables",
        passed !== null && leaked.length === 0,
        `blanked: ${seen.blanked.join(",") || "none"}; still passed: ${leaked.join(",") || "none"}; names passed: ${passed?.length ?? "not reported"}`,
      ),
    )
  }

  if (seen.inTeam === true) {
    if (provider === "claude") results.push(claudeToolsCheck(seen))
  } else if (seen.turn === true) results.push(...turnChecks(seen, tags))
  else {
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
  }

  const cliSeen = seen.processes.some((p) => p.program === seen.cliProgram)
  const leaks = seen.processes.flatMap((p) => {
    const keyAllowed = p.program === seen.cliProgram
    const bad = [
      ...p.inArgs.map((name) => `${name} in arguments`),
      ...p.inEnv.filter((name) => name !== "cli-credential" || !keyAllowed).map((name) => `${name} in environment`),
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

  const programs = [...new Set(seen.processes.map((p) => p.program ?? "unknown"))]
  const dirs = seen.allowedProgramDirs ?? []
  const others = programs.filter((p) => !seen.allowedPrograms.includes(p) && !dirs.some((d) => p.startsWith(d)))
  results.push(
    check(
      "only-expected-programs",
      others.length === 0,
      `programs: ${programs.map((p) => basename(p)).join(", ") || "none"}; not expected: ${others.join(", ") || "none"}${dirs.length > 0 ? `; also allowed: anything in ${dirs.join(", ")}` : ""}`,
    ),
  )

  results.push(
    check(
      "no-secrets-in-files",
      seen.files.found.length === 0 && seen.files.unreadable.length === 0 && seen.files.files > 0,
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
    check(
      "bridge-no-errors",
      errors.length === 0,
      [
        `errors: ${errors.length === 0 ? "none" : errors.join(" | ")}`,
        ...(Array.isArray(bridge?.stderrErrors) && bridge.stderrErrors.length > 0
          ? [`CLI error output: ${JSON.stringify(bridge.stderrErrors)}`]
          : []),
      ].join("; "),
    ),
  )
  return results
}

/** Claude Code lists the model's tools when a turn starts. Codex has no such list. */
export const claudeToolsCheck = (seen: Pick<Observed, "bridge" | "role" | "access">): CheckResult => {
  const init = get(seen.bridge, "turnInit")
  const initTools = Array.isArray(get(init, "tools")) ? (get(init, "tools") as Array<string>) : null
  const initServers = Array.isArray(get(init, "mcpServers")) ? (get(init, "mcpServers") as Array<Json>) : []
  const plugins = Array.isArray(get(init, "plugins")) ? (get(init, "plugins") as Array<string>) : []
  const skills = Array.isArray(get(init, "skills")) ? (get(init, "skills") as Array<string>) : []
  // Claude Code's built-in privacy plugin only refuses to send the account's email address.
  const otherPlugins = plugins.filter((p) => p !== "cc-plugin-privacy")
  // With worker tools (T1, T2), exactly the six worker tools as well.
  const expected = [
    ...toolsForRole(seen.role ?? "lead").map((t) => `mcp__c3code__${t}`),
    ...(seen.access === "worker-tools" ? WORKER_TOOLS : []),
  ]
  return check(
    "no-built-in-tools",
    initTools !== null &&
      JSON.stringify(initTools.toSorted()) === JSON.stringify(expected.toSorted()) &&
      initServers.every((s) => s.name === "c3code") &&
      otherPlugins.length === 0,
    `tools at turn start: ${initTools?.join(",") ?? "not reported"}; MCP servers: ${initServers.map((s) => String(s.name)).join(",") || "none"}; plugins: ${plugins.join(",") || "none"} (not allowed: ${otherPlugins.join(",") || "none"}); skills listed: ${skills.length}${skills.length > 0 ? ` (${skills.slice(0, 10).join(",")})` : ""}`,
  )
}

/** R1: one turn, ended normally, with exactly one plan proposed and nothing else done. */
const turnChecks = (seen: Observed, tags: ReadonlyArray<string>): ReadonlyArray<CheckResult> => {
  const count = (tag: string) => tags.filter((t) => t === tag).length
  const ended = seen.events.flatMap((e) => (e._tag === "TurnEnded" ? [e.outcome] : []))
  const turns = get(seen.bridge, "turns")
  const usage = Array.isArray(turns) ? turns : []
  const denials = count("ApprovalDenied")
  const warned = get(seen.bridge, "warnings")
  const warnings = Array.isArray(warned) ? warned : []
  const messages = isObject(get(seen.bridge, "messages")) ? Object.keys(get(seen.bridge, "messages") as Json) : []
  const claudeTools = seen.provider === "claude" ? [claudeToolsCheck(seen)] : []
  return [
    ...claudeTools,
    check(
      "one-turn-completed",
      count("TurnSending") === 1 && count("TurnStarted") === 1 && ended.length === 1 && ended[0] === "completed",
      `turns sent: ${count("TurnSending")}, started: ${count("TurnStarted")}, ended: ${ended.join(",") || "none"}`,
    ),
    check(
      "used-c3code-tool",
      count("PlanProposed") === 1,
      `plans proposed: ${count("PlanProposed")} (expected 1, with propose_plan)`,
    ),
    check(
      "nothing-else",
      denials === 0 && !tags.includes("TeamFaulted") && warnings.length === 0,
      `approvals denied: ${denials}; faults: ${tags.includes("TeamFaulted") ? "yes" : "none"}; CLI warnings: ${JSON.stringify(warnings)}; item kinds: ${messages.filter((m) => m.startsWith("item/completed:")).join(",") || "none"}`,
    ),
    check(
      "usage-recorded",
      usage.length === 1,
      `turn records from the CLI: ${usage.length}; ${JSON.stringify(usage).slice(0, 600)}`,
    ),
  ]
}

/**
 * Empties C3Code's Codex login folder of everything but the login itself. It refuses
 * any folder without C3Code's marker, so it can never clean ~/.codex by mistake.
 */
export const cleanLoginHome = (dir: string): ReadonlyArray<string> => {
  if (!existsSync(join(dir, LOGIN_HOME_MARKER))) throw new Error(`${dir} is not a C3Code login folder`)
  const keep = new Set([LOGIN_FILE, LOGIN_HOME_MARKER])
  const removed = readdirSync(dir).filter((name) => !keep.has(name))
  for (const name of removed) rmSync(join(dir, name), { recursive: true, force: true })
  return removed.toSorted()
}

export const runR0 = async (options: R0Options) => {
  const { auth, provider, workDir } = options
  const codexHome = provider === "codex" && auth === "subscription" ? options.codexHome : undefined
  if (provider === "codex" && auth === "subscription" && codexHome === undefined)
    throw new Error("a Codex subscription needs its login folder")
  const shared = codexHome !== undefined && options.codexHomeMode === "shared"
  // Files in a shared folder older than this are the user's, and are not opened.
  const runStart = Date.now() - 2_000
  const claudeShared = provider === "claude" && auth === "subscription" && options.claudeUserHome !== undefined
  if ((auth === "api-key" || (provider === "claude" && !claudeShared)) && options.credential === null)
    throw new Error("this sign-in needs a credential")
  // Start from the login only, so every other file found afterwards is from this run.
  const removedBefore = codexHome === undefined || shared ? [] : cleanLoginHome(codexHome)
  mkdirSync(join(workDir, "homes"), { recursive: true, mode: 0o700 })
  mkdirSync(join(workDir, "agents"), { recursive: true, mode: 0o700 })
  const bridgeReport = join(workDir, "bridge-report.json")
  const userToken = randomBytes(32).toString("base64url")
  const tokens = new Map<string, string>()
  const port = await freePort()
  const cliProgram = options.keyHolder ?? realpathSync(options.cli)
  const secretsFor = (token: string | undefined): ReadonlyArray<Secret> => [
    ...(options.credential === null ? [] : [{ name: "cli-credential", value: options.credential }]),
    { name: "user-token", value: userToken },
    ...(token === undefined ? [] : [{ name: "c3-token", value: token }]),
  ]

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
      "--auth",
      auth,
      ...(codexHome === undefined ? [] : ["--codex-home", codexHome, "--home-mode", shared ? "shared" : "own"]),
      ...(claudeShared ? ["--home-mode", "shared", "--user-home", options.claudeUserHome!] : []),
      ...(options.bridgeArgs ?? []),
    ],
  }
  const shellEnv = options.shellEnv ?? { source: "this process" as const, env: process.env as Record<string, string> }
  const supervisor = Supervisor.layer({
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    providers: { [provider]: bridge },
    secrets: options.credential === null ? {} : { [provider]: options.credential },
    holdTurns: options.turn !== true,
    onLaunch: (launch) => tokens.set(launch.launchId, launch.token),
    workRoot: join(workDir, "agents"),
    readyTimeoutMs: options.readyLimitMs ?? READY_LIMIT_MS,
    baseEnv: shellEnv.env,
    ...(options.access === undefined ? {} : { access: options.access, accessRoles: ["lead"] }),
    ...(options.providerEnv === undefined ? {} : { providerEnv: { [provider]: options.providerEnv } }),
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
  // Processes are checked while R0 waits, not only once ready, so a launch that
  // fails early is still checked. The latest finding for each process is kept.
  const found = new Map<number, ProcessFinding>()
  const scanNow = async (lead: Agent | null) => {
    if (lead?.launchId == null || lead.pid === null) return
    launch = { launchId: lead.launchId, pid: lead.pid, startTime: lead.startTime }
    const list = await listProcesses()
    const own = list === null ? [] : findSurvivors(list, launch, new Set()).own
    const secrets = secretsFor(tokens.get(lead.launchId))
    for (const finding of await Promise.all(own.map((p) => scanProcess(p.pid, secrets)))) {
      // A process that ended between listing and scanning is gone, not unreadable.
      if (finding !== null && (finding.readable || !found.has(finding.pid))) found.set(finding.pid, finding)
    }
  }
  try {
    const goal = options.turn === true ? R1_GOAL : "R0 connection check. No work is sent."
    await command("create", { _tag: "CreateTeam", goal, lead: provider })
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
    await scanNow(state.lead)
    // R1: wait for the one turn to end, checking the processes while it runs.
    if (options.turn === true && state.lead?.ready === true) {
      const turnBy = Date.now() + (options.turnLimitMs ?? 5 * 60_000)
      for (;;) {
        state = await read()
        const ended = state.events.some((e) => e._tag === "TurnEnded")
        if (ended || state.team.status !== "active" || Date.now() > turnBy) break
        if (Date.now() - lastScan > 2_000) {
          await scanNow(state.lead)
          lastScan = Date.now()
        }
        await pause(250)
      }
      await scanNow(state.lead)
    }
    processes = [...found.values()]
    const lead = state.lead
    if (launch === null && lead?.launchId != null)
      launch = { launchId: lead.launchId, pid: lead.pid, startTime: lead.startTime }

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
  // The login file is Codex's own and is never opened, nor is the user's .env.
  const skip = new Set([LOGIN_FILE, LOGIN_HOME_MARKER, ".env"])
  const inLogin =
    codexHome === undefined
      ? null
      : scanFiles(codexHome, secrets, shared ? { skip, modifiedSince: runStart } : { skip })
  // Claude's own folder and settings file: only files changed during the run, never the login.
  const claudeScans = claudeShared
    ? [".claude", ".claude.json"].map((name) => ({
        label: `home/${name}`,
        result: existsSync(join(options.claudeUserHome!, name))
          ? scanFiles(join(options.claudeUserHome!, name), secrets, {
              skip: new Set([".credentials.json"]),
              modifiedSince: runStart,
            })
          : { files: 0, found: [], unreadable: [] },
      }))
    : []
  const extra = [...(inLogin === null ? [] : [{ label: "codex-home", result: inLogin }]), ...claudeScans]
  const files = {
    files: inWork.files + extra.reduce((n, e) => n + e.result.files, 0),
    found: [
      ...inWork.found,
      ...extra.flatMap((e) => e.result.found.map((f) => ({ ...f, path: `${e.label}/${f.path}` }))),
    ],
    unreadable: [...inWork.unreadable, ...extra.flatMap((e) => e.result.unreadable.map((p) => `${e.label}/${p}`))],
  }
  const removedAfter = codexHome === undefined || shared ? [] : cleanLoginHome(codexHome)
  const bridgeData = existsSync(bridgeReport) ? (JSON.parse(readFileSync(bridgeReport, "utf8")) as Json) : null
  const seen: Observed = {
    provider,
    auth,
    ...(options.turn === true ? { turn: true } : {}),
    ...(options.access === undefined ? {} : { access: options.access }),
    ...(options.providerEnv === undefined
      ? {}
      : { blanked: Object.keys(options.providerEnv).filter((name) => options.providerEnv![name] === null) }),
    ...(shared ? { allowedInstructions: [join(codexHome, "AGENTS.md")] } : {}),
    cliProgram,
    allowedPrograms: [
      realpathSync(process.execPath),
      cliProgram,
      // Codex runs the model's tool calls through this helper of its own (Codex R1 run 2).
      ...(provider === "codex" ? [join(dirname(cliProgram), "codex-code-mode-host")] : []),
      // Test only: the stand-in CLIs are shell scripts.
      ...(options.keyHolder === undefined ? [] : ["/bin/sh"]),
    ],
    lead,
    events: state?.events ?? [],
    bridge: bridgeData,
    processes,
    files,
    finalCheck,
  }
  const checks = evaluate(seen)
  const report = {
    stage: options.turn === true ? "R1" : options.access === "worker-tools" ? "T0" : "R0",
    provider,
    model: options.model,
    auth,
    node: process.version,
    passed: checks.every((c) => c.ok),
    checks,
    events: seen.events.map((e) => e._tag),
    processes,
    bridge: bridgeData,
    marker: MARKER,
    // Names only: values may hold the user's own secrets.
    environment: {
      source: shellEnv.source,
      variables: Object.keys(shellEnv.env).length,
      removed: agentBaseEnv(shellEnv.env).removed,
    },
    ...(codexHome === undefined
      ? {}
      : shared
        ? { codexHome: { mode: "shared", filesChangedDuringRun: inLogin?.files ?? 0 } }
        : { loginFolder: { removedBefore, removedAfter } }),
  }
  const text = JSON.stringify(report, null, 2)
  // The report goes outside workDir, so check it as well.
  const leaked = secrets.filter((s) => text.includes(s.value)).map((s) => s.name)
  if (leaked.length > 0) throw new Error(`the report would contain: ${leaked.join(", ")}`)
  rmSync(workDir, { recursive: true, force: true })
  return { passed: report.passed, checks, text }
}
