/**
 * The C3Code server. It listens on 127.0.0.1 only and has no option to change that
 * (release-plan 2.1). Usage: main.ts <config.json>
 */
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { homedir } from "node:os"
import { join } from "node:path"
import { type Capabilities, type Provider, TerminalAccess } from "@c3code/contracts"
import { DEFAULT_GUARDED, guardProblem } from "@c3code/core"
import { ADAPTERS, capabilitiesOf, listedProviders, unavailableReason } from "./runtime/providers/index.ts"
import { checkVersion, makeGit } from "./infra/git/runner.ts"
import { agentChannel, DEFAULT_WEB_DIR, McpConnections, Providers, routes, WebFiles } from "./transport/http.ts"
import { commandCalls } from "./transport/commandCalls.ts"
import { providerSecrets } from "./infra/providerSecrets.ts"
import { prepareDataDir, UnsafeDataDir, writeSecretFile } from "./infra/security/files.ts"
import { newSecret, Security } from "./transport/Security.ts"
import * as Supervisor from "./app/executor/Supervisor.ts"
import { gitPort } from "./infra/git/port.ts"
import * as Running from "./app/running.ts"
import * as Terminals from "./app/terminals.ts"
import * as TerminalWatch from "./app/terminalWatch.ts"
import { hookFiles } from "./infra/hooks/launchFiles.ts"
import { callFiles } from "./infra/calls/files.ts"
import { writeCommand } from "./infra/calls/script.ts"
import { defaultPtydSocket, terminalHost } from "./infra/ptyd/host.ts"
import { processPort } from "./infra/processes.ts"
import type { ChatRuntimeOptions } from "./runtime/chat/runtime.ts"
import { agentRuntimes, type TerminalConfig } from "./runtime/runtimes.ts"
import * as AgentHooks from "./runtime/terminal/agentHooks.ts"
import { ResultCheck } from "./app/resultCheck.ts"
import * as TeamStore from "./app/store/TeamStore.ts"
import * as WorkLimit from "./app/workLimit.ts"

interface Config {
  readonly port: number
  /** Holds the database and the launch credential. Must be 0700, or it is created so. */
  readonly dataDir: string
  /** O4: C3Code's own folder, where `pnpm c3code hooks install` put the hook script. Default ~/.c3code. */
  readonly home?: string
  readonly providers: ChatRuntimeOptions["providers"]
  readonly workRoot: string
  readonly readyTimeoutMs?: number
  readonly crashAt?: string
  /** Tests only (R2): make the first n attempts of a step fail (`intent:<step>:<n>`), and the first retry pause. */
  readonly failAt?: string
  readonly retryDelayMs?: number
  /** Tests only: the checkpoint budget (ms), and git's time limit for one call (ms). */
  readonly checkpointBudgetMs?: number
  readonly gitTimeoutMs?: number
  /**
   * How long an agent may work without a break, in minutes: a whole number from 1 to 1440.
   * Default 30 (core's MAX_WORK_MS). It cannot be turned off: C3Code has no limit on cost.
   */
  readonly workLimitMinutes?: number
  /** Tests only: the same in milliseconds, for limits under a minute. */
  readonly workLimitMs?: number
  /** ptyd's socket (O1); `<dataDir>/ptyd/ptyd.sock` when absent. Unix socket paths must be short. */
  readonly ptydSocket?: string
  readonly access?: ChatRuntimeOptions["access"]
  /**
   * O3, O5-3: these providers' own CLIs can run in a terminal (ptyd), with the user's own
   * login. The user chooses, for each agent before it starts, chat (the default) or a terminal.
   * `workers` is the name before O5-3; it no longer sends workers to a terminal by itself.
   * `access`: "full" (default) passes the CLI's flag that skips its approvals; "auto" lets the
   * CLI's own automatic reviewer decide; "ask" lets it ask, in C3Code and in its own terminal (O6).
   * `guarded` (O6): the commands that wait for the user's approval in every mode, instead of
   * DEFAULT_GUARDED (core's guard.ts); [] for none.
   */
  readonly terminal?: {
    readonly programs?: TerminalConfig["programs"]
    readonly workers?: TerminalConfig["programs"]
    readonly access?: TerminalConfig["access"]
    readonly guarded?: ReadonlyArray<string>
    /** Tests only: the longest first turn, in characters. */
    readonly maxFirstTurn?: number
  }
  readonly repo?: string
  /** Tests only (M6): the HOME C3Code's git sees, with its own global config. */
  readonly gitHome?: string
  /** Tests only (M6): one JSON line per git call C3Code makes. */
  readonly gitLog?: string
  readonly providerEnv?: ChatRuntimeOptions["providerEnv"]
  /** Tests only: declare other capabilities for a provider. */
  readonly capabilityOverrides?: Readonly<Partial<Record<Provider, Capabilities>>>
  /** Tests only: how long the launch credential can be exchanged. */
  readonly launchCredentialTtlMs?: number
  /** M7: the built interface to serve at /. Default: apps/web/dist in this repository. */
  readonly webDir?: string
  /**
   * M8: the environment variable that holds a provider's own API key, added to the default
   * (dsh's DEEPSEEK_API_KEY); `init` adds Claude's ANTHROPIC_API_KEY when Claude uses a key. The server reads it once, keeps it in memory, and gives it to that
   * provider's bridge on stdin only; agents never inherit it.
   */
  readonly secretEnv?: Readonly<Partial<Record<Provider, string>>>
}

const configPath = process.argv[2]
if (configPath === undefined) throw new Error("usage: main.ts <config.json>")
const config = JSON.parse(readFileSync(configPath, "utf8")) as Config

process.umask(0o077)
let paths: ReturnType<typeof prepareDataDir>
try {
  paths = prepareDataDir(config.dataDir)
} catch (error) {
  if (!(error instanceof UnsafeDataDir)) throw error
  console.error(`refusing to start: ${error.message}`)
  process.exit(2)
}
const launchCredential = newSecret()
// Only this user can read it. It is never logged or put in a URL.
writeSecretFile(paths.launchCredentialPath, launchCredential)

// M6 plan 2.3: `merge-tree --write-tree` needs git 2.38.
if (config.repo !== undefined) {
  const tooOld = await checkVersion(makeGit({ workRoot: config.workRoot, home: config.gitHome }), config.repo)
  if (tooOld !== null) {
    console.error(`refusing to start: ${tooOld}`)
    process.exit(2)
  }
}

const limitMs = config.workLimitMs ?? WorkLimit.limitOf(config.workLimitMinutes)
if (limitMs === null) {
  console.error(
    `refusing to start: workLimitMinutes in the config must be a whole number from 1 to 1440: ${JSON.stringify(config.workLimitMinutes)}`,
  )
  process.exit(2)
}

const access = config.terminal?.access ?? "full"
if (!TerminalAccess.literals.includes(access)) {
  console.error(
    `refusing to start: terminal.access in the config must be ${TerminalAccess.literals.join(", ")}: ${JSON.stringify(access)}`,
  )
  process.exit(2)
}

const guarded: ReadonlyArray<string> = config.terminal?.guarded ?? DEFAULT_GUARDED
for (const entry of Array.isArray(guarded) ? guarded : [null]) {
  const problem = guardProblem(entry)
  if (problem !== null) {
    console.error(`refusing to start: terminal.guarded in the config: ${problem}: ${JSON.stringify(entry)}`)
    process.exit(2)
  }
}

const capabilities = capabilitiesOf(config.capabilityOverrides)

/** O5: each terminal launch's folder for the `c3code` command, and the command itself. */
const calls = callFiles(join(config.dataDir, "calls"))
const commandDir = writeCommand(join(config.dataDir, "bin"))

const { secrets, missing } = providerSecrets(config.providers, config.secretEnv, process.env)
// Names only, never a value.
for (const m of missing) console.error(`${m.provider}: ${m.name} is not set, so ${m.provider} has no API key`)

const supervisor = Supervisor.layer({
  workRoot: config.workRoot,
  repo: config.repo,
  capabilities,
  crashAt: config.crashAt,
  failAt: config.failAt,
  retryDelayMs: config.retryDelayMs,
  checkpointBudgetMs: config.checkpointBudgetMs,
})

/** O5-3: the providers whose own CLI can run in a terminal here: a program is set, and C3Code knows how to start it. */
const terminalPrograms = config.terminal?.programs ?? config.terminal?.workers ?? {}
const canRunInTerminal = (provider: Provider) =>
  terminalPrograms[provider] !== undefined && ADAPTERS[provider].terminal !== undefined

/** C3Code's own folder, where the hook script is. */
const home = config.home ?? join(homedir(), ".c3code")

/** Step A5, O3: the agent runtimes the executor can use: chat, and terminal for the agents the user chose. */
const runtimes = agentRuntimes(
  {
    mcpUrl: `http://127.0.0.1:${config.port}/mcp`,
    providers: config.providers,
    workRoot: config.workRoot,
    readyTimeoutMs: config.readyTimeoutMs,
    access: config.access,
    repo: config.repo,
    gitHome: config.gitHome,
    gitLog: config.gitLog,
    providerEnv: config.providerEnv,
    secrets,
  },
  {
    programs: terminalPrograms,
    planProviders: Object.keys(config.providers),
    access,
    guarded,
    maxFirstTurn: config.terminal?.maxFirstTurn,
    hookFiles: hookFiles(join(config.dataDir, "hooks"), config.port),
    callFiles: calls,
    commandDir,
    home,
    workRoot: config.workRoot,
    repo: config.repo,
    gitHome: config.gitHome,
    gitLog: config.gitLog,
    providerEnv: config.providerEnv,
  },
)

/** M6: with a repository and worker tools, new teams use the Git layer. */
const gitMode = config.repo !== undefined && config.access === "worker-tools"

const server = HttpRouter.serve(routes, { disableLogger: true }).pipe(
  Layer.provide(WorkLimit.layer({ limitMs })),
  Layer.provide(supervisor),
  Layer.provide(Terminals.layer),
  Layer.provide(Running.layer),
  Layer.provide(AgentHooks.layer({ programs: terminalPrograms, home, providerEnv: config.providerEnv })),
  Layer.provide(runtimes),
  Layer.provide(commandCalls(calls)),
  Layer.provide(ResultCheck.layer),
  Layer.provide(
    gitPort({ workRoot: config.workRoot, home: config.gitHome, log: config.gitLog, timeout: config.gitTimeoutMs }),
  ),
  Layer.provide(TerminalWatch.layer),
  Layer.provide(processPort),
  Layer.provide(terminalHost({ socket: config.ptydSocket ?? defaultPtydSocket(config.dataDir) })),
  Layer.provide(agentChannel),
  Layer.provide(McpConnections.layer),
  Layer.provide(
    Layer.succeed(Providers, {
      all: listedProviders(Object.keys(config.providers)),
      configured: Object.keys(config.providers),
      capabilities,
      // O3: agents in a terminal are not held back as in chat; the user is told.
      notices: (provider) => [
        ...ADAPTERS[provider].notices,
        ...(canRunInTerminal(provider) ? (["terminal-workers"] as const) : []),
      ],
      terminal: canRunInTerminal,
      terminalGate: { access, guarded },
      unavailable: (provider) => unavailableReason(provider, config.providers[provider]),
    }),
  ),
  Layer.provide(Layer.succeed(WebFiles, { dir: config.webDir ?? DEFAULT_WEB_DIR })),
  Layer.provide(
    Security.layer({
      port: config.port,
      launchCredential,
      ttlMs: config.launchCredentialTtlMs,
      // M7: a used or expired credential is replaced in the same file, for `pnpm c3code open`.
      renew: (next) => writeSecretFile(paths.launchCredentialPath, next),
    }),
  ),
  Layer.provide(TeamStore.layerSqlite(paths.dbPath, { capabilities, git: gitMode, terminals: canRunInTerminal })),
  Layer.provide(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: config.port })),
)

NodeRuntime.runMain(
  Effect.log(
    `C3Code server on http://127.0.0.1:${config.port}/ (node ${process.version}). The launch credential is in ${paths.launchCredentialPath}`,
  ).pipe(Effect.andThen(Layer.launch(server))),
)
