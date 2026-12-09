/**
 * Finds and stops an agent's processes.
 *
 * Three checks are combined, because none is complete alone:
 *   1. the agent's process group;
 *   2. the launch marker in each process's environment. This also finds processes
 *      that left the group, but macOS hides the environment of its own programs;
 *   3. descendants seen earlier while their parent was still running.
 *
 * KNOWN GAP: a macOS system program that left both the group and its parent
 * before check 3 saw it cannot be found.
 *
 * Only macOS is implemented. Elsewhere the check fails, which counts as unknown.
 */
import { execFile } from "node:child_process"
import * as Layer from "effect/Layer"
import { type Check, type Launch, ProcessPort } from "../app/ports.ts"

export type { Check, Launch }

export const MARKER = "C3_LAUNCH_ID"

export interface Proc {
  readonly pid: number
  readonly ppid: number
  readonly pgid: number
  readonly start: string
  readonly marker: string | null
}

const PS = process.env.M1_PS_PATH ?? "/bin/ps"

/** Every process of this user, or null if they cannot be listed. */
export const listProcesses = (): Promise<ReadonlyArray<Proc> | null> =>
  new Promise((resolve) => {
    if (process.platform !== "darwin" || process.getuid === undefined) return resolve(null)
    const args = ["-Eww", "-U", String(process.getuid()), "-o", "pid=,ppid=,pgid=,stat=,lstart=,command="]
    // Fixed language and time zone, so start times stay comparable after a restart.
    const options = { env: { LC_ALL: "C", TZ: "UTC" }, maxBuffer: 64_000_000, timeout: 5_000 }
    execFile(PS, args, options, (error, stdout) => {
      if (error !== null) return resolve(null)
      const list: Array<Proc> = []
      for (const line of stdout.split("\n")) {
        const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s(.*)$/.exec(line)
        // A zombie has already exited and is only waiting to be cleaned up.
        if (m === null || m[4]!.startsWith("Z")) continue
        list.push({
          pid: Number(m[1]),
          ppid: Number(m[2]),
          pgid: Number(m[3]),
          start: m[5]!.replace(/\s+/g, " "),
          marker: new RegExp(`(?:^|\\s)${MARKER}=([A-Za-z0-9-]+)`).exec(m[6]!)?.[1] ?? null,
        })
      }
      // This server must be in its own list. If not, the output cannot be trusted.
      resolve(list.some((p) => p.pid === process.pid) ? list : null)
    })
  })

const key = (p: Pick<Proc, "pid" | "start">) => `${p.pid}@${p.start}`

export interface Survivors {
  /** Confirmed to belong to this launch, so they may be stopped. */
  readonly own: ReadonlyArray<Proc>
  /** Might belong to this launch. Never stopped, and they block "exited". */
  readonly unverified: ReadonlyArray<Proc>
}

/** Pure: which listed processes belong to this launch. `seen` holds earlier descendants. */
export const findSurvivors = (list: ReadonlyArray<Proc>, launch: Launch, seen: ReadonlySet<string>): Survivors => {
  const marked = list.filter((p) => p.marker === launch.launchId)
  const own = new Map(marked.map((p) => [key(p), p]))
  const unverified: Array<Proc> = []
  if (launch.pid !== null) {
    const samePid = list.find((p) => p.pid === launch.pid)
    // The PID alone proves nothing: it may have been reused. The start time must match too.
    const leader = samePid?.start === launch.startTime ? samePid : undefined
    if (leader !== undefined) own.set(key(leader), leader)
    const group = list.filter((p) => p.pgid === launch.pid)
    const ours = leader !== undefined || group.some((p) => own.has(key(p)) || seen.has(key(p)))
    for (const p of group) {
      if (ours) own.set(key(p), p)
      // A different process has this PID, so this is another program's group.
      else if (samePid === undefined) unverified.push(p)
    }
  }
  for (const p of list) if (seen.has(key(p))) own.set(key(p), p)
  // Add every descendant, including children that moved to a new group.
  for (let added = true; added;) {
    added = false
    const pids = new Set([...own.values()].map((p) => p.pid))
    for (const p of list) {
      if (pids.has(p.ppid) && !own.has(key(p))) {
        own.set(key(p), p)
        added = true
      }
    }
  }
  return { own: [...own.values()], unverified }
}

const seenByLaunch = new Map<string, Set<string>>()

const survivors = async (launch: Launch): Promise<Survivors | null> => {
  const list = await listProcesses()
  if (list === null) return null
  const seen = seenByLaunch.get(launch.launchId) ?? new Set<string>()
  seenByLaunch.set(launch.launchId, seen)
  const found = findSurvivors(list, launch, seen)
  for (const p of found.own) seen.add(key(p))
  return found
}

/** Records the launch's current processes, so they can still be found if they leave the group. */
export const observeLaunch = async (launch: Launch): Promise<void> => {
  await survivors(launch)
}

export const startTimeOf = async (pid: number): Promise<string | null> =>
  (await listProcesses())?.find((p) => p.pid === pid)?.start ?? null

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** "exited" needs two empty checks in a row, in case a process was just starting another. */
export const checkLaunch = async (launch: Launch): Promise<Check> => {
  for (let round = 0; round < 2; round++) {
    if (round > 0) await pause(150)
    const found = await survivors(launch)
    if (found === null) return "unknown"
    if (found.own.length > 0) return "alive"
    if (found.unverified.length > 0) return "unknown"
  }
  return "exited"
}

const signal = (pid: number, name: "SIGTERM" | "SIGKILL") => {
  // Whatever the checks say, never signal this server, its parent or a system process.
  if (pid <= 1 || pid === process.pid || pid === process.ppid) return
  try {
    process.kill(pid, name)
  } catch {
    // Already gone, or not allowed. The next check decides the result.
  }
}

/** Asks politely, then forces. Only signals processes confirmed in a check just before. */
export const stopLaunch = async (launch: Launch, graceMs = 500, limitMs = 5_000): Promise<Check> => {
  const begin = Date.now()
  let force = false
  while (Date.now() - begin < limitMs) {
    const found = await survivors(launch)
    if (found === null) return "unknown"
    if (found.own.length === 0) return checkLaunch(launch)
    for (const p of found.own) signal(p.pid, force ? "SIGKILL" : "SIGTERM")
    await pause(force ? 100 : graceMs)
    force = true
  }
  return checkLaunch(launch)
}

/** The application's ProcessPort, served by this module. */
export const processPort = Layer.succeed(ProcessPort, {
  check: checkLaunch,
  observe: observeLaunch,
  stop: (launch) => stopLaunch(launch),
})
