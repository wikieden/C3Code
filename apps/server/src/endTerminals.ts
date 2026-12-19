/**
 * O7: what the desktop app runs when it quits, after it stopped its server (or found it gone):
 *   node apps/server/src/endTerminals.ts <ptyd's socket> count|stop
 * Prints one JSON line. `count`: {"running": n}, the programs still running in ptyd; nothing
 * is changed or started. `stop`: ends those programs and every process they started, as
 * stopping an agent does, then ptyd: {"left": n}, how many could not be confirmed ended.
 *
 * The teams are not changed: the next server finds these agents gone, and the user decides
 * whether the team goes on. Exit code 1: ptyd did not answer, or speaks another version.
 */
import { findPtyd } from "@c3code/ptyd/client"
import { observeLaunch, startTimeOf, stopLaunch } from "./infra/processes.ts"

/** As the terminal runtime's: how long a program has to end by itself after its terminal closes. */
const HANGUP_GRACE_MS = 3_000

const [socket, action] = process.argv.slice(2)
if (socket === undefined || (action !== "count" && action !== "stop")) {
  console.error("usage: endTerminals.ts <socket> count|stop")
  process.exit(2)
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const say = (answer: object) => console.log(JSON.stringify(answer))

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const main = async () => {
  const ptyd = await findPtyd(socket)
  if (ptyd === null) return say(action === "count" ? { running: 0 } : { left: 0 })
  const running = async () => (await ptyd.list()).filter((t) => t.state === "running")
  if (action === "count") {
    say({ running: (await running()).length })
    return ptyd.close()
  }
  const programs = await Promise.all(
    (await running()).map(async (t) => ({ launchId: t.terminalId, pid: t.pid, startTime: await startTimeOf(t.pid) })),
  )
  // Seen while their parents run, so processes that leave the group are found afterwards.
  await Promise.all(programs.map(observeLaunch))
  await Promise.all(programs.map((p) => ptyd.signal(p.launchId, "SIGHUP").catch(() => {})))
  const deadline = Date.now() + HANGUP_GRACE_MS
  while (Date.now() < deadline && (await running()).length > 0) await pause(100)
  const ends = await Promise.all(programs.map((p) => stopLaunch(p)))
  const closed = new Promise<void>((done) => ptyd.onClose(done))
  await ptyd.shutdown(false)
  await Promise.race([closed, pause(5_000)])
  for (let i = 0; i < 50 && alive(ptyd.daemonPid); i++) await pause(100)
  say({ left: ends.filter((e) => e !== "exited").length + (alive(ptyd.daemonPid) ? 1 : 0) })
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  },
)
