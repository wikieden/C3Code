/**
 * Looks for secrets where they must not be: in process arguments and environments,
 * and in files. It reports only where something was found, never the secret.
 */
import { execFile } from "node:child_process"
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { join, relative } from "node:path"

export interface Secret {
  readonly name: string
  readonly value: string
}

const ps = (args: ReadonlyArray<string>) =>
  new Promise<string | null>((resolve) =>
    execFile("/bin/ps", [...args], { env: { LC_ALL: "C" }, maxBuffer: 16_000_000, timeout: 5_000 }, (error, out) =>
      resolve(error === null ? out.trimEnd() : null),
    ),
  )

export interface ProcessFinding {
  readonly pid: number
  /** The program's real path, or null if it could not be read. */
  readonly program: string | null
  /** Secret names found in the arguments. */
  readonly inArgs: ReadonlyArray<string>
  /** Secret names found in the environment. macOS hides this for its own programs. */
  readonly inEnv: ReadonlyArray<string>
  readonly readable: boolean
}

const real = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** `ps -E` prints the arguments, then the environment, on one line. */
export const scanProcess = async (pid: number, secrets: ReadonlyArray<Secret>): Promise<ProcessFinding> => {
  const [args, all, comm] = await Promise.all([
    ps(["-ww", "-o", "command=", "-p", String(pid)]),
    ps(["-Eww", "-o", "command=", "-p", String(pid)]),
    ps(["-ww", "-o", "comm=", "-p", String(pid)]),
  ])
  if (args === null || all === null || !all.startsWith(args)) {
    return { pid, program: null, inArgs: [], inEnv: [], readable: false }
  }
  const env = all.slice(args.length)
  return {
    pid,
    program: comm === null ? null : real(comm.trim()),
    inArgs: secrets.filter((s) => args.includes(s.value)).map((s) => s.name),
    inEnv: secrets.filter((s) => env.includes(s.value)).map((s) => s.name),
    readable: true,
  }
}

export interface FileFinding {
  readonly path: string
  readonly secrets: ReadonlyArray<string>
}

/** Reads every file under `root`, without following links. Unreadable files are reported. */
export const scanFiles = (root: string, secrets: ReadonlyArray<Secret>) => {
  const found: Array<FileFinding> = []
  const unreadable: Array<string> = []
  let files = 0
  const visit = (path: string) => {
    let info
    try {
      info = lstatSync(path)
    } catch {
      return unreadable.push(relative(root, path))
    }
    if (info.isSymbolicLink()) return
    if (info.isDirectory()) {
      let names: Array<string>
      try {
        names = readdirSync(path)
      } catch {
        return unreadable.push(relative(root, path))
      }
      for (const name of names) visit(join(path, name))
      return
    }
    if (!info.isFile()) return
    files += 1
    let data: Buffer
    try {
      data = readFileSync(path)
    } catch {
      return unreadable.push(relative(root, path))
    }
    const hits = secrets.filter((s) => data.includes(s.value)).map((s) => s.name)
    if (hits.length > 0) found.push({ path: relative(root, path) || ".", secrets: hits })
  }
  visit(root)
  return { files, found, unreadable }
}
