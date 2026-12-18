/**
 * O5-2: the mailbox. A message to act on starts a turn; one only recorded (a worker's progress
 * note) waits for the next one. A terminal agent is typed one line per batch and reads the
 * text with `c3code check`; what it read is never pointed to again, and nothing is lost or
 * pointed to twice across a restart. A reviewer's comments on files go to the worker whose
 * task covers them when it is sent back.
 */
import { rmSync } from "node:fs"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Team } from "@c3code/contracts"
import type { World } from "./harness.ts"
import { autoApprove, gitTask, makeRepo, startGitWorld, untilTeam, writes } from "./m6World.ts"
import { setup, type T } from "./o5World.ts"

vi.setConfig({ testTimeout: 120_000 })

const worker = (team: Team) => team.agents["w-api"]!
const pauseFor = (ms: number) => new Promise((done) => setTimeout(done, ms))
const leadTurns = (t: T) => t.w.log().filter((e) => e.role === "lead" && e.event === "turn").length
const pointers = (t: T) => t.input().split("You have ").length - 1

const working = async (t: T) => {
  await t.w.begin()
  await t.w.untilTeam("the worker to run", (team) => team.agents["w-api"]?.process === "running")
  await t.w.until("the program to start", () => t.cli().some((e) => e.event === "start"))
  await t.w.untilTeam("its first turn", (team) => team.agents["w-api"]?.turn?.phase === "active")
}

describe("O5-2: what starts a turn", () => {
  it("ten progress notes start no turn for the lead; the result starts one, which carries all eleven", async () => {
    const t = await setup()
    await working(t)
    await t.w.until("the lead's planning turns to end", async () => (await t.w.team()).agents.lead?.turn === null)
    const before = leadTurns(t)
    for (let i = 1; i <= 10; i++) {
      const noted = await t.run(`c3code progress "step ${i} of 10"`)
      expect(noted).toMatchObject({ status: 0, stdout: "Your note was recorded for the lead. Go on with your task.\n" })
    }
    await pauseFor(1_000)
    const noted = await t.w.team()
    const progress = noted.messages.filter((m) => m.to === "lead" && m.kind === "progress")
    expect(progress.map((m) => [m.delivery, (m.body as { text: string }).text])).toEqual(
      Array.from({ length: 10 }, (_, i) => ["queued", `step ${i + 1} of 10`]),
    )
    expect(leadTurns(t)).toBe(before)

    expect((await t.run(`c3code submit "done"`)).status).toBe(0)
    const told = await t.w.untilTeam("the lead's turn", (x) =>
      x.messages.some((m) => m.to === "lead" && m.kind === "result" && m.delivery === "delivered"),
    )
    expect(leadTurns(t)).toBe(before + 1)
    const turn = told.messages.find((m) => m.to === "lead" && m.kind === "result")!.turnId
    expect(told.messages.filter((m) => m.to === "lead" && m.turnId === turn).map((m) => m.kind)).toEqual([
      ...Array.from({ length: 10 }, () => "progress"),
      "result",
    ])
  })
})

describe("O5-2: a terminal agent's mailbox", () => {
  it("is pointed to once per batch, reads the text with c3code check, and is not pointed to what it read", async () => {
    const t = await setup()
    await working(t)
    // The first turn's text was on its command line, so there is nothing new to read.
    expect((await t.run("c3code check")).stdout).toMatch(/^No new messages\.\n/)
    for (const text of ["first note", "second note"])
      expect((await t.w.user({ _tag: "SendToAgent", agentId: "w-api", text })).status).toBe(200)
    await pauseFor(700)
    expect(pointers(t)).toBe(0)

    await t.hook("Stop")
    await t.w.until("the pointer", () => pointers(t) === 1)
    expect(t.input()).toContain("You have 2 new messages from C3Code (user). Run c3code check to read them")
    expect(t.input()).not.toContain("first note")
    await t.w.untilTeam("the pointer's turn", (x) => worker(x).turn?.phase === "active")
    const read = await t.run("c3code check")
    expect(read.stdout).toContain("New messages from C3Code (2). Act on them:")
    expect(read.stdout).toContain('1. [user] {"text":"first note"}')
    expect(read.stdout).toContain('2. [user] {"text":"second note"}')
    expect((await t.run("c3code check")).stdout).toMatch(/^No new messages\.\n/)

    // A message read before its pointer was typed is not pointed to.
    expect((await t.w.user({ _tag: "SendToAgent", agentId: "w-api", text: "third note" })).status).toBe(200)
    expect((await t.run("c3code check")).stdout).toContain('1. [user] {"text":"third note"}')
    // With its result in, ending the turn brings no reminder (O5-1) either.
    expect((await t.run(`c3code submit "done"`)).status).toBe(0)
    await t.hook("Stop")
    await t.w.untilTeam("the turn to end", (x) => worker(x).turn === null)
    await pauseFor(700)
    expect(pointers(t)).toBe(1)
    const team = await t.w.team()
    expect(team.messages.filter((m) => m.to === "w-api" && m.kind === "user").map((m) => [m.delivery, m.read])).toEqual(
      [
        ["delivered", true],
        ["delivered", true],
        ["delivered", true],
      ],
    )

    // The next batch gets its own line.
    expect((await t.w.user({ _tag: "SendToAgent", agentId: "w-api", text: "fourth note" })).status).toBe(200)
    await t.w.until("the second pointer", () => pointers(t) === 2)
    expect(t.input()).toContain("You have 1 new message from C3Code (user).")
  })

  it("a message waiting when the server restarts is pointed to once, and is still there to read", async () => {
    const t = await setup()
    await working(t)
    expect((await t.w.user({ _tag: "SendToAgent", agentId: "w-api", text: "before the restart" })).status).toBe(200)
    await t.w.killServer()
    // The turn ends while no server runs; the next one learns it from the hook's spool.
    await t.hook("Stop")
    await t.w.start(t.server)
    await t.w.untilTeam("the restart to be sorted out", (x) => x.status === "interrupted")
    expect((await t.w.user({ _tag: "ResumeTeam" })).status).toBe(200)
    await t.w.until("the pointer", () => t.input().includes("from C3Code (user)"))
    await t.w.untilTeam("the pointer's turn", (x) => worker(x).turn?.phase === "active")
    await pauseFor(1_000)
    expect(t.input().split("from C3Code (user)").length - 1).toBe(1)
    const read = await t.run("c3code check")
    expect(read.stdout).toContain('[user] {"text":"before the restart"}')
    expect(read.stdout.split("before the restart").length - 1).toBe(1)
  })
})

describe("O5-2: review comments", () => {
  const dirs: Array<string> = []
  let world: World | undefined
  const stops: Array<() => Promise<void>> = []
  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop()
    await world?.cleanup()
    world = undefined
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it("go to the lead with the review, and to a sent-back worker only for files in its scope", async () => {
    const comments = [
      { path: "src/api/a.txt", line: 2, text: "check the empty case" },
      { path: "src/web/a.txt", line: null, text: "rename this file" },
    ]
    const repo = makeRepo(dirs)
    world = await startGitWorld({
      repo,
      tasks: [gitTask("api"), gitTask("web")],
      reviewer: "sim-a",
      behavior: {
        api: {
          ...writes({ "src/api/a.txt": "by api\n" }),
          rework: [{ kind: "file", path: "src/api/a.txt", content: "again\n" }],
        },
        web: writes({ "src/web/a.txt": "by web\n" }),
        reviewer: { reviewComments: comments },
        lead: { reworkAfterReview: { taskId: "api", note: "see the review" } },
      },
    })
    const approver = autoApprove(world)
    stops.push(approver.stop)
    const sent = await untilTeam(world, "the rework", (x) =>
      x.messages.filter((m) => m.to === "w-api" && m.kind === "task").length === 2 ? x : null,
    )
    const review = sent.messages.find((m) => m.to === "lead" && m.kind === "review")!.body
    expect(review).toEqual({ verdict: "issues", summary: "reviewed the results", comments })
    const rework = sent.messages.filter((m) => m.to === "w-api" && m.kind === "task")[1]!.body as {
      rework: { review: { comments: unknown } }
    }
    expect(rework.rework.review.comments).toEqual([comments[0]])
  })
})
