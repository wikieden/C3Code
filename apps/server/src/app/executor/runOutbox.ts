/**
 * Carries out a team's outbox intents in order. Each is marked started before it begins
 * and done (or skipped) after, so none can run twice, even across a crash.
 *
 * R2: if marking it started cannot be saved, nothing is done. If a step fails, the error
 * and the attempt are saved. A step that is safe to do again (REDOABLE) is tried again
 * after a pause that doubles each time, up to MAX_ATTEMPTS in all; the team's later steps
 * wait for it, so the order holds. Then, or for any other step at once, it waits for the
 * user in the team view: "failed" for a redoable step, "uncertain" for one that may have
 * partly happened.
 */
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Queue from "effect/Queue"
import type { Intent } from "@c3code/contracts"
import type { makeAnswer } from "../approvals/answer.ts"
import { type Agent, hasEnded, own, SOLO_AGENT, type Team } from "@c3code/core"
import { launchOf, MAX_ATTEMPTS, REDOABLE, type Executor } from "./executor.ts"
import { hide } from "../store/raw.ts"
import type { AgentRuntime } from "../ports.ts"
import type { OutboxEntry } from "../store/TeamStore.ts"
import type { makeCheckScope } from "../git-flow/checkScope.ts"
import type { makeGitSteps } from "../git-flow/gitSteps.ts"

/** The agent an intent is about, for crash points. */
const agentOfIntent = (team: Team, intent: Intent): Agent | undefined => {
  switch (intent._tag) {
    case "AnswerApproval": {
      const approval = team.approvals.find((a) => a.id === intent.approvalId)
      return approval === undefined ? undefined : own(team.agents, approval.agentId)
    }
    case "CheckScope":
    case "PrepareRework":
      return Object.values(team.agents).find((a) => a.taskId === intent.taskId)
    case "StartLaunch":
    case "SendTurn":
    case "StopLaunch":
    case "FinishLaunch":
      return own(team.agents, intent.agentId)
    case "PrepareReview":
    case "CheckReview":
      return own(team.agents, "reviewer")
    default:
      // Team-level Git steps: crash points name the lead.
      return own(team.agents, "lead") ?? own(team.agents, SOLO_AGENT)
  }
}

/** A short description of why a step failed, without secrets (decoding rule 2), for the user. */
const describeFailure = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause)
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  return hide(text, []).slice(0, 500)
}

/** The outbox executor, built on the shared state and the steps each intent needs. */
export const makeOutbox = (
  ex: Executor,
  steps: {
    readonly start: AgentRuntime["start"]
    readonly send: AgentRuntime["send"]
    readonly stop: AgentRuntime["stop"]
    readonly answer: ReturnType<typeof makeAnswer>
    readonly checkScope: ReturnType<typeof makeCheckScope>
    readonly git: ReturnType<typeof makeGitSteps>
  },
) => {
  const { store, crash, system, options } = ex
  const { start, send, stop, answer, checkScope, git } = steps
  const retryDelayMs = options.retryDelayMs ?? 1000

  /** Test only: the first n attempts of the step named in `failAt` fail, counted while this server runs. */
  const testFailures = new Map<string, number>()
  const testFailure = (intent: Intent) =>
    Effect.suspend(() => {
      const match = /^intent:(\w+):(\d+)$/.exec(options.failAt ?? "")
      const failed = testFailures.get(intent._tag) ?? 0
      if (match === null || match[1] !== intent._tag || failed >= Number(match[2])) return Effect.void
      testFailures.set(intent._tag, failed + 1)
      return Effect.die(new Error(`test failure ${failed + 1} of ${intent._tag}`))
    })

  /** Looks at the team's outbox again after a pause. */
  const wake = (teamId: string, ms: number) =>
    Effect.sleep(ms).pipe(
      Effect.andThen(Queue.offer(ex.work, { type: "changed", teamId })),
      Effect.forkIn(ex.scope),
      Effect.asVoid,
    )

  /** Carries out one intent. The state is checked again first: its moment may have passed. */
  const carryOut = Effect.fnUntraced(function* (teamId: string, intent: Intent) {
    const team: Team = yield* Effect.orDie(store.load(teamId))
    switch (intent._tag) {
      case "AnswerApproval":
        return yield* answer(teamId, intent.approvalId)
      case "CheckScope":
        // M6: with the Git layer, a delivery is recorded as a commit (plan 2.4).
        if (team.mode === "direct") return yield* git.snapshot(teamId)
        return team.git === null ? yield* checkScope(teamId, intent.taskId) : yield* git.record(teamId, intent.taskId)
      case "InspectRepo":
        return yield* git.inspect(teamId, intent.version)
      case "FinishLaunch":
        return yield* git.finish(teamId, intent.agentId, intent.launchId)
      case "MergeTasks":
        return yield* git.merge(teamId)
      case "PrepareRework":
        return yield* git.prepareRework(teamId, intent.taskId)
      case "PrepareConflict":
        return yield* git.prepareConflict(teamId)
      case "RecordResolution":
        return yield* git.recordResolution(teamId, intent.request)
      case "PrepareReview":
        return yield* git.prepareReview(teamId, intent.commit)
      case "CheckReview":
        return yield* git.checkReview(teamId, intent.commit)
      case "SaveBranch":
        return yield* git.save(teamId, intent.request)
      case "StartLaunch": {
        const agent = own(team.agents, intent.agentId)
        if (team.status !== "active" || agent?.process !== "requested") return false
        yield* start(teamId, agent)
        return true
      }
      case "SendTurn": {
        const agent = own(team.agents, intent.agentId)
        if (team.status !== "active" || agent?.launchId !== intent.launchId || agent.process !== "running") {
          return false
        }
        return yield* send(teamId, agent, intent.launchId)
      }
      case "StopLaunch": {
        const agent = own(team.agents, intent.agentId)
        const launch = agent === undefined ? null : launchOf(agent)
        if (agent === undefined || launch?.launchId !== intent.launchId) return false
        if (team.status !== "stopping" && !agent.stopRequested) return false
        if (hasEnded(agent.process) || agent.process === "requested") return false
        return yield* stop(teamId, agent, launch)
      }
    }
  })

  /**
   * Carries out the team's pending intents in order. Each is marked started before it
   * begins and done (or skipped) after, so none can run twice, even across a crash.
   */
  const runOutbox = Effect.fnUntraced(function* (teamId: string) {
    const pending: ReadonlyArray<OutboxEntry> = yield* Effect.orDie(store.pendingIntents(teamId))
    for (const entry of pending) {
      const { intent } = entry
      // A step waiting to be tried again holds back the team's later steps too.
      const wait = entry.availableAt === null ? 0 : Date.parse(entry.availableAt) - Date.now()
      if (wait > 0) return yield* wake(teamId, wait)
      // Saved before it happens: if this cannot be saved, the step does not happen.
      if (!(yield* Effect.orDie(store.markIntent(entry.id, "pending", "started")))) continue
      const attempt = entry.attempts + 1
      const team = yield* Effect.orDie(store.load(teamId))
      yield* crash(`intent:${intent._tag}`, agentOfIntent(team, intent))
      const exit = yield* Effect.exit(Effect.andThen(testFailure(intent), carryOut(teamId, intent)))
      if (Exit.isSuccess(exit)) {
        yield* Effect.orDie(store.markIntent(entry.id, "started", exit.value ? "done" : "skipped"))
        continue
      }
      if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.failCause(exit.cause)
      const error = describeFailure(exit.cause)
      yield* Effect.logWarning(`${intent._tag} for team ${teamId} failed (attempt ${attempt}): ${error}`)
      const redoable = REDOABLE.has(intent._tag)
      if (redoable && attempt < MAX_ATTEMPTS) {
        const delay = retryDelayMs * 2 ** (attempt - 1)
        const at = new Date(Date.now() + delay).toISOString()
        yield* Effect.orDie(store.holdIntent(entry.id, "pending", error, at))
        return yield* wake(teamId, delay)
      }
      const state = redoable ? "failed" : "uncertain"
      yield* Effect.orDie(store.holdIntent(entry.id, state, error, null))
      yield* system(teamId, {
        _tag: "RecordEffect",
        effectId: entry.id,
        intent,
        state,
        detail: error,
        attempts: attempt,
      })
    }
  })

  return runOutbox
}
