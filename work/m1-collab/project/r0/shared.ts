/** Small helpers that R0, R1 and R2 share. */
import { mkdirSync, writeFileSync } from "node:fs"
import { createServer as createNetServer } from "node:net"
import { join, resolve } from "node:path"

export const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

export const freePort = () =>
  new Promise<number>((done, fail) => {
    const probe = createNetServer()
    probe.once("error", fail)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      probe.close(() =>
        typeof address === "object" && address !== null ? done(address.port) : fail(new Error("no port")),
      )
    })
  })

export type Json = Readonly<Record<string, unknown>>
export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)
export const get = (value: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), value)

/**
 * How long R0 and R2 wait for an agent to be ready. Each Codex startup request may take
 * up to 60 seconds behind a slow proxy (agents/codex-bridge.ts), so 60 seconds in all
 * was too little.
 */
export const READY_LIMIT_MS = 3 * 60_000

/** Where every real run saves its report. Outside the project, and not committed. */
export const RESULTS_DIR = resolve(import.meta.dirname, "../../results/r0-runs")

/**
 * Saves why a run ended without a report, so it leaves a trace even when it refuses to
 * start or stops with an error. Only the reason, the Node version and the time; `hide`
 * lists values that must never be written, such as a typed credential. Returns the path,
 * or null if it could not be saved.
 */
export const recordEnd = (
  name: string,
  outcome: "did-not-start" | "error",
  reason: string,
  hide: ReadonlyArray<string | null> = [],
  dir: string = RESULTS_DIR,
): string | null => {
  try {
    const text = hide
      .filter((h): h is string => h !== null && h.length >= 8)
      .reduce((out, h) => out.split(h).join("[REDACTED]"), reason)
      .slice(0, 1000)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const path = join(dir, `${name}-${outcome}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`)
    const record = { run: name, outcome, reason: text, node: process.version, at: new Date().toISOString() }
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
    return path
  } catch {
    return null
  }
}

/**
 * M3 plan 3.4, decision 3: the variables blanked for a CLI in a real test. Every name that
 * looks like a key or token in the user's shell, and the ones the plan names. Names only.
 */
export const blankedNames = (env: Readonly<Record<string, string>>): ReadonlyArray<string> =>
  [
    ...new Set([
      ...Object.keys(env).filter((name) => /(API_?KEY|TOKEN|SECRET|PASSWORD)/i.test(name)),
      "DEEPSEEK_API_KEY",
      "TYPESAFE_API_KEY",
    ]),
  ].toSorted()

/** Reads a line without echoing it. Ctrl-C cancels. */
export const readHidden = (prompt: string) =>
  new Promise<string>((done, cancel) => {
    const input = process.stdin
    process.stdout.write(prompt)
    input.setRawMode(true)
    input.resume()
    input.setEncoding("utf8")
    let value = ""
    const finish = (error: Error | null) => {
      input.setRawMode(false)
      input.pause()
      input.off("data", onData)
      process.stdout.write("\n")
      if (error === null) done(value)
      else cancel(error)
    }
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish(null)
        if (ch === "\u0003") return finish(new Error("cancelled"))
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1)
        else value += ch
      }
    }
    input.on("data", onData)
  })
