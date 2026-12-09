import { spawn, spawnSync } from "node:child_process"
import { afterEach, describe, expect, it } from "vitest"
import {
  checkLaunch,
  findSurvivors,
  type Launch,
  listProcesses,
  type Proc,
  startTimeOf,
  stopLaunch,
} from "../src/infra/processes.ts"
import { isAlive, pause, plan, task, World } from "./harness.ts"

const proc = (pid: number, more: Partial<Proc> = {}): Proc => ({
  pid,
  ppid: 1,
  pgid: pid,
  start: "now",
  marker: null,
  ...more,
})
const launch: Launch = { launchId: "mine", pid: 100, startTime: "then" }
const none: ReadonlySet<string> = new Set()
const pids = (list: ReadonlyArray<Proc>) => list.map((p) => p.pid).toSorted()

describe("D6: deciding which processes belong to a launch", () => {
  it("does not claim a reused PID or that program's group", () => {
    const list = [proc(100, { start: "later" }), proc(101, { ppid: 100, pgid: 100 })]
    expect(findSurvivors(list, launch, none)).toEqual({ own: [], unverified: [] })
  })

  it("claims the main process, its group and its descendants", () => {
    const list = [
      proc(100, { start: "then" }),
      proc(101, { pgid: 100 }),
      proc(102, { ppid: 101 }),
      proc(103, { ppid: 102 }),
      proc(900),
    ]
    expect(pids(findSurvivors(list, launch, none).own)).toEqual([100, 101, 102, 103])
  })

  it("finds marked and previously seen processes that left the group", () => {
    const list = [proc(200, { marker: "mine" }), proc(300), proc(400, { marker: "other" }), proc(301, { start: "new" })]
    expect(pids(findSurvivors(list, launch, new Set(["300@now", "301@old"])).own)).toEqual([200, 300])
  })

  it("marks a leftover group it cannot identify as unverified, and never claims it", () => {
    const found = findSurvivors([proc(101, { pgid: 100 })], launch, none)
    expect([pids(found.own), pids(found.unverified)]).toEqual([[], [101]])
  })
})

describe("D6: stopping", () => {
  it("does not stop a different process that has the saved PID", async () => {
    const other = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" })
    try {
      const pid = other.pid!
      const real = await startTimeOf(pid)
      expect(real).not.toBeNull()
      const wrong: Launch = { launchId: "no-such-launch", pid, startTime: "Thu Jan 1 00:00:00 1970" }
      expect(await stopLaunch(wrong, 50, 1_000)).toBe("exited")
      expect(await isAlive(pid)).toBe(true)
      // With the right start time, the same call stops it.
      expect(await stopLaunch({ ...wrong, startTime: real }, 50, 2_000)).toBe("exited")
      expect(await isAlive(pid)).toBe(false)
    } finally {
      other.kill("SIGKILL")
    }
  })

  it("lists this test process, so the list can be trusted", async () => {
    expect((await listProcesses())?.some((p) => p.pid === process.pid)).toBe(true)
    expect(await checkLaunch({ launchId: "never-started", pid: null, startTime: null })).toBe("exited")
  })
})

describe("D2, D3: stopping a real team", () => {
  let world: World
  afterEach(() => world.cleanup())

  const running = async (behavior: object, options = {}) => {
    world = new World({ plan: plan([task("api")]), behavior: { api: { hang: true, ...behavior } } })
    await world.start(options)
    await world.begin()
    await world.untilTeam("the worker's turn", (t) => t.agents["w-api"]?.turn?.phase === "active")
  }
  const child = () => world.until("the child", () => world.log().find((e) => e.event === "child")?.data.pid as number)
  const agentPids = () => [...new Set(world.log().map((e) => e.pid))]

  it.each([
    // Closing input comes first, so this agent must ignore that too, or nothing needs forcing.
    ["ignores the stop signal", { ignoreSigterm: true, ignoreEof: true }],
    ["has a child that ignores it too", { ignoreSigterm: true, ignoreEof: true, child: "same-group" }],
    ["has a child in a new process group", { child: "new-group" }],
  ] as const)("shows stopped only after everything exits when an agent %s", async (_name, behavior) => {
    await running(behavior)
    const all = [...agentPids(), ...("child" in behavior ? [await child()] : [])]
    expect(all).toHaveLength("child" in behavior ? 3 : 2)
    await world.user({ _tag: "StopTeam" })
    await world.untilTeam("stopped", (t) => {
      if (t.status !== "stopped") expect(Object.values(t.agents).some((a) => a.process !== "stopped")).toBe(true)
      return t.status === "stopped"
    })
    for (const pid of all) expect([pid, await isAlive(pid)]).toEqual([pid, false])
  })

  it("D3: an agent that exits but leaves a child running is unknown, and cannot continue", async () => {
    await running({ child: "new-group", hang: true })
    const childPid = await child()
    const agent = (await world.team()).agents["w-api"]!
    process.kill(agent.pid!, "SIGKILL")
    const team = await world.untilTeam("unknown", (t) => t.agents["w-api"]?.process === "unknown")
    expect(team.agents["w-api"]?.detail).toContain("still running")
    expect((await world.user({ _tag: "ResumeTeam" })).body.rejected).toContain("not confirmed")
    expect((await world.user({ _tag: "RecheckAgent", agentId: "w-api" })).body.result).toEqual({ check: "alive" })
    // Checking alone never stops anything. Stopping the team does.
    expect(await isAlive(childPid)).toBe(true)
    await world.user({ _tag: "StopTeam" })
    await world.untilTeam("stopped", (t) => t.status === "stopped")
    expect(await isAlive(childPid)).toBe(false)
  })

  it("an agent that exits by itself is interrupted, and is not started again automatically", async () => {
    world = new World({ plan: plan([task("api")]), behavior: { api: { exitMidTurn: true } } })
    await world.start()
    await world.begin()
    await world.untilTeam("interrupted", (t) => t.agents["w-api"]?.process === "interrupted")
    await pause(500)
    const { events } = await world.read()
    expect(events.filter((e) => e._tag === "LaunchStarting" && e.agentId === "w-api")).toHaveLength(1)
  })

  it("D3: if processes cannot be listed, the agent never starts working or shows as stopped", async () => {
    world = new World({ plan: plan([task("api")]) })
    await world.start({ env: { M1_PS_PATH: "/nonexistent/ps" } })
    await world.user({ _tag: "CreateTeam", goal: "build", lead: "sim-a" })
    await world.untilTeam("unknown", (t) => t.agents.lead?.process === "unknown")
    expect((await world.user({ _tag: "ResumeTeam" })).body.rejected).toContain("not confirmed")
    await world.user({ _tag: "StopTeam" })
    await pause(1_000)
    const team = await world.team()
    expect([team.status, team.agents.lead?.process]).toEqual(["stopping", "unknown"])
    expect(world.log()).toEqual([])
  })

  // With System Integrity Protection on, as on users' Macs, `ps` cannot read a system program's
  // environment, so C3Code cannot see its launch marker. GitHub's macOS runners turn SIP off.
  const sip = /enabled/.test(spawnSync("/usr/bin/csrutil", ["status"], { encoding: "utf8" }).stdout ?? "")

  it.runIf(sip)("KNOWN GAP: cannot find a macOS system program that left both the group and its parent", async () => {
    await running({ child: "orphaned-system" })
    const childPid = await child()
    await world.user({ _tag: "StopTeam" })
    await world.untilTeam("stopped", (t) => t.status === "stopped")
    // This is why "stopped" only means that no running processes were found (ui-design.md
    // 4.3.1). If this fails, the limit may be gone, so update the docs. cleanup() stops it.
    expect(await isAlive(childPid)).toBe(true)
  })

  it.runIf(!sip)("with SIP off, finds and stops a system program that left the group and its parent", async () => {
    await running({ child: "orphaned-system" })
    const childPid = await child()
    await world.user({ _tag: "StopTeam" })
    await world.untilTeam("stopped", (t) => t.status === "stopped")
    expect(await isAlive(childPid)).toBe(false)
  })
})
