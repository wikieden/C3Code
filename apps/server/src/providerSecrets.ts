/**
 * M8 run 6: a provider's own API key (dsh: DEEPSEEK_API_KEY). The server reads it once from
 * its environment and gives it to that provider's bridge alone, on stdin. Agents never
 * inherit it (shellEnv.ts removes it), so without this dsh had no key at all.
 *
 * M8 §6 (the user's decision, 2026-12-08): Claude Code can use the user's API key the same way.
 * `pnpm c3code init` names ANTHROPIC_API_KEY in the config's `secretEnv` when Claude signs in
 * with a key; Claude's bridge then gets it on stdin and gives it to Claude Code alone.
 */
import type { Provider } from "@c3code/contracts"

export const DEFAULT_SECRET_ENV: Readonly<Partial<Record<Provider, string>>> = { dsh: "DEEPSEEK_API_KEY" }

/**
 * Keys for the configured providers, and the variables that were not set. Never logged.
 * `secretEnv` adds to the default or replaces a provider's entry in it.
 */
export const providerSecrets = (
  providers: Readonly<Partial<Record<Provider, unknown>>>,
  secretEnv: Readonly<Partial<Record<Provider, string>>> | undefined,
  env: Readonly<Record<string, string | undefined>>,
) => {
  const secrets: Partial<Record<Provider, string>> = {}
  const missing: Array<{ readonly provider: Provider; readonly name: string }> = []
  for (const [provider, name] of Object.entries({ ...DEFAULT_SECRET_ENV, ...secretEnv }) as Array<[Provider, string]>) {
    if (providers[provider] === undefined) continue
    const value = env[name]
    if (value === undefined || value === "") missing.push({ provider, name })
    else secrets[provider] = value
  }
  return { secrets, missing }
}
