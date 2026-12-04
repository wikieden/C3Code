/**
 * Shared by the bridges. A bridge runs between C3Code and one real CLI, in the
 * agent's process group. It gets the C3Code credential and the CLI's own credential
 * (an API key or a subscription token) only on stdin, and must never write either one to stdout, a file or an argument.
 */
import { renameSync, writeFileSync } from "node:fs"
import { createInterface } from "node:readline"

export const MARKER = "C3_LAUNCH_ID"

/** How the CLI signs in: a separate API key, or the user's own subscription. */
export type Auth = "api-key" | "subscription"
export const isAuth = (value: unknown): value is Auth => value === "api-key" || value === "subscription"

export interface BridgeHello {
  readonly mcpUrl: string
  readonly token: string
  readonly role: string
  readonly resume: string | null
  readonly secret: string | null
  /** The agent's standing instructions from C3Code. Absent from older C3Code tests. */
  readonly instructions: string | null
  /** "worker-tools" (M3): the agent reads, edits and runs commands, each asked for. Default "none". */
  readonly access: "none" | "worker-tools"
}

/** One turn from C3Code: its id and its text. */
export interface BridgeTurn {
  readonly turnId: string
  readonly text: string
}

export type Json = Readonly<Record<string, unknown>>
export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Reads `--name value` pairs. Every name in `required` must be present. */
export const readArgs = <const R extends string, const O extends string>(
  argv: ReadonlyArray<string>,
  required: ReadonlyArray<R>,
  optional: ReadonlyArray<O> = [],
): Record<R, string> & Partial<Record<O, string>> => {
  const found: Record<string, string> = {}
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i]?.replace(/^--/, "") ?? ""
    const value = argv[i + 1]
    if (value === undefined || ![...required, ...optional].includes(name as R & O)) {
      throw new Error(`unknown or incomplete argument: ${argv[i]}`)
    }
    found[name] = value
  }
  for (const name of required) if (found[name] === undefined) throw new Error(`missing --${name}`)
  return found as Record<R, string> & Partial<Record<O, string>>
}

export const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`)

export const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** Calls `onLine` for each JSON object on stdin; `onEnd` when C3Code closes it. */
export const readStdin = (onLine: (value: Json) => void, onEnd: () => void) => {
  const lines = createInterface({ input: process.stdin })
  lines.on("line", (text) => {
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      return
    }
    if (isObject(value)) onLine(value)
  })
  lines.on("close", onEnd)
}

export const parseHello = (value: Json): BridgeHello | null => {
  const { kind, mcpUrl, token, role, resume, secret, instructions = null, access = "none" } = value
  if (kind !== "hello" || typeof mcpUrl !== "string" || typeof token !== "string" || typeof role !== "string") {
    return null
  }
  if (resume !== null && typeof resume !== "string") return null
  if (secret !== null && typeof secret !== "string") return null
  if (instructions !== null && typeof instructions !== "string") return null
  if (access !== "none" && access !== "worker-tools") return null
  return { mcpUrl, token, role, resume, secret, instructions, access }
}

export const parseTurn = (value: Json): BridgeTurn | null => {
  const { kind, turnId, text } = value
  if (kind !== "turn" || typeof turnId !== "string" || turnId === "" || typeof text !== "string") return null
  return { turnId, text }
}

/**
 * What the bridge saw, for the R0 report. Every write replaces the credential and
 * the API key, wherever they appear, before anything reaches the disk. `{launch}` in
 * the path becomes this launch's id, so agents of the same CLI write separate reports.
 */
export const makeReport = (template: string | undefined) => {
  const path = template?.replaceAll("{launch}", process.env[MARKER] || "no-launch")
  const data: Record<string, unknown> = {}
  const secrets: Array<string> = []
  const counts: Record<string, number> = {}
  const scrub = (text: string) => secrets.reduce((out, secret) => out.split(secret).join("[REDACTED]"), text)
  return {
    hide: (secret: string | null) => {
      if (secret !== null && secret.length >= 8) secrets.push(secret)
    },
    scrub,
    set: (key: string, value: unknown) => {
      data[key] = value
    },
    count: (name: string) => {
      counts[name] = (counts[name] ?? 0) + 1
    },
    error: (where: string, error: unknown) => {
      const list = (data.errors ??= []) as Array<string>
      list.push(`${where}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500))
    },
    write: () => {
      if (path === undefined) return
      const text = scrub(JSON.stringify({ ...data, messages: counts }, null, 2))
      writeFileSync(`${path}.tmp`, text, { mode: 0o600 })
      renameSync(`${path}.tmp`, path)
    },
  }
}
