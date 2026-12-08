/**
 * M8 run 6: a provider's own API key (dsh: DEEPSEEK_API_KEY). The server reads it once from
 * its environment and gives it to that provider's bridge alone, on stdin. Agents never
 * inherit it (shellEnv.ts removes it), so without this dsh had no key at all.
 */
import type { Provider } from "@c3code/contracts"

export const DEFAULT_SECRET_ENV: Readonly<Partial<Record<Provider, string>>> = { dsh: "DEEPSEEK_API_KEY" }

/** Keys for the configured providers, and the variables that were not set. Never logged. */
export const providerSecrets = (
  providers: Readonly<Partial<Record<Provider, unknown>>>,
  secretEnv: Readonly<Partial<Record<Provider, string>>> | undefined,
  env: Readonly<Record<string, string | undefined>>,
) => {
  const secrets: Partial<Record<Provider, string>> = {}
  const missing: Array<{ readonly provider: Provider; readonly name: string }> = []
  for (const [provider, name] of Object.entries(secretEnv ?? DEFAULT_SECRET_ENV) as Array<[Provider, string]>) {
    if (providers[provider] === undefined) continue
    const value = env[name]
    if (value === undefined || value === "") missing.push({ provider, name })
    else secrets[provider] = value
  }
  return { secrets, missing }
}
