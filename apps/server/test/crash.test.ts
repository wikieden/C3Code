/**
 * M5 pass criterion 7: the server is killed right after each kind of outbox intent is marked
 * started. After the restart the intent is not carried out again, and the team waits for
 * the user. R3: an intent that acted on a launch is "retired" (the restart ended the launch;
 * the state it left is what the user acts on). Simulated agents (sim/), the real server,
 * SQLite and git.
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"
import type { Intent } from "@c3code/contracts"
import { isAlive, pause, plan, World } from "./harness.ts"

let world: World
const repos: Array<string> = []
afterEach(async () => {
  await world.cleanup()
  for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const makeRepo = () => {
  const repo = mkdtempSync(join(tmpdir(), "c3-crash-repo-"))
  repos.push(repo)
  mkdirSync(join(repo, "src", "api"), { recursive: true })
  writeFileSync(join(repo, "src", "api", "a.txt"), "a\n")
  const git = (...args: Array<string>) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd: repo,
      env: { PATH: process.env.PATH ?? "", HOME: repo, GIT_CONFIG_NOSYSTEM: "1" },
    })
  git("init", "-q", "-b", "main")
  git("add", ".")
  git("commit", "-q", "-m", "start")
  return repo
}

const apiTask = {
  taskId: "api",
  goal: "goal of api",
  scope: ["src/api"],
  doneWhen: "api works",
  provider: "sim-b",
} as const

/** The outbox as saved, read beside the running server. */
const outbox = () => {
  const db = new DatabaseSync(world.dbPath, { readOnly: true })
  try {
    return (
      db.prepare("SELECT payload, status FROM outbox ORDER BY id").all() as Array<{ payload: string; status: string }>
    ).map((row) => ({ intent: JSON.parse(row.payload) as Intent, status: row.status }))
  } finally {
    db.close()
  }
}

const events = async (tag: string, agentId?: string) =>
  (await world.read()).events.filter(
    (e) => e._tag === tag && (agentId === undefined || ("agentId" in e && e.agentId === agentId)),
  ).length

/** After the restart nothing happens by itself: no events, no turns, no answers. */
const expectNothingAutomatic = async () => {
  const before = (await world.read()).events.length
  const log = world.log().length
  await pause(800)
  expect((await world.read()).events.length).toBe(before)
  expect(world.log().filter((e) => e.event === "turn" || e.event === "approval").length).toBe(
    world
      .log()
      .slice(0, log)
      .filter((e) => e.event === "turn" || e.event === "approval").length,
  )
}

/** Starts with the crash point set, waits for the kill, and starts again without it. */
const crashAt = async (
  intent: Intent["_tag"],
  drive: () => Promise<unknown>,
  options: { readonly hang?: boolean; readonly work?: boolean; readonly redone?: boolean } = {},
) => {
  const repo = makeRepo()
  world = new World({
    plan: plan([apiTask]),
    behavior: {
      api: {
        // It outlives the killed server's pipe, as an agent that ignores end of input does.
        ...(options.hang === true ? { hang: true, ignoreEof: true } : {}),
        ...(options.work === true ? { work: [{ kind: "command", command: "touch src/api/maybe.txt" }] } : {}),
      },
    },
  })
  const settings = { access: "worker-tools", repo } as const
  await world.start({ ...settings, crashAt: `intent:${intent}:worker` })
  await drive().catch(() => null)
  expect(await world.serverExit()).toBe("SIGKILL")
  const started = outbox().filter((e) => e.status === "started")
  expect(started.map((e) => e.intent._tag)).toEqual([intent])
  await world.start(settings)
  const after = outbox()
  if (options.redone === true) {
    // M6 decision 9: a Git step is carried out again, never left uncertain.
    expect(after.filter((e) => e.status === "uncertain")).toEqual([])
  } else {
    // R3: the one that had begun acted on a launch the restart ended. It is retired, never
    // begun again, and the state it left is what the user acts on (no card of its own).
    expect(after.filter((e) => e.status === "retired").map((e) => e.intent)).toEqual(started.map((e) => e.intent))
    expect(after.filter((e) => e.status === "uncertain")).toEqual([])
  }
  // A redone step may be running again already.
  if (options.redone !== true) expect(after.filter((e) => e.status === "started")).toEqual([])
  const team = await world.team()
  expect(team.effects).toEqual([])
  return { team }
}

const pendingApproval = () =>
  world
    .untilTeam("a waiting request", (t) => t.approvals.some((a) => a.state === "pending"))
    .then((t) => t.approvals.find((a) => a.state === "pending")!)

describe("criterion 7: a crash after an intent has begun", () => {
  it("StartLaunch: the worker is not started, before or after the restart", async () => {
    const { team } = await crashAt("StartLaunch", () => world.begin())
    expect(team.status).toBe("interrupted")
    await expectNothingAutomatic()
    expect(await events("LaunchStarting", "w-api")).toBe(0)
  })

  it("SendTurn: the worker's first turn is not sent again", async () => {
    const { team } = await crashAt("SendTurn", () => world.begin())
    expect(team.status).toBe("interrupted")
    await expectNothingAutomatic()
    expect(await events("TurnSending", "w-api")).toBe(0)
    expect(world.log().filter((e) => e.role === "worker" && e.event === "turn")).toEqual([])
  })

  it("AnswerApproval: the approval is uncertain, and the answer is never sent", async () => {
    const { team } = await crashAt(
      "AnswerApproval",
      async () => {
        await world.begin()
        const request = await pendingApproval()
        await world.user({ _tag: "DecideApproval", approvalId: request.id, approve: true, note: null })
      },
      { work: true },
    )
    expect(team.approvals.map((a) => a.state)).toEqual(["uncertain"])
    await expectNothingAutomatic()
    expect(world.log().filter((e) => e.role === "worker" && e.event === "approval")).toEqual([])
  })

  it("StopLaunch: the worker is not stopped again by itself; the user's check stops it", async () => {
    const { team } = await crashAt(
      "StopLaunch",
      async () => {
        await world.begin()
        await world.untilTeam("the worker's turn", (t) => t.agents["w-api"]?.turn?.phase === "active")
        await world.user({ _tag: "StopTeam" })
      },
      { hang: true },
    )
    const pid = team.agents["w-api"]!.pid!
    await expectNothingAutomatic()
    // Its stop had begun but was never carried out, and is not repeated: it still runs.
    expect(await isAlive(pid)).toBe(true)
    expect([team.status, team.agents["w-api"]!.process]).toEqual(["stopping", "unknown"])
    // The user checks it again; while the team is stopping, that stops it.
    expect((await world.user({ _tag: "RecheckAgent", agentId: "w-api" })).body.result).toEqual({ check: "exited" })
    await world.untilTeam("the stop", (t) => t.status === "stopped")
    expect(await isAlive(pid)).toBe(false)
  })

  // M6 decision 9: recording a delivery reads the worktree again and writes only C3Code's
  // own ref, so it is carried out again after a crash (it was "uncertain" in M5; PORTING.md).
  it("CheckScope: recording the delivery is carried out again after the restart", async () => {
    const { team } = await crashAt("CheckScope", () => world.begin(), { redone: true })
    expect(team.results.api).toBeDefined()
    const recorded = await world.untilTeam("the record", (t) => t.git?.tasks.api?.record != null)
    expect(recorded.git!.tasks.api!.record!.attempt).toBe(0)
    expect(await events("TaskRecorded")).toBe(1)
  })
})
