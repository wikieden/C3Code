/**
 * O4: the two things a terminal launch's hooks use, in `<dataDir>/hooks` (0700):
 *
 *   <launch>.curl    0600: the server's address and this launch's hook token, for the hook
 *                    script's curl. Written before the program starts, and again, with a new
 *                    token, when a restarted server takes the launch back.
 *   <launch>.spool/  0700: events that came while no server answered, one file each. They hold
 *                    what the CLI said (prompts and tool input too), so each is deleted as
 *                    soon as it is read, and nothing but the change of state is kept.
 *
 * Both are deleted when the launch ends. Only names made of a launch id are ever touched.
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
  readonly open: (launchId: string, token: string) => string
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

export const hookFiles = (dir: string, port: number): HookFiles => {
  const place = (launchId: string, kind: "curl" | "spool") => {
    if (!LAUNCH.test(launchId)) throw new Error("not a launch id")
    return join(dir, `${launchId}.${kind}`)
  }
  const close = (launchId: string) => {
    rmSync(place(launchId, "curl"), { force: true })
    rmSync(place(launchId, "spool"), { recursive: true, force: true })
  }
  return {
    open: (launchId, token) => {
      mkdirSync(place(launchId, "spool"), { recursive: true, mode: 0o700 })
      const path = place(launchId, "curl")
      // Replaced in one step: a hook may read it at any moment.
      writeSecretFile(
        `${path}.new`,
        `url = "http://127.0.0.1:${port}${HOOK_PATH}"\nheader = "Authorization: Bearer ${token}"\n`,
      )
      renameSync(`${path}.new`, path)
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
        const launchId = /^([A-Za-z0-9-]{1,64})\.(?:curl|spool)$/.exec(name)?.[1]
        if (launchId !== undefined && !kept.has(launchId)) close(launchId)
      }
    },
  }
}
