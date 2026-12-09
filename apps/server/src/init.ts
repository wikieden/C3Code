/**
 * `pnpm c3code init` (M8, the user's decision to add it in v0.1): finds Claude Code, Codex
 * and dsh on this computer, checks their versions, and writes a config.json the server can
 * start with. Nothing here runs a model or signs in; the CLIs use the logins the user has.
 *
 * Claude Code signs in with the user's API key by default (M8 §6, the user's decision of
 * 2026-12-08, as Anthropic asks of products built on the Agent SDK): the server reads
 * ANTHROPIC_API_KEY from the shell that starts it and gives it to Claude's bridge alone.
 * `--claude-auth subscription` uses the Claude login the user already has instead.
 *
 * Layout under the folder it is given (default ~/.c3code):
 *   config.json        what `node apps/server/src/main.ts` and `pnpm c3code open` read
 *   data/              the database and the launch credential (0700)
 *   agents/            each agent's own folder and worktree
 *   homes/             the bridges' per-launch homes
 *   dsh/, dsh-ask.patch.yml   dsh's per-launch homes and C3Code's ask patch (only with dsh)
 */
import type { Provider } from "@c3code/contracts"
import { join, resolve } from "node:path"
import type { ProgramConfig } from "./runtime/providers/index.ts"
import type { DshLaunch } from "./runtime/providers/dsh.ts"

const AGENTS = resolve(import.meta.dirname, "../agents")

export interface Found {
  /** The CLI's path, or null when it was not found. */
  readonly path: string | null
  /** What `--version` printed, or null when it could not run. */
  readonly version: string | null
}

/** How Claude Code signs in: the user's API key, or the Claude login they already have. */
export type ClaudeAuth = "api-key" | "subscription"
export const CLAUDE_AUTHS: ReadonlyArray<ClaudeAuth> = ["api-key", "subscription"]
/** The variable the server reads Claude's API key from. */
export const CLAUDE_KEY_ENV = "ANTHROPIC_API_KEY"

export interface InitInput {
  readonly dir: string
  readonly repo: string
  readonly port: number
  readonly home: string
  readonly codexHome: string
  readonly claude: Found & { readonly model: string | null }
  readonly claudeAuth: ClaudeAuth
  readonly codex: Found & { readonly model: string | null }
  readonly dsh: DshLaunch | { readonly problem: string } | null
  readonly tested: Readonly<Record<"claude" | "codex", string>>
}

export interface InitResult {
  readonly config: Record<string, unknown> | null
  /** What will be used, and anything the user should know. Never a secret. */
  readonly notes: ReadonlyArray<string>
  /** Why no config can be written. */
  readonly problems: ReadonlyArray<string>
}

/**
 * The bridge command for Claude Code or Codex. Codex uses the user's own login (decision A);
 * Claude uses the API key, in a new empty home per launch, or the user's own login.
 */
const bridge = (provider: "claude" | "codex", cli: string, model: string, input: InitInput): ProgramConfig => ({
  command: process.execPath,
  args: [
    join(AGENTS, `${provider}-bridge.ts`),
    "--cli",
    cli,
    "--model",
    model,
    "--home-root",
    join(input.dir, "homes"),
    ...(provider === "claude" && input.claudeAuth === "api-key"
      ? ["--auth", "api-key"]
      : [
          "--auth",
          "subscription",
          "--home-mode",
          "shared",
          ...(provider === "codex" ? ["--codex-home", input.codexHome] : ["--user-home", input.home]),
        ]),
  ],
})

/** Builds the config from what was found. Pure: the caller finds things and writes the file. */
export const buildConfig = (input: InitInput): InitResult => {
  const notes: Array<string> = []
  const problems: Array<string> = []
  const providers: Partial<Record<Provider, ProgramConfig>> = {}
  const providerEnv: Partial<Record<Provider, Readonly<Record<string, string | null>>>> = {}

  for (const provider of ["claude", "codex"] as const) {
    const found = input[provider]
    const name = provider === "claude" ? "Claude Code" : "Codex"
    if (found.path === null) {
      notes.push(`${name}: not found, so it is left out.`)
      continue
    }
    if (found.version === null) {
      notes.push(`${name}: ${found.path} did not answer --version, so it is left out.`)
      continue
    }
    if (found.model === null) {
      problems.push(`${name} was found: give its model with --${provider}-model <id>.`)
      continue
    }
    const tested = input.tested[provider]
    const login =
      provider === "codex"
        ? "your Codex login"
        : input.claudeAuth === "api-key"
          ? `your API key, ${CLAUDE_KEY_ENV} from the shell that starts the server (billed to your Claude Console account)`
          : "your Claude login (subscription)"
    notes.push(
      `${name}: ${found.path}, ${found.version}${found.version === tested ? "" : ` (not the tested ${tested}; it is still used)`}, model ${found.model}, signs in with ${login}.`,
    )
    providers[provider] = bridge(provider, found.path, found.model, input)
  }
  if (providers.claude === undefined && providers.codex === undefined) {
    problems.push("A team needs Claude Code or Codex as its lead, and neither can be used.")
  }

  if (input.dsh === null) notes.push("dsh: not found, so it is left out.")
  else if ("problem" in input.dsh) notes.push(`dsh: left out: ${input.dsh.problem}`)
  else {
    providers.dsh = input.dsh.program
    providerEnv.dsh = input.dsh.env
    notes.push(
      "dsh: found, as a worker only, with C3Code's ask plugin. Its key is DEEPSEEK_API_KEY from the shell that starts the server.",
    )
  }

  if (problems.length > 0) return { config: null, notes, problems }
  return {
    config: {
      port: input.port,
      dataDir: join(input.dir, "data"),
      workRoot: join(input.dir, "agents"),
      repo: input.repo,
      access: "worker-tools",
      // Real CLIs can take a while to start (Codex's plugins: up to 12 s in M8).
      readyTimeoutMs: 120_000,
      providers,
      ...(Object.keys(providerEnv).length > 0 ? { providerEnv } : {}),
      ...(providers.claude !== undefined && input.claudeAuth === "api-key"
        ? { secretEnv: { claude: CLAUDE_KEY_ENV } }
        : {}),
    },
    notes,
    problems,
  }
}
