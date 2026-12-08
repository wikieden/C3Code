/** Codex settings for one agent. Kept apart so tests can read them without starting a bridge. */

import type { Auth } from "./common.ts"

export const KEY_NAME = "C3_OPENAI_API_KEY"

/** Marks a folder that C3Code made for a separate ChatGPT login. Only such a folder is ever cleaned. */
export const LOGIN_HOME_MARKER = ".c3code-login-home"
/** The login file Codex writes when `cli_auth_credentials_store = "file"`. C3Code never reads it. */
export const LOGIN_FILE = "auth.json"

/** Keeps the ChatGPT login in this folder only, never in the system keychain or ~/.codex. */
const LOGIN_SETTINGS = `forced_login_method = "chatgpt"
cli_auth_credentials_store = "file"
`

/** Settings for signing in once, in a folder used only by C3Code's tests. */
export const loginConfigToml = () => `# Written by C3Code for its test login. Contains no credentials.
${LOGIN_SETTINGS}check_for_update_on_startup = false

[analytics]
enabled = false
`

const API_KEY_SETTINGS = `model_provider = "c3code-openai"
`

const API_KEY_PROVIDER = `
[model_providers.c3code-openai]
name = "OpenAI API (C3Code test)"
base_url = "https://api.openai.com/v1"
env_key = "${KEY_NAME}"
wire_api = "responses"
`

/** Settings for the first real test. R0 reads them back with `config/read`. */
export const configToml = (model: string, auth: Auth) => `# Written by C3Code for one agent. Contains no credentials.
model = ${JSON.stringify(model)}
${auth === "api-key" ? API_KEY_SETTINGS : LOGIN_SETTINGS}approval_policy = "on-request"
sandbox_mode = "read-only"
web_search = "disabled"
check_for_update_on_startup = false
${auth === "api-key" ? API_KEY_PROVIDER : ""}
[analytics]
enabled = false

[features]
shell_tool = false
multi_agent = false
shell_snapshot = false
computer_use = false
browser_use = false
in_app_browser = false

[agents]
enabled = false

[shell_environment_policy]
inherit = "none"
`

/** The same for a worker with tools (M3), in a folder C3Code owns. */
export const workerConfigToml = (model: string, auth: Auth) =>
  `${configToml(model, auth)
    .replace('sandbox_mode = "read-only"', 'sandbox_mode = "workspace-write"')
    .replace("shell_tool = false", "shell_tool = true")
    .replace('[shell_environment_policy]\ninherit = "none"', '[shell_environment_policy]\ninherit = "all"')}
[sandbox_workspace_write]
network_access = false
exclude_slash_tmp = true
`

/**
 * M8 finding 10 (your decision, 2026-12-08): a reviewer reads the merged result, and Codex reads
 * files only through its shell. A reviewer with tools gets the shell, in the read-only sandbox
 * with no network and no inherited environment; its thread asks for `untrusted`, so Codex asks
 * about every command that is not a known read, and C3Code refuses a reviewer's requests (M6).
 */
export const reviewerConfigToml = (model: string, auth: Auth) =>
  configToml(model, auth).replace("shell_tool = false", "shell_tool = true")
export const REVIEWER_OVERRIDES: ReadonlyArray<string> = ["features.shell_tool=true"]

/** Codex's command actions that only read. A reviewer's request made only of these is accepted. */
const READ_ACTIONS = new Set(["read", "listFiles", "search"])
export const isReviewerRead = (method: unknown, params: Readonly<Record<string, unknown>>) =>
  method === "item/commandExecution/requestApproval" &&
  Array.isArray(params.commandActions) &&
  params.commandActions.length > 0 &&
  params.commandActions.every(
    (a: unknown) =>
      typeof a === "object" &&
      a !== null &&
      typeof (a as { type?: unknown }).type === "string" &&
      READ_ACTIONS.has((a as { type: string }).type),
  ) &&
  (params.grantRoot === undefined || params.grantRoot === null) &&
  (params.networkApprovalContext === undefined || params.networkApprovalContext === null) &&
  (params.additionalPermissions === undefined || params.additionalPermissions === null)

/**
 * M3: what a worker's thread changes. It may run commands and change files in its worktree
 * (`workspace-write`, no network). Commands get the agent's whole environment (decision 1).
 *
 * Asking: the thread asks for `untrusted`, so Codex asks about every command that is not a
 * known read. Codex refuses `approval_policy = "untrusted"` as a startup setting ("no longer
 * supported", 0.172.0 and 0.174.0, Codex T0 on 2026-12-04), so the startup setting stays
 * `on-request` and only `thread/start` asks for `untrusted`, which Codex accepts and reports
 * back. The rules below are a second layer if Codex stops applying `untrusted`.
 *
 * Codex's sandbox also lets commands write to /tmp and to $TMPDIR by default. /tmp is
 * shared with every program of the user, so it is excluded (F7). $TMPDIR stays writable:
 * the bridge sets it to a folder of this launch only, inside C3Code's own folder.
 */
export const WORKER_OVERRIDES: ReadonlyArray<string> = [
  'sandbox_mode="workspace-write"',
  "sandbox_workspace_write.network_access=false",
  "sandbox_workspace_write.exclude_slash_tmp=true",
  "features.shell_tool=true",
  'shell_environment_policy.inherit="all"',
]

/** The policy a worker's `thread/start` asks for. */
export const WORKER_THREAD_POLICY = "untrusted"

/**
 * A worker's rules file, in its own folder. Codex loads `<folder>/.codex/rules/*.rules` when
 * a thread starts, besides the rules in its home folder, and its sandbox does not let commands
 * change `.codex` (checked with `codex sandbox` on 2026-12-04). The `.gitignore` next to it
 * keeps both files out of the worker's changes and out of `git add`.
 */
export const WORKER_RULES_DIR = ".codex/rules"
export const WORKER_RULES_FILE = "c3code.rules"
export const WORKER_RULES = `# Written by C3Code for this worker. Codex reads it when the thread starts.
# Codex asks the user before these programs run, whatever the thread's policy:
prefix_rule(pattern=[["sh", "bash", "zsh", "python", "python3", "node", "npm", "npx", "pnpm", "make", "git"]], decision="prompt", justification="C3Code asks the user before this command runs.")
# and refuses these without asking:
prefix_rule(pattern=[["sudo", "curl", "wget", "ssh", "scp"]], decision="forbidden", justification="C3Code does not let a worker run this.")
prefix_rule(pattern=["git", "push"], decision="forbidden", justification="C3Code does not let a worker push.")
prefix_rule(pattern=["rm", ["-rf", "-fr"]], decision="forbidden", justification="C3Code does not let a worker remove folders this way.")
`
/**
 * Codex reads a folder's `.codex/rules` only if the folder is a trusted project; otherwise it
 * logs RULES_DISABLED and ignores them, though it still logs "loaded" (seen 2026-12-04). This
 * trusts the worker's folder for this Codex process only, so nothing is written to the
 * user's config. It replaces the `projects` table for that process. Trust also lets the
 * folder's own `.codex/config.toml` load; `-c` settings still win over it, and hooks stay off.
 */
export const trustOverride = (folders: ReadonlyArray<string>) =>
  `projects={${[...new Set(folders)].map((f) => `${JSON.stringify(f)}={trust_level="trusted"}`).join(",")}}`
/** The same, in a config.toml that C3Code owns. */
export const trustToml = (folders: ReadonlyArray<string>) =>
  [...new Set(folders)].map((f) => `\n[projects.${JSON.stringify(f)}]\ntrust_level = "trusted"\n`).join("")
export const RULES_DISABLED = "exec policies are disabled"

/** Terminal colour codes, which Codex puts in its log lines. */
// oxlint-disable-next-line no-control-regex
const COLOURS = /\u001b\[[0-9;]*m/g

/** Makes Codex log which rules files a thread loaded, and keeps its warnings and errors. */
export const RULES_LOG = "warn,codex_core::exec_policy=debug"
/** The folders a Codex log line says it loaded rules from, or null for other lines. */
export const rulesLoadedFrom = (line: string): string | null =>
  /codex_core::exec_policy: loaded \d+ \.rules files in (.+)$/.exec(line.replace(COLOURS, "").trim())?.[1] ?? null

/**
 * Settings for running in the user's own ~/.codex, given as `-c` overrides so that
 * the user's config.toml is never written. None of them holds a credential. Codex
 * has no setting to skip the global AGENTS.md, so R0 reports it instead.
 */
const keyOf = (override: string) => override.slice(0, override.indexOf("="))

/** The shared overrides, with a worker's or a reviewer's replacing those of the same key (each key once). */
export const sharedOverrides = (model: string, worker = false, reviewer = false): ReadonlyArray<string> => {
  const base = baseOverrides(model)
  const extra = worker ? WORKER_OVERRIDES : reviewer ? REVIEWER_OVERRIDES : []
  if (extra.length === 0) return base
  const replaced = new Set(extra.map(keyOf))
  return [...base.filter((o) => !replaced.has(keyOf(o))), ...extra]
}

const baseOverrides = (model: string): ReadonlyArray<string> => [
  `model=${JSON.stringify(model)}`,
  'approval_policy="on-request"',
  'sandbox_mode="read-only"',
  'web_search="disabled"',
  "check_for_update_on_startup=false",
  "analytics.enabled=false",
  "features.shell_tool=false",
  "features.multi_agent=false",
  "features.hooks=false",
  "features.apps=false",
  "features.memories=false",
  // Each starts programs of its own: shell_snapshot runs the login shell, the others
  // browser or Computer Use clients (seen in Codex R1 run 1). code_mode_host stays on:
  // without it the model cannot call any MCP tool (Codex R1 run 2).
  "features.shell_snapshot=false",
  "features.computer_use=false",
  "features.browser_use=false",
  "features.in_app_browser=false",
  // The user's `notify` program runs after every turn and is given the turn's text.
  "notify=[]",
  "agents.enabled=false",
  "memories.use_memories=false",
  "memories.generate_memories=false",
  "skills.bundled.enabled=false",
  "plugins._default.enabled=false",
  'history.persistence="none"',
  'shell_environment_policy.inherit="none"',
]

/** An error or warning line from the CLI, without colour codes or anything that looks like a credential. */
export const cliErrorLine = (line: string): string | null => {
  // oxlint-disable-next-line no-control-regex
  const plain = line.replace(/\u001b\[[0-9;]*m/g, "").trim()
  if (!/\b(error|warn(ing)?|failed|timed out)\b/i.test(plain)) return null
  return plain
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[hidden]")
    .replace(/\b(sk|sess|rt|at)-[A-Za-z0-9_-]{8,}/g, "[hidden]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}(\.[A-Za-z0-9_-]+)*/g, "[hidden]")
    .replace(/([?&](?:token|key|code|access_token|refresh_token)=)[^&\s]+/gi, "$1[hidden]")
    .slice(0, 300)
}
