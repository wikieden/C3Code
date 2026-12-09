/**
 * Who may own ptyd's socket path (ARCHITECTURE-PLAN 2.1 item 5). The rules follow Orca's
 * daemon (src/main/daemon/AGENTS.md, MIT); this is C3Code's own code for them:
 *   - Only a ptyd that is publishing itself changes the path, and only to replace an entry
 *     it has just proven dead. Nobody deletes a name it did not create.
 *   - Steps: listen on a private `.p<hex>` name → link it to the path (fails if taken) →
 *     if taken, connect to prove the owner dead → check the entry did not change hands →
 *     probe once more → one rename → check the path is still ours.
 *   - "Can't tell" is not "dead": only a connection proves an owner alive, and only
 *     refused or missing proves it dead. A timeout or a permission error proves nothing.
 *   - No sweeper, no judging entries by their age, and ptyd never deletes the path when it
 *     stops: the next ptyd finds it dead and replaces it.
 */
import { randomBytes } from "node:crypto"
import { chmodSync, linkSync, lstatSync, mkdirSync, renameSync, type Stats, unlinkSync } from "node:fs"
import { connect, type Server } from "node:net"
import { dirname, join } from "node:path"

export type Probe = "alive" | "dead" | "unknown"

/** Connects once: "alive" if accepted, "dead" if refused or missing, "unknown" otherwise. */
export const probe = (path: string, timeoutMs = 1000): Promise<Probe> =>
  new Promise((done) => {
    const socket = connect(path)
    const finish = (result: Probe) => {
      clearTimeout(timer)
      socket.destroy()
      done(result)
    }
    const timer = setTimeout(() => finish("unknown"), timeoutMs)
    socket.once("connect", () => finish("alive"))
    socket.once("error", (error: NodeJS.ErrnoException) =>
      finish(error.code === "ECONNREFUSED" || error.code === "ENOENT" ? "dead" : "unknown"),
    )
  })

const statOf = (path: string): Stats | null => {
  try {
    return lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino

export type Published =
  | { readonly _tag: "published"; readonly replaced: boolean }
  /** A live ptyd owns the path. */
  | { readonly _tag: "taken" }
  /** The owner could not be proven alive or dead; nothing was changed. */
  | { readonly _tag: "unknown"; readonly reason: string }

const listen = (server: Server, path: string) =>
  new Promise<void>((done, fail) => {
    server.once("error", fail)
    server.listen(path, () => {
      server.off("error", fail)
      done()
    })
  })

/**
 * Makes `server` reachable at `path` under the rules above. On anything but "published"
 * the server is closed and its private name removed.
 */
export const publish = async (server: Server, path: string): Promise<Published> => {
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const mine = join(dir, `.p${randomBytes(8).toString("hex")}`)
  await listen(server, mine)
  chmodSync(mine, 0o600)
  const own = lstatSync(mine)
  const giveUp = async (result: Published) => {
    try {
      // Our own private name only: never the shared path.
      const now = statOf(mine)
      if (now !== null && same(now, own)) unlinkSync(mine)
    } catch {
      // Already gone.
    }
    await new Promise<void>((done) => server.close(() => done()))
    return result
  }
  for (let round = 0; round < 5; round++) {
    try {
      linkSync(mine, path)
      unlinkSync(mine)
      const now = statOf(path)
      return now !== null && same(now, own) ? { _tag: "published", replaced: false } : giveUp({ _tag: "taken" })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
    const before = statOf(path)
    if (before === null) continue
    if (!before.isSocket()) return giveUp({ _tag: "unknown", reason: `${path} exists and is not a socket` })
    const first = await probe(path)
    if (first === "alive") return giveUp({ _tag: "taken" })
    if (first === "unknown") return giveUp({ _tag: "unknown", reason: `could not tell whether ${path} is in use` })
    const after = statOf(path)
    if (after === null || !same(after, before)) continue
    const second = await probe(path)
    if (second === "alive") return giveUp({ _tag: "taken" })
    if (second === "unknown") return giveUp({ _tag: "unknown", reason: `could not tell whether ${path} is in use` })
    const last = statOf(path)
    if (last === null || !same(last, before)) continue
    renameSync(mine, path)
    const now = statOf(path)
    return now !== null && same(now, own) ? { _tag: "published", replaced: true } : giveUp({ _tag: "taken" })
  }
  return giveUp({ _tag: "unknown", reason: `${path} kept changing` })
}
