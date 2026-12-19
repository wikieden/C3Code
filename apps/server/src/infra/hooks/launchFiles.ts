/**
 * O4: the things a terminal launch's hooks use, in `<dataDir>/hooks` (0700):
 *
 *   <launch>.curl    0600: the server's address and this launch's hook token, for the hook
 *                    script's curl. Written before the program starts, and again, with a new
 *                    token, when a restarted server takes the launch back.
 *   <launch>.spool/  0700: events that came while no server answered, one file each. They hold
 *                    what the CLI said (prompts and tool input too), so each is deleted as
 *                    soon as it is read, and nothing but the change of state is kept.
 *   <launch>.guard   0600 (O6): the guarded commands as rough patterns, for when no server
 *                    answers. The server itself reads the command exactly (core's guard.ts).
 *
 * All are deleted when the launch ends. Only names made of a launch id are ever touched.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { writeSecretFile } from "../security/files.ts"
import { HOOK_PATH } from "./script.ts"

export interface SpooledHook {
  readonly id: string
  readonly provider: string
  readonly body: string
  /** When the hook ran. */
  readonly at: string
}

const LAUNCH = /^[A-Za-z0-9-]{1,64}$/

export interface HookFiles {
  /** Writes the launch's files and returns the path its hooks are told. */
  readonly open: (launchId: string, token: string, guarded: ReadonlyArray<string>) => string
  /** The events that waited, oldest first. Each is deleted before it is returned. */
  readonly take: (launchId: string) => ReadonlyArray<SpooledHook>
  readonly close: (launchId: string) => void
  /** Closes every launch but these: left by launches that ended while no server ran. */
  readonly keepOnly: (launchIds: ReadonlyArray<string>) => void
}

const list = (dir: string): ReadonlyArray<string> => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** Replaced in one step: a hook may read it at any moment. */
const write = (path: string, text: string) => {
  writeSecretFile(`${path}.new`, text)
  renameSync(`${path}.new`, path)
}

/**
 * A pattern for `grep -i -E` that finds a guarded command in the JSON text of a hook call: the
 * entry's program and then its first word. It can also find text that is no such command; the
 * script then refuses that too, since nobody can be asked without a server.
 */
export const roughPattern = (entry: string): string => {
  const [program, word] = entry
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[^A-Za-z0-9_-]/g, "\\$&"))
  const start = String.raw`(^|[^A-Za-z0-9_.-]|\\[nrt])${program}`
  const end = "([^A-Za-z0-9_-]|$)"
  return word === undefined || word.startsWith("-")
    ? `${start}${end}`
    : `${start}([^A-Za-z0-9_-].*)?[^A-Za-z0-9_-]${word}${end}`
}

export const hookFiles = (dir: string, port: number): HookFiles => {
  const place = (launchId: string, kind: "curl" | "spool" | "guard") => {
    if (!LAUNCH.test(launchId)) throw new Error("not a launch id")
    return join(dir, `${launchId}.${kind}`)
  }
  const close = (launchId: string) => {
    rmSync(place(launchId, "curl"), { force: true })
    rmSync(place(launchId, "guard"), { force: true })
    rmSync(place(launchId, "spool"), { recursive: true, force: true })
  }
  return {
    open: (launchId, token, guarded) => {
      mkdirSync(place(launchId, "spool"), { recursive: true, mode: 0o700 })
      // `grep` finds nothing with an empty file, which an empty list means.
      write(place(launchId, "guard"), guarded.map((entry) => `${roughPattern(entry)}\n`).join(""))
      const path = place(launchId, "curl")
      write(path, `url = "http://127.0.0.1:${port}${HOOK_PATH}"\nheader = "Authorization: Bearer ${token}"\n`)
      return path
    },
    take: (launchId) => {
      const folder = place(launchId, "spool")
      return list(folder)
        .flatMap((name) => {
          // A name starting with "." is still being written.
          const match = /^(\d+-\d+)\.([a-z-]+)\.json$/.exec(name)
          if (match === null) return []
          const path = join(folder, name)
          try {
            const time = statSync(path).mtimeMs
            const body = readFileSync(path, "utf8")
            rmSync(path)
            return [{ id: match[1]!, provider: match[2]!, body, at: new Date(time).toISOString(), time }]
          } catch {
            return []
          }
        })
        .toSorted((a, b) => a.time - b.time || a.id.localeCompare(b.id, "en", { numeric: true }))
        .map(({ id, provider, body, at }) => ({ id, provider, body, at }))
    },
    close,
    keepOnly: (launchIds) => {
      const kept = new Set(launchIds)
      for (const name of list(dir)) {
        const launchId = /^([A-Za-z0-9-]{1,64})\.(?:curl|spool|guard)$/.exec(name)?.[1]
        if (launchId !== undefined && !kept.has(launchId)) close(launchId)
      }
    },
  }
}
