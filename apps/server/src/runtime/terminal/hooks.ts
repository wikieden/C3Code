/**
 * O4: what the terminal runtime and the command line need to know about one CLI's hooks. Each
 * provider that runs in a terminal declares one (runtime/providers); nothing here names one.
 *
 * `fact` reads only the fields it needs from a call. What the user wrote, what a tool was
 * given and what it returned are in the call too, and are dropped here.
 *
 * O6: only for a question the user is asked in C3Code is the action itself read (`ask`), since
 * the user must see what they approve. What a tool returned is never read.
 */
import type { ApprovalRequest, HookFact, TerminalAccess } from "@c3code/contracts"
import { realpathSync } from "node:fs"
import { sep } from "node:path"
import type { HookAnswer, HookAsk } from "../../app/terminalWatch.ts"
import type { HookPlan } from "../../infra/hooks/install.ts"
import { commandReply, permissionReply } from "../../infra/hooks/replies.ts"
import type { Env } from "../../infra/shellEnv.ts"

export interface HookDefinition {
  /** Where the hooks go, for a CLI started with this environment. */
  readonly plan: (env: Env) => HookPlan
  /** The lowest version that knows every event of the plan; an older one warns about the rest. */
  readonly minVersion: string
  readonly fact: (payload: unknown, launch: HookLaunch) => HookFact | null
  /** O6: what a call is about to do and may have to wait for the user's approval, or null. */
  readonly ask: (payload: unknown, launch: HookLaunch) => HookAsk | null
  /** O6: the action a finished tool call was, in the form `ask` gives. */
  readonly action: (payload: unknown) => ApprovalRequest | null
  /** O6: what its hook prints for an answer; "" for no decision. */
  readonly reply: (answer: HookAnswer) => string
}

/** What a call is read against: the launch it came to. */
export interface HookLaunch {
  /** The folder C3Code started the program in, with links resolved. */
  readonly folder: string
  /** The mode C3Code started it in: in "auto", a CLI's own reviewer may answer its questions. */
  readonly access: TerminalAccess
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

/** The tool a call is about and what it was given, or null. */
export const toolInput = (payload: unknown): Readonly<Record<string, unknown>> | null => {
  if (typeof payload !== "object" || payload === null || !Object.hasOwn(payload, "tool_input")) return null
  const input = (payload as Record<string, unknown>).tool_input
  return typeof input === "object" && input !== null ? (input as Record<string, unknown>) : null
}

/** A tool's input as text, for a tool that is neither a command nor a file change. */
export const inputText = (input: Readonly<Record<string, unknown>>): string | null => {
  const { description: _, ...rest } = input
  return Object.keys(rest).length === 0 ? null : JSON.stringify(rest)
}

/**
 * What a hook prints for the user's answer. A CLI whose `PreToolUse` hook can only refuse
 * (`allowsBefore` false) gets nothing for an approved command, and goes on by its own rules.
 */
export const hookReply =
  (allowsBefore: boolean) =>
  ({ ask, answer, note }: HookAnswer): string => {
    const said = note === null ? "" : ` The user wrote: ${note}`
    if (ask._tag === "Question") {
      return answer === "none" ? "" : permissionReply(answer === "approved", `The user declined this in C3Code.${said}`)
    }
    const rule = `"${ask.entry}" is on the user's list of guarded commands in C3Code`
    if (answer === "approved") {
      return allowsBefore ? commandReply("allow", `${rule}, and the user approved this one.`) : ""
    }
    const why = answer === "declined" ? "the user declined this one" : "nobody approved this one"
    return commandReply("deny", `${rule}, and ${why}, so it was not run. Do not run it in another way.${said}`)
  }
