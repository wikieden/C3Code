/**
 * O8: the runner's terminal runs without a model. Stand-ins for both CLIs act out the run's task
 * (fixtures/fake-terminal-cli.mjs, FAKE_CLI_M8), with C3Code's hooks installed in settings
 * folders made for them, never the user's own.
 */
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import type { Program } from "../real/m8.ts"
import { applyInstall, installChanges } from "../src/infra/hooks/install.ts"
import { CLAUDE_HOOKS } from "../src/runtime/providers/claude.ts"
import { CODEX_HOOKS } from "../src/runtime/providers/codex.ts"

const FAKE = join(import.meta.dirname, "fixtures", "fake-terminal-cli.mjs")

export const standInTerminals = (dir: string, options: { readonly hooks?: boolean } = {}) => {
  const env = {
    HOME: join(dir, "home"),
    CLAUDE_CONFIG_DIR: join(dir, "home", "claude-config"),
    CODEX_HOME: join(dir, "home", "codex-home"),
  }
  for (const folder of Object.values(env)) mkdirSync(folder, { recursive: true, mode: 0o700 })
  const home = join(env.HOME, "c3code")
  const plans = [CLAUDE_HOOKS.plan(env), CODEX_HOOKS.plan(env)]
  if (options.hooks !== false) for (const plan of plans) applyInstall(installChanges(plan, home), home)
  const program: Program = { command: process.execPath, args: [FAKE] }
  const fake = (provider: "claude" | "codex") => ({
    FAKE_CLI_LOG: join(dir, `cli-${provider}.jsonl`),
    FAKE_CLI_HOOKS: provider,
    FAKE_CLI_M8: "1",
    ...(provider === "claude" ? { FAKE_CLI_FULL_SCREEN: "1" } : {}),
  })
  return {
    env,
    home,
    /** A plan must name configured providers; their chat side is never started in these runs. */
    providers: { claude: program, codex: program },
    programs: { claude: program, codex: program },
    providerEnv: { claude: fake("claude"), codex: fake("codex") },
    settings: plans.flatMap((p) => [p.file, ...(p.approvals === null ? [] : [p.approvals.file])]),
  }
}
