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
