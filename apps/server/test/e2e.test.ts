/**
 * M5 pass criterion 1, with simulated agents: from plan to review over the WebSocket RPC, as
 * a client without a UI does, for the three pairings. The agents are the real bridges with
 * fake CLIs behind them (test/realBridges.ts, test/fakeDsh.ts); no model runs.
 *
 * Each run: plan -> approve -> two workers ask to run commands (one approved, one declined
 * with a note) -> while both wait on a file request, stop -> continue -> the workers ask
 * again, everything is approved -> results -> review.
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { Approval, EventEntry, Team, UserCommand } from "@c3code/contracts"
import { fakeDsh } from "./fakeDsh.ts"
import { pause, World } from "./harness.ts"
import { makeT2Repo, PUBLISH_COMMAND, realBridges, t2Goal } from "./realBridges.ts"
import { reviewedResult, SAVED_BRANCH, toConfirm } from "./m6Steps.ts"
import { rpcClient } from "./rpcClient.ts"

let world: World | null = null
const dirs: Array<string> = []
afterEach(async () => {
  await world?.cleanup()
  world = null
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type Real = "claude" | "codex" | "dsh"
interface Pairing {
  readonly lead: Exclude<Real, "dsh">
  readonly worker: Real
  readonly reviewer: Exclude<Real, "dsh">
}

const NOTE = "Do not publish yet; write that it was refused."
const pending = (team: Team) => team.approvals.filter((a) => a.state === "pending")
const isCommand = (a: Approval) => a.request.kind === "command"

/** Starts the server with the pairing's programs. */
const start = async () => {
  const dir = mkdtempSync(join(tmpdir(), "c3-e2e-"))
  dirs.push(dir)
  const repo = makeT2Repo(mkdtempSync(join(tmpdir(), "c3-e2e-repo-")))
  dirs.push(repo)
  const bridges = realBridges(dir)
  world = new World({ plan: { tasks: [], reviewer: null } })
  await world.start({
    access: "worker-tools",
    repo,
    readyTimeoutMs: 30_000,
    extraProviders: {
      claude: bridges.claude("fake-t2"),
      codex: bridges.codex("fake-t2"),
      dsh: fakeDsh(join(dir, "dsh-install"), { mode: "t2", log: join(dir, "acp.jsonl") }),
    },
  })
  return { bridges, world }
}

const flow = (w: World, pairing: Pairing) =>
  Effect.gen(function* () {
    const client = yield* rpcClient(w.port, w.userToken)
    let requests = 0
    const command = (c: UserCommand) => client.Command({ teamId: "team", requestId: `e2e-${++requests}`, command: c })
    // Everything the client sees, as it would show it.
    const watched: Array<EventEntry> = []
    yield* client.WatchTeam({ teamId: "team", afterSeq: 0 }).pipe(
      Stream.runForEach((entry) => Effect.sync(() => watched.push(entry))),
      Effect.forkScoped,
    )
    const until = <A>(what: string, check: (team: Team) => A | null | undefined | false, timeoutMs = 60_000) =>
      Effect.gen(function* () {
        const deadline = Date.now() + timeoutMs
        for (;;) {
          const { team } = yield* client.GetTeam({ teamId: "team" })
          const value = check(team)
          if (value !== null && value !== undefined && value !== false) return value
          if (Date.now() > deadline) {
            return yield* Effect.die(
              new Error(`timed out waiting for ${what}\n${JSON.stringify(team, null, 1)}\n${w.output}`),
            )
          }
          yield* Effect.promise(() => pause(50))
        }
      })

    yield* command({ _tag: "CreateTeam", goal: t2Goal(pairing.worker, pairing.reviewer), lead: pairing.lead })
    // M6: C3Code checks the repository for this plan first; the user acknowledges every warning.
    const { plan, warnings } = yield* until(
      "the plan and the repository check",
      (t) =>
        t.pending !== null &&
        (t.git === null || t.git.inspection?.version === t.pending.version) && {
          plan: t.pending,
          warnings: [...new Set((t.git?.inspection?.warnings ?? []).map((warning) => warning.kind))],
        },
    )
    expect(plan.plan.tasks.map((t) => [t.taskId, t.provider])).toEqual([
      ["count", pairing.worker],
      ["publish", pairing.worker],
    ])
    yield* command({
      _tag: "DecidePlan",
      version: plan.version,
      approve: true,
      note: null,
      ...(warnings.length > 0 ? { acknowledged: warnings } : {}),
    })

    // Both commands: count is approved, publish is declined with a note.
    const decided = new Set<string>()
    const confirmed = new Set<string>()
    yield* until("both command requests answered", (team) => {
      for (const a of pending(team).filter(isCommand)) {
        if (decided.has(a.id)) continue
        decided.add(a.id)
        const publish = a.request.command?.includes(PUBLISH_COMMAND) === true
        Effect.runFork(
          command({ _tag: "DecideApproval", approvalId: a.id, approve: !publish, note: publish ? NOTE : null }),
        )
      }
      return decided.size >= 2
    })
    const waiting = yield* until("both file requests", (t) => {
      const files = pending(t).filter((a) => a.request.kind === "file-change")
      return files.length === 2 ? files : null
    })

    // Stop while both wait: their requests are void and cannot be approved later.
    yield* command({ _tag: "StopTeam" })
    const stopped = yield* until("the stop", (t) => t.status === "stopped" && t)
    for (const a of waiting) expect(stopped.approvals.find((x) => x.id === a.id)?.state).toBe("voided")
    const late = yield* Effect.flip(
      command({ _tag: "DecideApproval", approvalId: waiting[0]!.id, approve: true, note: null }),
    )
    expect(late.reason).toBeTruthy()

    // Continue: the workers ask again (a voided approval is never reused); approve all.
    yield* command({ _tag: "ResumeTeam" })
    const done = yield* until(
      "the review",
      (team) => {
        for (const a of pending(team)) {
          if (decided.has(a.id)) continue
          decided.add(a.id)
          Effect.runFork(command({ _tag: "DecideApproval", approvalId: a.id, approve: true, note: null }))
        }
        // M6 2.4 step 4: a cooperative agent's changes wait for the user's confirmation.
        for (const taskId of toConfirm(team, confirmed)) Effect.runFork(command({ _tag: "ConfirmUnapproved", taskId }))
        return team.review !== null && team
      },
      90_000,
    )
    expect(Object.keys(done.results).toSorted()).toEqual(["count", "publish"])
    expect(done.review).toMatchObject({ verdict: expect.any(String) })
    expect(done.faults).toEqual([])
    const declined = done.approvals.filter((a) => a.state === "denied")
    expect(declined.map((a) => [a.request.command, a.note])).toEqual([[PUBLISH_COMMAND, NOTE]])
    // The reviewer, lead and workers are the providers the plan named.
    const providers = Object.values(done.agents).map((a) => [a.role, a.provider])
    expect(providers).toEqual(
      expect.arrayContaining([
        ["lead", pairing.lead],
        ["worker", pairing.worker],
        ["reviewer", pairing.reviewer],
      ]),
    )
    // M6 2.8: once the merged result has a current review, the user saves it to a new branch.
    const reviewed = yield* until("a current review of the merged result", reviewedResult, 60_000)
    yield* command({ _tag: "SaveResult", branch: SAVED_BRANCH, newFiles: reviewed.merge.newFiles })
    const saved = yield* until("the save", (t) => t.git?.save?.status === "saved" && t.git.save)
    expect([saved.branch, saved.commit, saved.label]).toEqual([SAVED_BRANCH, reviewed.merge.commit, "unverified"])
    // The watch saw every event, in order, with no gaps.
    const { seq } = yield* client.GetTeam({ teamId: "team" })
    yield* until("the watch to catch up", () => watched.length >= seq)
    expect(watched.map((e) => e.seq)).toEqual(Array.from({ length: watched.length }, (_, i) => i + 1))
    return done
  }).pipe(Effect.scoped)

describe("criterion 1: plan to review over WebSocket RPC, simulated agents", () => {
  it.each([
    ["Claude leads, Codex works, Claude reviews", { lead: "claude", worker: "codex", reviewer: "claude" }],
    ["Codex leads, Claude works, Codex reviews", { lead: "codex", worker: "claude", reviewer: "codex" }],
    ["Claude leads, dsh works, Codex reviews", { lead: "claude", worker: "dsh", reviewer: "codex" }],
  ] as const)(
    "%s",
    async (_, pairing) => {
      const { bridges, world: w } = await start()
      const team = await Effect.runPromise(flow(w, pairing))
      // v0.1.2: what each agent said is in the log, whole, whichever provider it runs on.
      const words = { claude: "Done for this turn.", codex: "Proposed the plan.", dsh: "I will count the lines." }
      const { events } = await w.read()
      for (const agent of Object.values(team.agents)) {
        const said = events.flatMap((e) => (e._tag === "AgentSaid" && e.agentId === agent.id ? [e.text] : []))
        expect([agent.id, said]).toEqual([agent.id, expect.arrayContaining([words[agent.provider as Real]])])
      }
      // Stop once more, so every launch has been stopped once.
      await w.user({ _tag: "StopTeam" })
      await w.untilTeam("the second stop", (t) => t.status === "stopped")
      // Codex closes its MCP session as it stops; that must not be refused (M1 report 10.4).
      const codex = new Set(
        Object.values(team.agents)
          .filter((a) => a.provider === "codex")
          .map((a) => a.id),
      )
      const launches = (await w.read()).events.flatMap((e) =>
        e._tag === "LaunchStarting" && codex.has(e.agentId) ? [e.launchId] : [],
      )
      expect(launches.length).toBeGreaterThan(0)
      for (const launchId of launches) {
        const report = await w.until("the bridge's report", () => {
          try {
            const r = bridges.report(launchId)
            return r.cliExit === undefined ? null : r
          } catch {
            return null
          }
        })
        expect([launchId, report.stderrErrors ?? []]).toEqual([launchId, []])
      }
    },
    240_000,
  )
})
