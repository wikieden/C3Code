/**
 * O4: what the terminal runtime and the command line need to know about one CLI's hooks. Each
 * provider that runs in a terminal declares one (runtime/providers); nothing here names one.
 *
 * `fact` reads only the fields it needs from a call. What the user wrote, what a tool was
 * given and what it returned are in the call too, and are dropped here.
 */
import type { HookFact } from "@c3code/contracts"
import type { HookPlan } from "../../infra/hooks/install.ts"
import type { Env } from "../../infra/shellEnv.ts"

export interface HookDefinition {
  /** Where the hooks go, for a CLI started with this environment. */
  readonly plan: (env: Env) => HookPlan
  /** The lowest version that knows every event of the plan; an older one warns about the rest. */
  readonly minVersion: string
  readonly fact: (payload: unknown) => HookFact | null
}

/** A text field of a call, or null. Ids and names only, so a long one is not one. */
export const field = (payload: unknown, name: string): string | null => {
  if (typeof payload !== "object" || payload === null || !Object.hasOwn(payload, name)) return null
  const value = (payload as Record<string, unknown>)[name]
  return typeof value === "string" && value !== "" && value.length <= 200 ? value : null
}
