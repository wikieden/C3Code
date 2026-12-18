/**
 * O4: what the terminal runtime and the command line need to know about one CLI's hooks. Each
 * provider that runs in a terminal declares one (runtime/providers); nothing here names one.
 *
 * `fact` reads only the fields it needs from a call. What the user wrote, what a tool was
 * given and what it returned are in the call too, and are dropped here.
 */
import type { HookFact } from "@c3code/contracts"
import { realpathSync } from "node:fs"
import { sep } from "node:path"
import type { HookPlan } from "../../infra/hooks/install.ts"
import type { Env } from "../../infra/shellEnv.ts"

export interface HookDefinition {
  /** Where the hooks go, for a CLI started with this environment. */
  readonly plan: (env: Env) => HookPlan
  /** The lowest version that knows every event of the plan; an older one warns about the rest. */
  readonly minVersion: string
  readonly fact: (payload: unknown, launch: HookLaunch) => HookFact | null
}

/** What a call is read against: the launch it came to. */
export interface HookLaunch {
  /** The folder C3Code started the program in, with links resolved. */
  readonly folder: string
}

/** A path with its links resolved, or as it is when it does not exist. */
export const realOrSame = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/**
 * Whether a call says it was made in another folder than the launch's (or one below it).
 * A call that names no folder is not from another.
 */
export const elsewhere = (payload: unknown, launch: HookLaunch): boolean => {
  if (typeof payload !== "object" || payload === null || !Object.hasOwn(payload, "cwd")) return false
  const cwd = (payload as Record<string, unknown>).cwd
  if (typeof cwd !== "string" || cwd === "" || cwd.length > 4096) return false
  const real = realOrSame(cwd)
  return real !== launch.folder && !real.startsWith(launch.folder.endsWith(sep) ? launch.folder : launch.folder + sep)
}

/** A text field of a call, or null. Ids and names only, so a long one is not one. */
export const field = (payload: unknown, name: string): string | null => {
  if (typeof payload !== "object" || payload === null || !Object.hasOwn(payload, name)) return null
  const value = (payload as Record<string, unknown>)[name]
  return typeof value === "string" && value !== "" && value.length <= 200 ? value : null
}
