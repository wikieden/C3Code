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

/**
 * Settings for running in the user's own ~/.codex, given as `-c` overrides so that
 * the user's config.toml is never written. None of them holds a credential. Codex
 * has no setting to skip the global AGENTS.md, so R0 reports it instead.
 */
export const sharedOverrides = (model: string): ReadonlyArray<string> => [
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
