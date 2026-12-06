/**
 * M4: how C3Code finds and starts dsh and Antigravity (ACP-FINDINGS 2.1, 3.1; M4 plan section 2),
 * shared by R0 (r0/acp-main.ts) and R1 (r0/t1-main.ts).
 *
 * dsh is found on the login shell's PATH; its real path (bin.js) is run with the Node in the
 * same folder, with C3Code's patch, its own DSH_HOME, HOME and TMPDIR under the run's
 * temporary folder, and telemetry off. A second patch loads agents/dsh-ask-plugin.mjs, so dsh
 * asks before every action but reads (M4 option B). Antigravity runs as
 * `agy acp --disable-telemetry --sandbox --log-file <run folder>` with the login it keeps itself.
 */
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { AcpProvider } from "./acp.ts"

export const PATCH = resolve(import.meta.dirname, "../../results/dsh-c3code.patch.yml")
/** M4 option B: the plugin that makes dsh ask before every action but reads (agents/dsh-ask-plugin.mjs). */
export const ASK_PLUGIN = resolve(import.meta.dirname, "../agents/dsh-ask-plugin.mjs")

/**
 * dsh's bundled ripgrep (`@vscode/ripgrep-<platform>/bin/rg` inside dsh's package), which its
 * `glob` and `grep` tools run. R2 run 1 saw it (M4-R1-REPORT 19).
 */
export const dshRipgrep = (binJs: string): ReadonlyArray<string> => {
  const scope = resolve(binJs, "../../node_modules/@vscode")
  if (!existsSync(scope)) return []
  return readdirSync(scope)
    .filter((name) => name.startsWith("ripgrep"))
    .map((name) => join(scope, name, "bin", "rg"))
    .filter((path) => existsSync(path))
    .map((path) => realpathSync(path))
}
/** The patch that loads it: dsh needs the plugin's absolute path, so it is written for each run. */
export const askPatch = (plugin: string) => `- insert:\n    - id: c3code-ask\n      name: ${JSON.stringify(plugin)}\n`
/** The versions checked in M2 (ACP-FINDINGS). Another version stops the run. */
export const ACP_AGENTS = {
  dsh: { package: "0.2.2-rc.5", agentInfo: { name: "deepseek-harness-acp", version: "0.0.1" } },
  agy: { package: "1.5.24", agentInfo: { name: "Antigravity ACP Server", version: "1.5.24" } },
} as const
/** Extra `agy acp` flags R0 may try (M4 plan section 2). */
export const AGY_FLAGS = new Set(["--process-per-session", "--include-default-customizations=false"])
/**
 * Antigravity's own logs, sessions and state in ~/.gemini: changes there are listed, not
 * failed (M4 plan 4.1). Its settings (antigravity-cli/settings.json), config/, skills and
 * everything else must not change.
 */
export const AGY_OWN = [
  "jetski-standalone-oauth-token",
  ...[
    "annotations",
    "brain",
    "cache",
    "cli.log",
    "conversation_summaries.db",
    "conversations",
    "crashes",
    "daemon",
    "history.jsonl",
    "implicit",
    "jetbox_summaries_proto.pb",
    "jetski_state.pbtxt",
    "last_check.timestamp",
    "log",
    "persistent_terminals",
    "presence",
    "updater",
  ].map((name) => `antigravity-cli/${name}`),
]

/** Login files in the user's folders (~/.dsh, ~/.gemini), never opened. */
export const NEVER_OPEN = [".credentials.yaml", "jetski-standalone-oauth-token"]

/** dsh's sandbox modes C3Code uses (ACP-FINDINGS 2.4). `read-only` makes every write ask. */
export type DshMode = "read-only" | "workspace-write"

export interface AcpAgentSetup {
  readonly agent: ReadonlyArray<string>
  /** Real paths of the agent's own programs. */
  readonly agentPrograms: ReadonlyArray<string>
  /**
   * Real paths of programs shipped inside the agent's own package that it starts itself, such
   * as dsh's ripgrep for `glob` and `grep`. Allowed to run, but unlike `agentPrograms` they may
   * not hold the agent's key.
   */
  readonly helperPrograms?: ReadonlyArray<string>
  readonly agentInfo: { readonly name: string; readonly version: string }
  readonly versionLine: string
  /** Variables set (a string) or removed (null) for the bridge and the agent. */
  readonly providerEnv: Readonly<Record<string, string | null>>
  /** The variable the agent's own key goes in, if it takes one. */
  readonly secretEnv: string | null
  /** Variables naming the launch's own folders, which the bridge creates (`--make-dirs`). */
  readonly makeDirs: ReadonlyArray<string>
}

/** How the Supervisor starts the ACP bridge for this agent (R0, R1, R2). */
export const acpBridgeFor = (setup: AcpAgentSetup, workDir: string, withKey: boolean) => ({
  command: process.execPath,
  args: [
    join(import.meta.dirname, "..", "agents", "acp-bridge.ts"),
    "--agent",
    JSON.stringify(setup.agent),
    "--report",
    join(workDir, "bridge-{launch}.json"),
    ...(setup.secretEnv !== null && withKey ? ["--secret-env", setup.secretEnv] : []),
    ...(setup.makeDirs.length > 0 ? ["--make-dirs", setup.makeDirs.join(",")] : []),
  ],
})

/** A version command only, with a bare PATH. Null if it fails. */
const run = (program: string, args: ReadonlyArray<string>) => {
  try {
    return execFileSync(program, [...args], {
      encoding: "utf8",
      timeout: 20_000,
      env: { PATH: "/usr/bin:/bin" },
    }).trim()
  } catch {
    return null
  }
}

/**
 * Finds the agent and checks its version. With `workDir` null (check only) nothing is created
 * and per-run folders show as "<run folder>". Returns a problem instead of throwing.
 */
export const findAcpAgent = (
  provider: AcpProvider,
  path: string,
  workDir: string | null,
  options: { readonly agyFlags?: ReadonlyArray<string>; readonly dshMode?: DshMode } = {},
): AcpAgentSetup | { readonly problem: string } => {
  const onPath = (name: string) => {
    for (const dir of path.split(":")) {
      const candidate = join(dir, name)
      if (dir !== "" && existsSync(candidate)) return candidate
    }
    return null
  }
  const expected = ACP_AGENTS[provider]
  for (const flag of options.agyFlags ?? [])
    if (provider !== "agy" || !AGY_FLAGS.has(flag)) return { problem: `--agy-flag ${flag} is not allowed` }
  const providerEnv: Record<string, string | null> = {}
  if (provider === "dsh") {
    const link = onPath("dsh")
    if (link === null) return { problem: "dsh is not on your login shell's PATH" }
    const binJs = realpathSync(link)
    const node = join(dirname(link), "node")
    if (!existsSync(node)) return { problem: `no node next to ${link}` }
    const pkg = JSON.parse(readFileSync(resolve(binJs, "../../package.json"), "utf8")) as { version?: string }
    if (pkg.version !== expected.package)
      return { problem: `expected dsh ${expected.package}, found ${String(pkg.version)}` }
    if (!existsSync(PATCH)) return { problem: `C3Code's dsh patch is missing: ${PATCH}` }
    if (!existsSync(ASK_PLUGIN)) return { problem: `C3Code's dsh plugin is missing: ${ASK_PLUGIN}` }
    const askPatchPath = workDir === null ? "<run folder>/dsh-ask.patch.yml" : join(workDir, "dsh-ask.patch.yml")
    if (workDir !== null) writeFileSync(askPatchPath, askPatch(ASK_PLUGIN), { mode: 0o600 })
    const nodeVersion = run(node, ["--version"])
    if (nodeVersion === null) return { problem: `could not run ${node} --version` }
    // Each launch its own folders, made by the bridge (ACP-FINDINGS 2.5).
    const home = workDir === null ? "<run folder>/dsh/{launch}" : join(workDir, "dsh", "{launch}")
    providerEnv.DSH_HOME = join(home, "dsh-home")
    providerEnv.HOME = join(home, "home")
    providerEnv.TMPDIR = join(home, "tmp")
    providerEnv.DSH_TELEMETRY_MODE = "DISABLED"
    providerEnv.DSH_PERMISSION_MODE = options.dshMode ?? "read-only"
    // Removed from what the user's shell passes; the bridge sets it for dsh alone when a key is given.
    providerEnv.DEEPSEEK_API_KEY = null
    return {
      agent: [node, binJs, "--profile", "acp", "--patch", PATCH, "--patch", askPatchPath],
      agentPrograms: [realpathSync(node)],
      helperPrograms: dshRipgrep(binJs),
      agentInfo: expected.agentInfo,
      versionLine: `dsh ${pkg.version} (${binJs}), Node ${nodeVersion} (${realpathSync(node)}), mode ${providerEnv.DSH_PERMISSION_MODE}`,
      providerEnv,
      secretEnv: "DEEPSEEK_API_KEY",
      makeDirs: ["DSH_HOME", "HOME", "TMPDIR"],
    }
  }
  const link = onPath("agy")
  if (link === null) return { problem: "agy is not on your login shell's PATH" }
  const program = realpathSync(link)
  const version = run(program, ["--version"])
  if (version !== expected.package) return { problem: `expected agy ${expected.package}, found "${String(version)}"` }
  const logDir = workDir === null ? "<run folder>/agy" : join(workDir, "agy")
  providerEnv.TMPDIR = join(logDir, "{launch}", "tmp")
  return {
    agent: [
      program,
      "acp",
      "--disable-telemetry",
      "--sandbox",
      "--log-file",
      join(logDir, "acp-{launch}.log"),
      ...(options.agyFlags ?? []),
    ],
    agentPrograms: [program],
    agentInfo: expected.agentInfo,
    versionLine: `agy ${version} (${program})${(options.agyFlags ?? []).length > 0 ? `, ${(options.agyFlags ?? []).join(" ")}` : ""}`,
    providerEnv,
    secretEnv: null,
    makeDirs: ["TMPDIR"],
  }
}
