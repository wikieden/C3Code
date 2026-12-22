/**
 * M6 pass criteria 5, 6, 7, 8 and 10 (plan 2.4 to 2.8): out of scope, the ACP exit check,
 * conflicts, review and rework, and saving. Simulated agents, real git.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Actor, Command } from "@c3code/contracts"
import type { Behavior } from "../sim/script.ts"
import { decide } from "@c3code/core"
import { REVIEWER_READS_ONLY } from "@c3code/core/decide"
import { capabilitiesOf } from "../src/runtime/providers/index.ts"
import { pause, type World } from "./harness.ts"
import {
  autoApprove,
  cooperative,
  fakePs,
  filesAt,
  getChanges,
  gitIn,
  gitTask,
  makeRepo,
  startGitWorld,
  untilTeam,
  writes,
} from "./m6World.ts"

// Each runs a whole team with real git; reviews and reworks take a while.
vi.setConfig({ testTimeout: 120_000 })

let world: World | undefined
const dirs: Array<string> = []
const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  await world?.cleanup()
  world = undefined
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const approving = (w: World) => {
  const approver = autoApprove(w)
  stops.push(approver.stop)
  return approver
}

/** A request with an agent's token to the user's API: never accepted. */
const asAgent = async (w: World, command: unknown) => {
  const token = w.tokens()[0]!
  const response = await fetch(w.url("/user/command"), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ teamId: "team", requestId: "from-an-agent", command }),
  })
  return response.status
}

/** The worker's launch ended, as C3Code ends it after each delivery (decision 2). */
const ended = (t: { readonly agents: Readonly<Record<string, { readonly process: string }>> }) =>
  ["stopped", "finished"].includes(t.agents["w-api"]?.process ?? "")

const merged = (w: World) => untilTeam(w, "the merged result", (t) => t.git?.merge.commit ?? null)

it("a new file made before a stop still counts as the worker's when it goes on", async () => {
  const repo = makeRepo(dirs)
  const work = [
    { kind: "silent", path: "src/api/new.txt", content: "made before the stop\n" },
    { kind: "command", command: "true" },
  ] as const
  world = await startGitWorld({ repo, tasks: [gitTask("api")], behavior: { api: { work } } })
  await untilTeam(world, "the request", (t) => t.approvals.some((a) => a.state === "pending"))
  await world.user({ _tag: "StopTeam" })
  await untilTeam(world, "the stop", (t) => t.status === "stopped")
  await world.user({ _tag: "ResumeTeam" })
  const record = await untilTeam(world, "the record", (t) => t.git?.tasks.api?.record ?? null)
  expect(record.changed).toEqual(["src/api/new.txt"])
})

describe("M6 criterion 5: files outside the scope", () => {
  it("lists them and merges only after the user accepts them; an agent cannot accept them", async () => {
    const repo = makeRepo(dirs)
    world = await startGitWorld({
      repo,
      tasks: [gitTask("api")],
      behavior: { api: writes({ "src/api/a.txt": "by api\n", "docs/out.txt": "outside\n" }) },
    })
    approving(world)
    const record = await untilTeam(world, "the record", (t) => t.git?.tasks.api?.record ?? null)
    expect(record.outside).toEqual(["docs/out.txt"])
    await pause(1_000)
    expect((await world.team()).git!.merge.commit).toBeNull()

    expect(await asAgent(world, { _tag: "AcceptOutOfScope", taskId: "api" })).toBe(401)
    expect(world.calls().some((c) => /accept/i.test(c.data.name))).toBe(false)
    expect((await world.user({ _tag: "AcceptOutOfScope", taskId: "api" })).status).toBe(200)
    const commit = await merged(world)
    expect(filesAt(repo, commit)).toMatchObject({ "docs/out.txt": "outside", "src/api/a.txt": "by api" })
  })

  it("asking for rework instead counts as one of the team's reworks", async () => {
    const repo = makeRepo(dirs)
    world = await startGitWorld({
      repo,
      tasks: [gitTask("api")],
      behavior: {
        api: {
          ...writes({ "docs/out.txt": "outside\n" }),
          rework: [{ kind: "file", path: "src/api/a.txt", content: "reworked\n" }],
        },
      },
    })
    approving(world)
    await untilTeam(world, "the record", (t) => t.git?.tasks.api?.record ?? null)
    const asked = await world.user({ _tag: "ReworkTask", taskId: "api", note: "stay inside src/api" })
    expect(asked.status).toBe(200)
    const again = await untilTeam(world, "the second record", (t) =>
      t.git?.tasks.api?.record?.attempt === 1 ? t : null,
    )
    expect(again.git!.reworks).toBe(1)
    const reworked = world.log().filter((e) => e.role === "worker" && e.event === "turn")
    expect(JSON.stringify(reworked.at(-1)?.data)).toContain("stay inside src/api")
    // The goal may still ask for what the user sent back, so the worker is told which one wins.
    const sent = again.messages.findLast((m) => m.to === "w-api" && m.kind === "task")!
    expect(sent.body).toMatchObject({
      rework: { instructions: expect.stringMatching(/The user sent it back.*note wins/) },
    })
    // M8: the lead is told that the user sent the task back, and why.
    expect(again.messages.filter((m) => m.to === "lead" && m.kind === "rework").map((m) => m.body)).toEqual([
      { taskId: "api", by: "user", note: "stay inside src/api", number: 1, conflict: false },
    ])
  })

  it("the reviewer gets the results as they are when it starts, not when the lead asked (M8 run 5)", async () => {
    const repo = makeRepo(dirs)
    world = await startGitWorld({
      repo,
      tasks: [gitTask("api")],
      reviewer: "sim-a",
      behavior: {
        api: {
          ...writes({ "docs/out.txt": "outside\n" }, { ask: "is docs/out.txt wanted?" }),
          rework: [
            { kind: "command", command: "rm docs/out.txt" },
            { kind: "file", path: "src/api/a.txt", content: "reworked\n" },
          ],
        },
      },
    })
    approving(world)
    const question = await untilTeam(world, "the question", (t) => t.questions.find((q) => q.status === "user") ?? null)
    await world.user({ _tag: "AnswerUserQuestion", questionId: question.id, text: "try it" })
    // The lead asks for the review as soon as the first result is in, before the user decides.
    await untilTeam(world, "the review request", (t) =>
      t.messages.some((m) => m.to === "reviewer" && m.kind === "review-request") ? t : null,
    )
    await untilTeam(world, "the record", (t) => t.git?.tasks.api?.record ?? null)
    expect((await world.user({ _tag: "ReworkTask", taskId: "api", note: "stay inside src/api" })).status).toBe(200)
    // The simulated worker asks in every session, so also in its rework.
    const second = await untilTeam(world, "the second question", (t) =>
      t.questions.length === 2 ? (t.questions.find((q) => q.status === "user") ?? null) : null,
    )
    await world.user({ _tag: "AnswerUserQuestion", questionId: second.id, text: "no" })
    const reviewed = await untilTeam(world, "the review", (t) => (t.git?.review?.status === "current" ? t : null))
    expect(reviewed.results).toEqual({ api: "api done using user's answer: no" })
    const requests = reviewed.messages.filter((m) => m.to === "reviewer" && m.kind === "review-request")
    // It is also told what the user decided, so it does not report that as an issue (2026-12-22).
    expect(requests.map((m) => [m.delivery, m.body])).toEqual([
      [
        "delivered",
        {
          goal: reviewed.goal,
          results: { api: "api done using user's answer: no" },
          decisions: [
            { taskId: "api", question: question.escalation, answer: "try it" },
            { taskId: "api", sentBack: "stay inside src/api" },
            { taskId: "api", question: second.escalation, answer: "no" },
          ],
          decisionsNote: expect.stringMatching(/work that follows them is not an issue/),
        },
      ],
    ])
    // The rework itself carries the earlier answer, and its own note only once.
    const sent = reviewed.messages.findLast((m) => m.to === "w-api" && m.kind === "task")!
    expect(sent.body).toMatchObject({
      decisions: [{ taskId: "api", question: question.escalation, answer: "try it" }],
      decisionsNote: expect.stringMatching(/Do not ask again/),
      rework: { note: "stay inside src/api" },
    })
  })
})

describe("M6 criterion 6: the exit check for a CLI that only cooperates", () => {
  it("lists files changed without a matching approval, with the approved commands, and waits for the user", async () => {
    const repo = makeRepo(dirs)
    world = await startGitWorld({
      repo,
      tasks: [gitTask("api")],
      capabilityOverrides: cooperative(),
      behavior: {
        api: {
          work: [
            { kind: "file", path: "src/api/asked.txt", content: "asked\n" },
            { kind: "silent", path: "src/api/quiet.txt", content: "not asked\n" },
            { kind: "command", command: "echo made > src/api/by-command.txt" },
          ],
        },
      },
    })
    approving(world)
    const record = await untilTeam(world, "the record", (t) => t.git?.tasks.api?.record ?? null)
    // Decision 4: a file an approved command wrote is still listed; the command is shown with it.
    expect(record.unapproved).toEqual({
      files: ["src/api/by-command.txt", "src/api/quiet.txt"],
      tools: [],
      commands: ["echo made > src/api/by-command.txt"],
    })
    await pause(1_000)
    expect((await world.team()).git!.merge.commit).toBeNull()
    expect(await asAgent(world, { _tag: "ConfirmUnapproved", taskId: "api" })).toBe(401)
    expect((await world.user({ _tag: "ConfirmUnapproved", taskId: "api" })).status).toBe(200)
    const commit = await merged(world)
    expect(Object.keys(filesAt(repo, commit))).toEqual(
      expect.arrayContaining(["src/api/asked.txt", "src/api/quiet.txt", "src/api/by-command.txt"]),
    )
  })

  it("a CLI that declares full gating gets no such step", async () => {
    const repo = makeRepo(dirs)
    world = await startGitWorld({
      repo,
      tasks: [gitTask("api")],
      behavior: { api: { work: [{ kind: "silent", path: "src/api/quiet.txt", content: "x\n" }] } },
    })
    const record = await untilTeam(world, "the record", (t) => t.git?.tasks.api?.record ?? null)
    expect(record.unapproved).toBeNull()
    await merged(world)
  })

  it("checks processes first: when they cannot be checked, the task cannot be confirmed and no files are compared", async () => {
    const repo = makeRepo(dirs)
    const ps = fakePs(dirs.at(-1)!)
    world = await startGitWorld({
      repo,
      tasks: [gitTask("api")],
      capabilityOverrides: cooperative(),
      env: { M1_PS_PATH: ps.path },
      behavior: { api: { work: [{ kind: "silent", path: "src/api/quiet.txt", content: "x\n" }], delayMs: 1_500 } },
    })
    await untilTeam(world, "the worker", (t) => (t.agents["w-api"]?.process === "running" ? t : null))
    ps.fail()
    const team = await untilTeam(world, "the worker's end", (t) =>
      t.agents["w-api"]?.process === "unknown" ? t : null,
    )
    ps.normal()
    await pause(1_000)
    const after = await world.team()
    expect(team.git!.tasks.api?.record ?? null).toBeNull()
    expect(after.git!.tasks.api?.record ?? null).toBeNull()
    expect(after.git!.merge.commit).toBeNull()
  })
})

const conflicting = async (leaveMarkers: Behavior["leaveMarkers"] = false) => {
  const repo = makeRepo(dirs)
  world = await startGitWorld({
    repo,
    tasks: [gitTask("api", "sim-b", ["src"]), gitTask("web", "sim-b", ["src"])],
    behavior: {
      lead: { proposeResolution: "Keep both lines." },
      api: { ...writes({ "src/shared.txt": "one\nAPI\nthree\n" }), rework: [], leaveMarkers },
      web: { ...writes({ "src/shared.txt": "one\nWEB\nthree\n" }), rework: [], leaveMarkers },
    },
  })
  approving(world)
  const team = await untilTeam(world, "the conflict and the lead's proposal", (t) =>
    t.git?.merge.conflict?.proposal != null ? t : null,
  )
  return { repo, team, conflict: team.git!.merge.conflict! }
}

describe("M6 criterion 7: conflicts", () => {
  it("stops the merge, keeps both commits, shows three versions, and does nothing until the user decides", async () => {
    const { repo, team, conflict } = await conflicting()
    expect(conflict.files).toEqual(["src/shared.txt"])
    expect(conflict.proposal).toBe("Keep both lines.")
    const first = team.git!.merge.entries[0]!
    expect(team.git!.merge.commit).toBe(first.result)
    expect(gitIn(repo, "rev-parse", "refs/c3code/team/merge")).toBe(first.result)
    for (const taskId of ["api", "web"]) {
      expect(gitIn(repo, "rev-parse", `refs/c3code/team/tasks/${taskId}`)).toBe(team.git!.tasks[taskId]!.record!.commit)
    }
    const changes = await getChanges(world!)
    expect(changes.conflict).toEqual([
      {
        path: "src/shared.txt",
        base: { text: "one\ntwo\nthree\n", truncated: false, binary: false },
        ours: { text: expect.stringMatching(/^one\n(API|WEB)\nthree\n$/), truncated: false, binary: false },
        theirs: { text: expect.stringMatching(/^one\n(API|WEB)\nthree\n$/), truncated: false, binary: false },
      },
    ])
    await pause(1_500)
    const later = await world!.team()
    expect([later.git!.merge.conflict?.by, later.git!.reworks, later.git!.merge.commit]).toEqual([
      null,
      0,
      first.result,
    ])
  })

  it("the task's worker resolves it as a rework when the user chooses that", async () => {
    const { repo } = await conflicting()
    expect((await world!.user({ _tag: "ResolveConflict", by: "agent" })).status).toBe(200)
    const team = await untilTeam(world!, "the merged result", (t) =>
      t.git?.merge.conflict === null && t.git.merge.entries.length === 2 ? t : null,
    )
    expect(team.git!.reworks).toBe(1)
    const shared = filesAt(repo, team.git!.merge.commit!)["src/shared.txt"]!
    expect(shared).toContain("API")
    expect(shared).toContain("WEB")
    expect(shared).not.toMatch(/^(<{7}|={7}|>{7})/m)
  })

  it("the user resolves it in C3Code's worktree; a file left with markers is refused", async () => {
    const { repo } = await conflicting()
    expect((await world!.user({ _tag: "ResolveConflict", by: "user" })).status).toBe(200)
    const opened = await untilTeam(world!, "the conflict worktree", (t) => t.git?.merge.conflict?.path ?? null)
    const file = join(opened, "src", "shared.txt")
    expect(readFileSync(file, "utf8")).toMatch(/^<{7} /m)
    expect((await world!.user({ _tag: "MarkResolved" })).status).toBe(200)
    const refused = await untilTeam(world!, "the refusal", (t) =>
      (t.git?.merge.conflict?.markers.length ?? 0) > 0 ? t : null,
    )
    expect(refused.git!.merge.conflict!.markers).toEqual(["src/shared.txt"])
    writeFileSync(file, "one\nAPI and WEB\nthree\n")
    expect((await world!.user({ _tag: "MarkResolved" })).status).toBe(200)
    const team = await untilTeam(world!, "the merged result", (t) =>
      t.git?.merge.conflict === null && t.git.merge.entries.length === 2 ? t : null,
    )
    expect(filesAt(repo, team.git!.merge.commit!)["src/shared.txt"]).toBe("one\nAPI and WEB\nthree")
    expect(team.git!.reworks).toBe(0)
  })
})

/** Why each refused result was refused. */
const refusals = () =>
  world!
    .log()
    .filter((e) => e.event === "result" && e.data.name === "submit_result" && e.data.error !== undefined)
    .map((e) => JSON.stringify(e.data.error))

describe("O8: a conflict rework handed back with conflict markers", () => {
  it("opens the conflict again and tells the lead; with no rework left, the user resolves it", async () => {
    const { repo, conflict } = await conflicting(true)
    const { taskId } = conflict
    const again = async (attempt: number) => {
      expect((await world!.user({ _tag: "ResolveConflict", by: "agent" })).status).toBe(200)
      return untilTeam(world!, `attempt ${attempt} to come back`, (t) =>
        t.git?.merge.conflict?.unresolvedIn === attempt && t.git.merge.conflict.proposal !== null ? t : null,
      )
    }
    const first = await again(1)
    expect(first.git!.merge.conflict).toMatchObject({ taskId, files: ["src/shared.txt"], by: null })
    expect(first.git!.merge.entries).toHaveLength(1)
    expect(refusals()).toHaveLength(2)
    const told = first.messages.filter((m) => m.to === "lead" && m.kind === "conflict")
    expect(told.map((m) => m.body)).toMatchObject([{ taskId }, { taskId, unresolved: true, reworksLeft: 1 }])

    const second = await again(2)
    // The first rework had nothing before it; the second tells what the user decided then.
    const sent = second.messages.filter((m) => m.to === `w-${taskId}` && m.kind === "task").map((m) => m.body)
    expect(sent).toHaveLength(3)
    for (const body of sent.slice(0, 2)) expect(body).not.toHaveProperty("decisions")
    expect(sent[2]).toMatchObject({ decisions: [{ taskId, sentBack: "Keep both lines." }] })
    const third = await world!.user({ _tag: "ResolveConflict", by: "agent" })
    expect(third.body.rejected).toMatch(/2 reworks/)
    expect((await world!.user({ _tag: "ResolveConflict", by: "user" })).status).toBe(200)
    const opened = await untilTeam(world!, "the conflict worktree", (t) => t.git?.merge.conflict?.path ?? null)
    const file = join(opened, "src", "shared.txt")
    expect(readFileSync(file, "utf8")).toMatch(/^<{7} /m)
    writeFileSync(file, "one\nAPI and WEB\nthree\n")
    expect((await world!.user({ _tag: "MarkResolved" })).status).toBe(200)
    const team = await untilTeam(world!, "the merged result", (t) =>
      t.git?.merge.conflict === null && t.git.merge.entries.length === 2 ? t : null,
    )
    expect(filesAt(repo, team.git!.merge.commit!)["src/shared.txt"]).toBe("one\nAPI and WEB\nthree")
  }, 60_000)

  it("is refused at once, twice, before it is taken; a worker that then resolves it uses one rework", async () => {
    const { repo, conflict } = await conflicting("once")
    expect((await world!.user({ _tag: "ResolveConflict", by: "agent" })).status).toBe(200)
    const team = await untilTeam(world!, "the merged result", (t) =>
      t.git?.merge.conflict === null && t.git.merge.entries.length === 2 ? t : null,
    )
    expect(team.git!.reworks).toBe(1)
    expect(filesAt(repo, team.git!.merge.commit!)["src/shared.txt"]).not.toMatch(/^(<{7}|={7}|>{7})/m)
    const refused = refusals()
    expect(refused).toHaveLength(1)
    expect(refused[0]).toContain("still have conflict markers")
    expect(refused[0]).toContain("src/shared.txt")
    // The worker is told what to do, and that the user's choice wins over the task's goal.
    const sent = team.messages.findLast((m) => m.to === `w-${conflict.taskId}` && m.kind === "task")!
    expect(sent.body).toMatchObject({
      rework: {
        conflictFiles: ["src/shared.txt"],
        instructions: expect.stringMatching(/remove every marker line.*note wins/s),
      },
    })
  })

  it("a worker in a chat that gives up after the refusal is reminded once, then the lead and the user are told", async () => {
    await conflicting("give-up")
    expect((await world!.user({ _tag: "ResolveConflict", by: "agent" })).status).toBe(200)
    const told = await untilTeam(world!, "the lead to be told", (t) =>
      t.messages.some((m) => m.to === "lead" && m.kind === "no-result") ? t : null,
    )
    const reminders = told.messages.filter((m) => m.kind === "reminder")
    expect(reminders).toHaveLength(1)
    expect(JSON.stringify(reminders[0]!.body)).toContain("submit_result")
    expect(told.git!.reworks).toBe(1)
  })

  it("an ordinary rework of that task is a conflict rework, and only the user may ask for it", async () => {
    const { conflict } = await conflicting(true)
    const team = await world!.team()
    const ask = (actor: Actor, command: Command) => decide(team, actor, command, { capabilities: capabilitiesOf() })
    const { taskId } = conflict
    const launchId = team.agents.lead!.launchId!
    expect(
      ask({ _tag: "Agent", agentId: "lead", launchId }, { _tag: "RequestRework", taskId, note: "again" }),
    ).toMatchObject({ _tag: "Rejected", reason: expect.stringMatching(/propose a resolution/) })
    const asked = ask({ _tag: "User" }, { _tag: "ReworkTask", taskId, note: "Keep API only." })
    expect(asked._tag === "Accepted" && asked.events[0]).toMatchObject({ _tag: "ReworkRequested", conflict: true })
  })
})

describe("M6 criterion 8: review and rework", () => {
  it("refuses the reviewer's requests, makes the review stale after a rework, and reviews again before saving", async () => {
    const repo = makeRepo(dirs)
    world = await startGitWorld({
      repo,
      tasks: [gitTask("api")],
      reviewer: "sim-a",
      behavior: {
        lead: { reworkAfterReview: { taskId: "api", note: "use version two" } },
        api: {
          ...writes({ "src/api/a.txt": "version one\n" }),
          rework: [{ kind: "file", path: "src/api/a.txt", content: "version two\n" }],
        },
        reviewer: {
          work: [
            { kind: "file", path: "src/api/a.txt", content: "the reviewer's edit\n" },
            { kind: "command", command: "touch reviewer-ran" },
          ],
          // Slow enough that the stale review can be seen before the new one.
          delayMs: 3_000,
        },
      },
    })
    approving(world)
    // The lead asks for rework as soon as the first review arrives: the merged result changes,
    // so that review is stale, and saving waits for a new one.
    const stale = await untilTeam(world, "the stale review of an earlier result", (t) =>
      t.git?.review?.status === "stale" && t.git.merge.commit !== null && t.git.review.commit !== t.git.merge.commit
        ? t
        : null,
    )
    expect(stale.git!.reworks).toBe(1)
    // The lead's note does not win over the goal, which the user approved.
    const sent = stale.messages.findLast((m) => m.to === "w-api" && m.kind === "task")!
    expect(sent.body).toMatchObject({
      rework: { instructions: expect.stringMatching(/The lead sent it back.*ask the lead first/) },
    })
    const early = await world.user({ _tag: "SaveResult", branch: "early", newFiles: stale.git!.merge.newFiles })
    expect(early.body.rejected).toMatch(/no current review/)

    // The same reviewer looks again, in a new session.
    const again = await untilTeam(world, "the second review", (t) =>
      t.git?.review?.status === "current" && t.git.review.commit === t.git.merge.commit && t.git.reworks === 1
        ? t
        : null,
    )
    const { events } = await world.read()
    expect(events.filter((e) => e._tag === "ReviewSubmitted")).toHaveLength(2)
    // A stale review is not checked; the one that counts is.
    expect(events.flatMap((e) => (e._tag === "ReviewChecked" ? [e.commit] : [])).at(-1)).toBe(again.git!.merge.commit)
    expect(filesAt(repo, again.git!.merge.commit!)["src/api/a.txt"]).toBe("version two")
    expect(Object.values(again.agents).filter((a) => a.role === "reviewer")).toHaveLength(1)

    // Both times, its requests were refused by C3Code and never shown to the user.
    const reviewer = again.approvals.filter((a) => a.agentId === "reviewer")
    expect(reviewer.map((a) => a.request.kind)).toEqual(["file-change", "command", "file-change", "command"])
    for (const a of reviewer) expect([a.state, a.note]).toEqual(["denied", REVIEWER_READS_ONLY])
    expect(existsSync(join(again.git!.review!.path, "reviewer-ran"))).toBe(false)
  })

  it("voids a review whose worktree changed during it", async () => {
    const repo = makeRepo(dirs)
    world = await startGitWorld({
      repo,
      tasks: [gitTask("api")],
      reviewer: "sim-b",
      behavior: {
        api: writes({ "src/api/a.txt": "by api\n" }),
        reviewer: { work: [{ kind: "silent", path: "src/api/a.txt", content: "changed by the reviewer\n" }] },
      },
    })
    approving(world)
    const team = await untilTeam(world, "the voided review", (t) => (t.git?.review?.status === "voided" ? t : null))
    expect(team.git!.review!.changed).toEqual(["src/api/a.txt"])
    const save = await world.user({ _tag: "SaveResult", branch: "voided", newFiles: [] })
    expect(save.body.rejected).toMatch(/review/)
  })

  it("refuses a third rework, and the count survives a restart", async () => {
    const repo = makeRepo(dirs)
    world = await startGitWorld({
      repo,
      tasks: [gitTask("api")],
      behavior: { api: { ...writes({ "src/api/a.txt": "one\n" }), rework: [] } },
    })
    approving(world)
    for (const n of [1, 2]) {
      await untilTeam(world, `record ${n}`, (t) => (t.git?.tasks.api?.record?.attempt === n - 1 && ended(t) ? t : null))
      expect((await world.user({ _tag: "ReworkTask", taskId: "api", note: `again ${n}` })).status).toBe(200)
    }
    await untilTeam(world, "the last record", (t) => (t.git?.tasks.api?.record?.attempt === 2 && ended(t) ? t : null))
    const third = await world.user({ _tag: "ReworkTask", taskId: "api", note: "a third time" })
    expect(third.body.rejected).toMatch(/2 reworks/)
    await world.killServer()
    await world.start({ access: "worker-tools", repo })
    const team = await world.team()
    expect(team.git!.reworks).toBe(2)
    expect((await world.user({ _tag: "ResumeTeam" })).status).toBe(200)
    expect((await world.user({ _tag: "ReworkTask", taskId: "api", note: "after the restart" })).body.rejected).toMatch(
      /2 reworks/,
    )
  })
})

const ready = async () => {
  const repo = makeRepo(dirs)
  const origin = makeRepo(dirs, { commit: false })
  gitIn(repo, "remote", "add", "origin", origin)
  world = await startGitWorld({
    repo,
    tasks: [gitTask("api")],
    behavior: { api: writes({ "src/api/a.txt": "by api\n", "src/api/new.txt": "new\n" }) },
  })
  approving(world)
  const team = await untilTeam(world, "the merged result", (t) => (t.git?.merge.commit != null ? t : null))
  return { repo, origin, git: team.git! }
}

describe("M6 criterion 10: saving", () => {
  it("writes a new branch at the merged result, marked unverified, and pushes nothing", async () => {
    const { repo, origin, git } = await ready()
    expect(git.merge.newFiles).toEqual(["src/api/new.txt"])
    // What the user reads first: each changed file with the tasks that changed it, and the diff.
    const changes = await getChanges(world!)
    expect([changes.base, changes.commit, changes.truncated, changes.conflict]).toEqual([
      git.base,
      git.merge.commit,
      false,
      null,
    ])
    expect(changes.files).toEqual([
      { path: "src/api/a.txt", status: "M", tasks: ["api"] },
      { path: "src/api/new.txt", status: "A", tasks: ["api"] },
    ])
    expect(changes.diff).toContain("+by api")
    const head = gitIn(repo, "rev-parse", "HEAD")
    expect(await asAgent(world!, { _tag: "SaveResult", branch: "mine", newFiles: git.merge.newFiles })).toBe(401)
    expect((await world!.user({ _tag: "SaveResult", branch: "c3/result", newFiles: git.merge.newFiles })).status).toBe(
      200,
    )
    const saved = await untilTeam(world!, "the save", (t) => (t.git?.save?.status === "saved" ? t.git.save : null))
    expect([saved.branch, saved.commit, saved.label]).toEqual(["c3/result", git.merge.commit, "unverified"])
    expect(gitIn(repo, "rev-parse", "refs/heads/c3/result")).toBe(git.merge.commit)
    expect(gitIn(repo, "rev-parse", "HEAD")).toBe(head)
    expect(gitIn(repo, "symbolic-ref", "HEAD")).toBe("refs/heads/main")
    expect(gitIn(origin, "for-each-ref")).toBe("")
  })

  it("refuses a branch that exists, without changing it", async () => {
    const { repo, git } = await ready()
    gitIn(repo, "branch", "taken")
    const before = gitIn(repo, "rev-parse", "refs/heads/taken")
    expect((await world!.user({ _tag: "SaveResult", branch: "taken", newFiles: git.merge.newFiles })).status).toBe(200)
    const failed = await untilTeam(world!, "the failure", (t) => (t.git?.save?.status === "failed" ? t.git.save : null))
    expect(failed.detail).toMatch(/already exists/)
    expect(gitIn(repo, "rev-parse", "refs/heads/taken")).toBe(before)
  })

  it("refuses an invalid name and a list of new files that does not match", async () => {
    const { git } = await ready()
    const mismatch = await world!.user({ _tag: "SaveResult", branch: "ok", newFiles: [] })
    expect(mismatch.body.rejected).toMatch(/do not match/)
    expect((await world!.user({ _tag: "SaveResult", branch: "bad.lock", newFiles: git.merge.newFiles })).status).toBe(
      200,
    )
    const failed = await untilTeam(world!, "the failure", (t) => (t.git?.save?.status === "failed" ? t.git.save : null))
    expect(failed.detail).toMatch(/not a valid branch name/)
  })
})
