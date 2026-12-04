/** Small helpers that R0, R1 and R2 share. */
import { createServer as createNetServer } from "node:net"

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
