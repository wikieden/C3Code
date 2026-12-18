/**
 * O5: the folder through which a terminal agent's `c3code` command reaches C3Code, one per
 * launch, in `<dataDir>/calls` (0700):
 *
 *   <launch>/token        0600: the launch's credential. Its hash is all the server keeps.
 *   <launch>/guide        what `c3code guide` prints.
 *   <launch>/requests/    the command puts each request here as a folder, written under a name
 *                         starting with "." and then renamed, so it is never read half written:
 *                         token, op, count and arg1 to arg3 (O5-3; O5-1 wrote one "text").
 *   <launch>/responses/   the server's answer to each, one file, put there the same way.
 *
 * Files, not the network: in its asking mode a CLI's sandbox may refuse every local
 * connection, while it can be given one more folder to write (O5 plan, the first risk).
 * The folder is deleted when the launch ends; a server that stops keeps it for the next one.
 * Only names made of a launch id are ever touched.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"
import { writeSecretFile } from "../security/files.ts"

const LAUNCH = /^[A-Za-z0-9-]{1,64}$/
/** What the command names a request: digits and dashes. */
const REQUEST = /^[0-9]{1,20}-[0-9]{1,10}-[0-9]{1,6}$/
/** A request's files, and the largest each may be. Anything else in it is ignored. */
const PARTS = { token: 200, op: 40, count: 2, arg1: 64_000, arg2: 64_000, arg3: 64_000, text: 64_000 } as const
type Part = keyof typeof PARTS
export const MAX_ARGS = 3

export interface CallRequest {
  readonly id: string
  readonly token: string
  readonly op: string
  /** What came after the command's name, in order. */
  readonly args: ReadonlyArray<string>
}

export interface CallFiles {
  /** Writes the launch's folder and returns its path. A second call keeps its requests. */
  readonly open: (launchId: string, token: string, guide: string) => string
  readonly close: (launchId: string) => void
  /** Closes every launch but these: left by launches that ended while no server ran. */
  readonly keepOnly: (launchIds: ReadonlyArray<string>) => void
  /** The launches that have a folder. */
  readonly launches: () => ReadonlyArray<string>
  /** Requests not answered yet, oldest name first. An unreadable or oversized one is answered as such. */
  readonly requests: (launchId: string) => ReadonlyArray<CallRequest | { readonly id: string; readonly bad: true }>
  /** Writes the answer, then deletes the request. */
  readonly answer: (launchId: string, requestId: string, text: string) => void
}

const list = (dir: string): ReadonlyArray<string> => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

const readPart = (folder: string, part: Part): string | null | "too long" => {
  try {
    const buffer = readFileSync(join(folder, part))
    if (buffer.length > PARTS[part]) return "too long"
    return buffer.toString("utf8")
  } catch {
    return null
  }
}

export const callFiles = (root: string): CallFiles => {
  const place = (launchId: string) => {
    if (!LAUNCH.test(launchId)) throw new Error("not a launch id")
    return join(root, launchId)
  }
  const close = (launchId: string) => rmSync(place(launchId), { recursive: true, force: true })
  return {
    open: (launchId, token, guide) => {
      const folder = place(launchId)
      for (const sub of ["requests", "responses"]) mkdirSync(join(folder, sub), { recursive: true, mode: 0o700 })
      writeSecretFile(join(folder, ".token"), token)
      renameSync(join(folder, ".token"), join(folder, "token"))
      writeSecretFile(join(folder, ".guide"), guide)
      renameSync(join(folder, ".guide"), join(folder, "guide"))
      return folder
    },
    close,
    keepOnly: (launchIds) => {
      const kept = new Set(launchIds)
      for (const name of list(root)) if (LAUNCH.test(name) && !kept.has(name)) close(name)
    },
    launches: () => list(root).filter((name) => LAUNCH.test(name)),
    requests: (launchId) => {
      const folder = join(place(launchId), "requests")
      return list(folder)
        .filter((name) => REQUEST.test(name))
        .toSorted((a, b) => a.localeCompare(b, "en", { numeric: true }))
        .map((id) => {
          const parts = Object.fromEntries(
            (Object.keys(PARTS) as Array<Part>).map((part) => [part, readPart(join(folder, id), part)]),
          ) as Record<Part, string | null | "too long">
          const { token, op, count, text } = parts
          const bad = { id, bad: true as const }
          if (token === null || op === null || Object.values(parts).includes("too long")) return bad
          // A request from O5-1's command has one "text" or none.
          if (count === null) return { id, token: token.trim(), op: op.trim(), args: text === null ? [] : [text] }
          const n = /^[0-3]$/.test(count.trim()) ? Number(count.trim()) : -1
          if (n < 0) return bad
          const args = (["arg1", "arg2", "arg3"] as const).slice(0, n).map((part) => parts[part])
          if (args.some((arg) => arg === null)) return bad
          return { id, token: token.trim(), op: op.trim(), args: args as ReadonlyArray<string> }
        })
    },
    answer: (launchId, requestId, text) => {
      if (!REQUEST.test(requestId)) throw new Error("not a request id")
      const folder = place(launchId)
      const writing = join(folder, "responses", `.${requestId}`)
      writeSecretFile(writing, text)
      renameSync(writing, join(folder, "responses", requestId))
      rmSync(join(folder, "requests", requestId), { recursive: true, force: true })
    },
  }
}
