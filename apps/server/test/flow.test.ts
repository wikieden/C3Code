import { afterEach, describe, expect, it } from "vitest"
import type { LogEntry } from "../sim/script.ts"
import { pause, plan, task, World } from "./harness.ts"

let world: World
afterEach(() => world.cleanup())

const kinds = (entry: LogEntry) => (entry.data as ReadonlyArray<{ kind: string }>).map((m) => m.kind)
const turnsOf = (launchId: string) => world.log().filter((e) => e.launchId === launchId && e.event === "turn")
const leadLaunch = () => world.log().find((e) => e.role === "lead")!.launchId

/** Each agent's calls must all happen inside one of its turns. */
const expectNoCallsBetweenTurns = () => {
  const active = new Map<string, string>()
  for (const entry of world.log()) {
    if (entry.event === "turn") active.set(entry.launchId, entry.turnId!)
    if (entry.event === "turn-end") active.delete(entry.launchId)
    if (entry.event === "call") expect(entry.turnId).toBe(active.get(entry.launchId) ?? "a turn")
  }
}

describe("A: plan, tasks and results", () => {
  it("A1: starts no worker before the user approves the plan", async () => {
    world = new World({ plan: plan([task("api")]), assignEarly: true })
    await world.start()
    await world.user({ _tag: "CreateTeam", goal: "build", lead: "sim-a" })
    const team = await world.untilTeam("the plan", (t) => t.pending !== null)
    // Enough time for a worker to start, if the rule did not work.
    await pause(600)
    expect(Object.keys((await world.team()).agents)).toEqual(["lead"])
    expect(new Set(world.log().map((e) => e.role))).toEqual(new Set(["lead"]))
    // Both attempts: before proposing the plan, and while it waits for approval.
    const early = world.log().filter((e) => e.event === "result" && e.data.name === "assign_task")
    expect(early.map((e) => String(e.data.error).includes("not approved"))).toEqual([true, true])

    await world.user({ _tag: "DecidePlan", version: team.pending!.version, approve: true, note: null })
    await world.untilTeam("the result", (t) => t.results.api !== undefined)
  })

  it.each([
    ["sim-a", "sim-b"],
    ["sim-b", "sim-a"],
  ] as const)("A2, B1, B2: %s leads %s from plan to review without polling", async (leadBy, workBy) => {
    world = new World({ plan: plan([task("api", workBy), task("ui", workBy)], workBy) })
    await world.start()
    expect((await world.begin(leadBy)).status).toBe(200)
    const team = await world.untilTeam("the review", (t) => t.review !== null)
    expect(team.results).toEqual({ api: "api done", ui: "ui done" })
    await world.until("the lead to be told about the review", () =>
      turnsOf(leadLaunch()).some((e) => kinds(e).includes("review")),
    )

    expectNoCallsBetweenTurns()
    expect(
      world
        .calls()
        .filter((e) => e.role === "lead")
        .map((e) => e.data.name),
    ).toEqual(["propose_plan", "assign_task", "assign_task", "start_review"])
    const tools = world.log().find((e) => e.role === "lead" && e.event === "ready")?.data as ReadonlyArray<string>
    // M6 adds request_rework and propose_resolution.
    expect(tools).toEqual([
      "answer_question",
      "ask_user",
      "assign_task",
      "propose_plan",
      "propose_resolution",
      "request_rework",
      "start_review",
    ])
  })

  it("A4: gives a worker only its own task", async () => {
    world = new World({ plan: plan([task("api"), task("ui")]) })
    await world.start()
    await world.begin()
    await world.untilTeam("both results", (t) => Object.keys(t.results).length === 2)
    for (const [mine, other] of [
      ["api", "ui"],
      ["ui", "api"],
    ] as const) {
      const turn = world.log().find((e) => e.event === "turn" && e.data[0].body.taskId === mine && e.role === "worker")
      expect(turn?.data).toEqual([{ id: expect.any(String), kind: "task", body: task(mine) }])
      const received = JSON.stringify(turnsOf(turn!.launchId))
      expect(received).not.toContain("build the thing")
      expect(received).not.toContain(`goal of ${other}`)
    }
  })

  it("A3: a rejected plan starts nothing, and the lead is told why", async () => {
    world = new World({ plan: plan([task("api")]) })
    await world.start()
    await world.user({ _tag: "CreateTeam", goal: "build", lead: "sim-b" })
    const { pending } = await world.untilTeam("the plan", (t) => t.pending !== null)
    await world.user({ _tag: "DecidePlan", version: pending!.version, approve: false, note: "too big" })
    await world.until("the lead to be told", () =>
      turnsOf(leadLaunch()).some(
        (e) => kinds(e).includes("plan-rejected") && JSON.stringify(e.data).includes("too big"),
      ),
    )
    const team = await world.team()
    expect([team.approved, Object.keys(team.agents)]).toEqual([null, ["lead"]])
  })
})

describe("B: the server starts each turn", () => {
  it("B1: starts a turn for each question and answer, with no calls in between", async () => {
    world = new World({
      plan: plan([task("api")]),
      behavior: { api: { ask: "tabs or spaces?" } },
      answers: { api: "spaces" },
    })
    await world.start()
    await world.begin()
    const team = await world.untilTeam("the result", (t) => t.results.api !== undefined)
    expect(team.results.api).toBe("api done using lead's answer: spaces")
    expectNoCallsBetweenTurns()
    // One worker, with one turn for its task and one for the answer.
    const worker = world.log().filter((e) => e.role === "worker" && e.event === "turn")
    expect(worker.map(kinds)).toEqual([["task"], ["answer"]])
  })

  it("B4: sends each user answer to the right worker and to the lead, even out of order", async () => {
    world = new World({
      plan: plan([task("api"), task("ui"), task("docs")]),
      behavior: { api: { ask: "api question" }, ui: { ask: "ui question" }, docs: { ask: "docs question" } },
      answers: { docs: "lead knows this" },
    })
    await world.start()
    await world.begin("sim-b")
    const team = await world.untilTeam(
      "two questions for the user",
      (t) => t.questions.filter((q) => q.status === "user").length === 2,
    )
    const ui = team.questions.find((q) => q.agentId === "w-ui")!
    const api = team.questions.find((q) => q.agentId === "w-api")!
    const answer = (questionId: string, text: string) => world.user({ _tag: "AnswerUserQuestion", questionId, text })
    expect((await Promise.all([answer(ui.id, "for ui"), answer(api.id, "for api")])).map((r) => r.status)).toEqual([
      200, 200,
    ])
    // An answered question cannot be answered again.
    expect((await answer(ui.id, "changed my mind")).status).toBe(409)

    const done = await world.untilTeam("all results", (t) => Object.keys(t.results).length === 3)
    expect(done.results).toEqual({
      api: "api done using user's answer: for api",
      ui: "ui done using user's answer: for ui",
      docs: "docs done using lead's answer: lead knows this",
    })
    const toLead = done.messages.filter((m) => m.to === "lead" && m.kind === "answer")
    expect(toLead.map((m) => (m.body as { text: string }).text).toSorted()).toEqual(["for api", "for ui"])
  })

  it("B3: queues messages while the lead works, then sends each once and in order", async () => {
    world = new World({ plan: plan([task("api")]), behavior: { lead: { delayMs: 500 } } })
    await world.start()
    await world.user({ _tag: "CreateTeam", goal: "build", lead: "sim-a" })
    await world.untilTeam("the lead's first turn", (t) => t.agents.lead?.turn?.phase === "active")
    for (const text of ["one", "two", "three"]) await world.user({ _tag: "SendToLead", text })
    const during = await world.team()
    expect(during.messages.slice(1).map((m) => m.delivery)).toEqual(["queued", "queued", "queued"])
    expect(turnsOf(leadLaunch())).toHaveLength(1)

    await world.untilTeam("delivery", (t) => t.messages.every((m) => m.delivery === "delivered"))
    await world.untilTeam("the lead to finish", (t) => t.agents.lead?.turn === null)
    const ids = turnsOf(leadLaunch()).flatMap((e) => (e.data as ReadonlyArray<{ id: string }>).map((m) => m.id))
    expect(ids).toEqual(["m1", "m2", "m3", "m4"])
    // Turns never overlap.
    const order = world.log().filter((e) => e.event === "turn" || e.event === "turn-end")
    expect(order.map((e) => e.event)).toEqual(order.map((_, i) => (i % 2 === 0 ? "turn" : "turn-end")))
  })
})

it("D1: agents that send every call twice at once still do everything only once", async () => {
  world = new World({
    plan: plan([task("api"), task("ui")], "sim-a"),
    behavior: {
      lead: { duplicateCalls: true },
      api: { duplicateCalls: true, ask: "which?" },
      ui: { duplicateCalls: true },
      reviewer: { duplicateCalls: true },
    },
    answers: { api: "this one" },
  })
  await world.start()
  await world.begin()
  await world.untilTeam("the review", (t) => t.review !== null)
  const { events } = await world.read()
  const count = (tag: string) => events.filter((e) => e._tag === tag).length
  expect({
    plans: count("PlanProposed"),
    agents: count("AgentRequested"),
    launches: count("LaunchStarting"),
    questions: count("QuestionAsked"),
    answers: count("QuestionAnswered"),
    results: count("ResultSubmitted"),
    reviews: count("ReviewSubmitted"),
  }).toEqual({ plans: 1, agents: 4, launches: 4, questions: 1, answers: 1, results: 2, reviews: 1 })
  expect(new Set(world.log().map((e) => e.pid)).size).toBe(4)
  // Both copies of every call succeeded.
  expect(world.log().filter((e) => e.event === "result" && e.data.error !== undefined)).toEqual([])
})
