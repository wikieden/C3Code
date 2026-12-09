/**
 * Carries out a team's outbox intents in order. Each is marked started before it begins
 * and done (or skipped) after, so none can run twice, even across a crash.
 */
import * as Effect from "effect/Effect"
import type { Intent } from "@c3code/contracts"
import type { makeAnswer } from "../approvals/answer.ts"
import { type Agent, hasEnded, own, type Team } from "../../domain/index.ts"
import type { makeLaunches } from "../../runtime/launches.ts"
import { launchOf, type Runtime } from "../../runtime/runtime.ts"
import type { OutboxEntry } from "../store/TeamStore.ts"
import type { makeCheckScope } from "../git-flow/checkScope.ts"
import type { makeGitSteps } from "../git-flow/gitSteps.ts"

type Launches = ReturnType<typeof makeLaunches>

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
      return own(team.agents, "lead")
  }
}

/** The outbox executor, built on the shared runtime and the steps each intent needs. */
export const makeOutbox = (
  rt: Runtime,
  steps: {
    readonly start: Launches["start"]
    readonly send: Launches["send"]
    readonly stop: Launches["stop"]
    readonly answer: ReturnType<typeof makeAnswer>
    readonly checkScope: ReturnType<typeof makeCheckScope>
    readonly git: ReturnType<typeof makeGitSteps>
  },
) => {
  const { store, crash } = rt
  const { start, send, stop, answer, checkScope, git } = steps

  /** Carries out one intent. The state is checked again first: its moment may have passed. */
  const carryOut = Effect.fnUntraced(function* (teamId: string, intent: Intent) {
    const team: Team = yield* Effect.orDie(store.load(teamId))
    switch (intent._tag) {
      case "AnswerApproval":
        return yield* answer(teamId, intent.approvalId)
      case "CheckScope":
        // M6: with the Git layer, a delivery is recorded as a commit (plan 2.4).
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
        if (team.status !== "stopping" && !(team.status === "active" && agent.stopRequested)) return false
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
      if (!(yield* Effect.orDie(store.markIntent(entry.id, "pending", "started")))) continue
      const team = yield* Effect.orDie(store.load(teamId))
      yield* crash(`intent:${entry.intent._tag}`, agentOfIntent(team, entry.intent))
      const acted = yield* carryOut(teamId, entry.intent)
      yield* Effect.orDie(store.markIntent(entry.id, "started", acted ? "done" : "skipped"))
    }
  })

  return runOutbox
}
