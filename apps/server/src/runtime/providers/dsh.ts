/**
 * dsh: a worker, or alone on a direct task (v0.1.2), and only with C3Code's safeguards (v0.1 decision 4, M4 report).
 * Without C3Code's ask plugin, dsh in `workspace-write` runs commands and writes without
 * asking (M4-R1-REPORT), so C3Code never starts dsh without it.
 *
 * A dsh launch is `node bin.js --profile acp --patch <C3Code's patch> --patch <ask patch>`,
 * run by agents/acp-bridge.ts, which also waits for the plugin's "loaded" line before it
 * reports the agent ready (--require-stderr). `checkDshProgram` checks all of this before
 * every launch; `findDsh` builds such a launch from the user's installed dsh.
 */
import { createHash } from "node:crypto"
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { Capabilities } from "@c3code/contracts"
import type { ProgramConfig } from "./index.ts"

/**
 * ACP agents decide themselves what to ask about (`cooperative`). In v0.1 the only one is
 * dsh, as a worker (decision 4). C3Code starts each launch fresh rather than using
 * `session/resume`, so restart-resume is declared unsupported (release-plan 2.5, item 1).
 * ACP's permission outcome has no field for a note.
 */
export const DSH_CAPABILITIES: Capabilities = {
  resumesSession: false,
  midTurnMessages: "unsupported",
  approvalKinds: ["command", "file-change", "tool"],
  denyNoteInReply: false,
  gateStrength: "cooperative",
  roles: ["worker", "solo"],
}

/** The version tested in M4. Another version is not started until it is tested (M4 plan 8.3, item 5). */
export const DSH_TESTED_VERSION = "0.2.2-rc.5"

const AGENTS = resolve(import.meta.dirname, "../../../agents")
export const ASK_PLUGIN = join(AGENTS, "dsh-ask-plugin.mjs")
/** Turns off subagents, teams, workflows, the web, skills, goals and telemetry (M4 plan 2). */
export const DSH_PATCH = join(AGENTS, "dsh-c3code.patch.yml")
export const ACP_BRIDGE = join(AGENTS, "acp-bridge.ts")

/**
 * The files' contents as tested. A change to either is a deliberate change to a safeguard,
 * so it must change these values too (and be tested with dsh again, M4 plan 8.3).
 */
export const ASK_PLUGIN_SHA256 = "2731fe4473d197535b68fefcb6445005ec1ec15530e3b6cb7803227dae7721b7"
export const DSH_PATCH_SHA256 = "950ec1a1f3acc470637509aa81e8be15fe9437c71c14d08009029bce027e3228"

/** What the plugin prints on dsh's stderr when dsh loads it. */
export const ASK_PLUGIN_LOADED = "[c3code-ask] loaded"

/** The patch that loads the plugin. dsh needs its absolute path, so it is written per run. */
export const askPatch = (plugin: string) => `- insert:\n    - id: c3code-ask\n      name: ${JSON.stringify(plugin)}\n`

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex")
const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null)

/** The value after `flag`, for every place the flag appears. */
const valuesOf = (args: ReadonlyArray<string>, flag: string) =>
  args.flatMap((arg, i) => (arg === flag && i + 1 < args.length ? [args[i + 1]!] : []))

/** Why this dsh launch must not start, or null when every safeguard is in place. */
export const checkDshProgram = (program: ProgramConfig): string | null => {
  // The checks below read the arguments; they mean something only if Node runs them.
  if (program.command !== process.execPath) return "dsh's bridge must run with the Node that runs C3Code"
  const [bridge, ...bridgeArgs] = program.args
  if (bridge === undefined || resolve(bridge) !== ACP_BRIDGE) return "dsh must run through C3Code's ACP bridge"
  if (!valuesOf(bridgeArgs, "--require-stderr").some((v) => v.includes(ASK_PLUGIN_LOADED))) {
    return "the bridge must wait for the dsh plugin to report that it loaded"
  }
  const agentJson = valuesOf(bridgeArgs, "--agent")[0]
  let agent: unknown
  try {
    agent = JSON.parse(agentJson ?? "null")
  } catch {
    agent = null
  }
  if (!Array.isArray(agent) || !agent.every((a) => typeof a === "string")) return "the dsh command cannot be read"
  const [, binJs, ...dshArgs] = agent as ReadonlyArray<string>
  if (binJs === undefined) return "the dsh command has no program"
  const pkg = read(resolve(binJs, "../../package.json"))
  const version = pkg === null ? null : ((JSON.parse(pkg) as { version?: unknown }).version ?? null)
  if (version !== DSH_TESTED_VERSION) {
    return `dsh ${String(version)} is not the tested version ${DSH_TESTED_VERSION}; it must be tested before C3Code uses it`
  }
  if (valuesOf(dshArgs, "--profile")[0] !== "acp") return "dsh must run with --profile acp"
  if (!existsSync(ASK_PLUGIN) || sha256(ASK_PLUGIN) !== ASK_PLUGIN_SHA256) {
    return "C3Code's dsh plugin (agents/dsh-ask-plugin.mjs) is missing or not the tested version"
  }
  if (!existsSync(DSH_PATCH) || sha256(DSH_PATCH) !== DSH_PATCH_SHA256) {
    return "C3Code's dsh patch (agents/dsh-c3code.patch.yml) is missing or not the tested version"
  }
  const patches = valuesOf(dshArgs, "--patch")
  if (!patches.some((p) => read(p) === read(DSH_PATCH))) return "dsh must load C3Code's patch"
  if (!patches.some((p) => read(p) === askPatch(ASK_PLUGIN))) return "dsh must load C3Code's ask plugin"
  return null
}

export interface DshLaunch {
  readonly program: ProgramConfig
  /** Per launch (`{launch}`): dsh's own home folders, made by the bridge and removed after. */
  readonly env: Readonly<Record<string, string | null>>
}

/**
 * Builds a dsh launch from the `dsh` on the user's login-shell PATH: its real `bin.js` run
 * with the `node` beside it (ACP-FINDINGS 2.1). `runDir` holds the ask patch and each
 * launch's folders. Returns a problem instead of throwing.
 */
export const findDsh = (
  path: string,
  runDir: string,
  mode: "read-only" | "workspace-write" = "workspace-write",
): DshLaunch | { readonly problem: string } => {
  const link = path
    .split(":")
    .filter((dir) => dir !== "")
    .map((dir) => join(dir, "dsh"))
    .find((candidate) => existsSync(candidate))
  if (link === undefined) return { problem: "dsh is not on your login shell's PATH" }
  const binJs = realpathSync(link)
  const node = join(dirname(link), "node")
  if (!existsSync(node)) return { problem: `no node next to ${link}` }
  const askPatchPath = join(runDir, "dsh-ask.patch.yml")
  writeFileSync(askPatchPath, askPatch(ASK_PLUGIN), { mode: 0o600 })
  const home = join(runDir, "dsh", "{launch}")
  const program: ProgramConfig = {
    command: process.execPath,
    args: [
      ACP_BRIDGE,
      "--agent",
      JSON.stringify([node, binJs, "--profile", "acp", "--patch", DSH_PATCH, "--patch", askPatchPath]),
      "--secret-env",
      "DEEPSEEK_API_KEY",
      "--make-dirs",
      "DSH_HOME,HOME,TMPDIR",
      "--require-stderr",
      ASK_PLUGIN_LOADED,
    ],
  }
  const problem = checkDshProgram(program)
  if (problem !== null) return { problem }
  return {
    program,
    env: {
      DSH_HOME: join(home, "dsh-home"),
      HOME: join(home, "home"),
      TMPDIR: join(home, "tmp"),
      DSH_TELEMETRY_MODE: "DISABLED",
      DSH_PERMISSION_MODE: mode,
      // Removed from what the user's shell passes; the bridge gives the key to dsh alone.
      DEEPSEEK_API_KEY: null,
    },
  }
}
