/** Codex settings for one agent. Kept apart so tests can read them without starting a bridge. */

export const KEY_NAME = "C3_OPENAI_API_KEY"

/** Settings for the first real test. R0 reads them back with `config/read`. */
export const configToml = (model: string) => `# Written by C3Code for one agent. Contains no credentials.
model = ${JSON.stringify(model)}
model_provider = "c3code-openai"
approval_policy = "on-request"
sandbox_mode = "read-only"
web_search = "disabled"
check_for_update_on_startup = false

[model_providers.c3code-openai]
name = "OpenAI API (C3Code test)"
base_url = "https://api.openai.com/v1"
env_key = "${KEY_NAME}"
wire_api = "responses"

[analytics]
enabled = false

[features]
shell_tool = false
multi_agent = false

[agents]
enabled = false

[shell_environment_policy]
inherit = "none"
`
