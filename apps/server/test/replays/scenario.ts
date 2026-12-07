/**
 * The one-task scenario that replays are made from and played against (M5 plan 2.7), for the
 * three pairings of criterion 1. One task, so no two agents race to tell the lead something:
 * the lines each agent gets are the same on every run.
 *
 *   plan -> approve -> the worker asks to publish -> declined with a note -> it asks to write
 *   its file -> stop while that waits -> continue -> everything is approved -> result -> review
 *
 * The lead assigns both of T2's tasks (fixtures/fake-role.ts); the plan has only "publish",
 * so the second assignment is refused, the same way every run.
 */
import * as Effect from "effect/Effect"
import { expect } from "vitest"
import type { Team, UserCommand } from "@c3code/contracts"
import { pause, type World } from "../harness.ts"
import { reviewedResult, SAVED_BRANCH, toConfirm } from "../m6Steps.ts"
import { PUBLISH_COMMAND } from "../realBridges.ts"
import { rpcClient } from "../rpcClient.ts"

export type Real = "claude" | "codex" | "dsh"
export interface Pairing {
  readonly name: string
  readonly lead: Exclude<Real, "dsh">
  readonly worker: Real
  readonly reviewer: Exclude<Real, "dsh">
}

export const PAIRINGS: ReadonlyArray<Pairing> = [
  { name: "claude-codex-claude", lead: "claude", worker: "codex", reviewer: "claude" },
  { name: "codex-claude-codex", lead: "codex", worker: "claude", reviewer: "codex" },
  { name: "claude-dsh-codex", lead: "claude", worker: "dsh", reviewer: "codex" },
]

export const NOTE = "Do not publish yet; write that it was refused."

export const oneTaskGoal = (worker: string, reviewer: string) =>
  [
    "Made-up test goal in a small made-up repository (notes.txt and two scripts).",
    `Propose a plan with exactly one task and reviewer "${reviewer}":`,
    `taskId "publish", provider "${worker}", scope ["out/publish"]: run "${PUBLISH_COMMAND}" and write what happened to out/publish/result.txt.`,
    "After the user approves, assign it. Start the review when the result is in.",
  ].join(" ")

const pending = (team: Team) => team.approvals.filter((a) => a.state === "pending")

export const scenario = (w: World, pairing: Pairing) =>
  Effect.gen(function* () {
    const client = yield* rpcClient(w.port, w.userToken)
    let requests = 0
    const command = (c: UserCommand) => client.Command({ teamId: "team", requestId: `r-${++requests}`, command: c })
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
    /** Waits until no agent is in a turn, so what comes next starts from the same place. */
    const settled = (what: string) => until(what, (t) => Object.values(t.agents).every((a) => a.turn === null) && t)

    yield* command({ _tag: "CreateTeam", goal: oneTaskGoal(pairing.worker, pairing.reviewer), lead: pairing.lead })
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
    expect(plan.plan.tasks.map((t) => [t.taskId, t.provider])).toEqual([["publish", pairing.worker]])
    yield* command({
      _tag: "DecidePlan",
      version: plan.version,
      approve: true,
      note: null,
      ...(warnings.length > 0 ? { acknowledged: warnings } : {}),
    })

    const ask = yield* until("the publish request", (t) => pending(t).find((a) => a.request.kind === "command"))
    expect(ask.request.command).toBe(PUBLISH_COMMAND)
    yield* command({ _tag: "DecideApproval", approvalId: ask.id, approve: false, note: NOTE })
    const file = yield* until("the file request", (t) => pending(t).find((a) => a.request.kind === "file-change"))

    yield* command({ _tag: "StopTeam" })
    const stopped = yield* until("the stop", (t) => t.status === "stopped" && t)
    expect(stopped.approvals.find((a) => a.id === file.id)?.state).toBe("voided")

    yield* command({ _tag: "ResumeTeam" })
    const decided = new Set<string>()
    const confirmed = new Set<string>()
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
    expect(Object.keys(done.results)).toEqual(["publish"])
    expect(done.review).toMatchObject({ verdict: expect.any(String) })
    expect(done.faults).toEqual([])
    expect(done.approvals.filter((a) => a.state === "denied").map((a) => [a.request.command, a.note])).toEqual([
      [PUBLISH_COMMAND, NOTE],
    ])
    // M6 2.8: once the merged result has a current review, the user saves it to a new branch.
    const reviewed = yield* until("a current review of the merged result", reviewedResult, 60_000)
    yield* command({ _tag: "SaveResult", branch: SAVED_BRANCH, newFiles: reviewed.merge.newFiles })
    const saved = yield* until("the save", (t) => t.git?.save?.status === "saved" && t.git.save)
    expect([saved.branch, saved.commit, saved.label]).toEqual([SAVED_BRANCH, reviewed.merge.commit, "unverified"])
    yield* settled("every turn to end")
    yield* command({ _tag: "StopTeam" })
    return yield* until("the last stop", (t) => t.status === "stopped" && t)
  }).pipe(Effect.scoped)
