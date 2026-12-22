/**
 * Checks a conflict rework at the moment its worker submits it. Before, C3Code looked for
 * conflict markers only after the launch had ended, so a worker that changed nothing used up
 * one of the team's two reworks (the real run of 2026-12-22). Now it is told at once, and can
 * go on in the same turn.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { Team } from "@c3code/contracts"
import { own } from "@c3code/core"
import { conflictFilesOf } from "@c3code/core/git"
import { GitPort } from "./ports.ts"

/**
 * How often one launch is refused. After that the result is taken as before: the conflict
 * opens again and the user decides, so a file that really holds such lines cannot block a task.
 */
export const MARKER_REFUSALS = 2

export class ResultCheck extends Context.Service<
  ResultCheck,
  {
    /** Why this worker's result cannot be taken yet, or null. */
    readonly problem: (team: Team, agentId: string, launchId: string) => string | null
  }
>()("c3code/ResultCheck") {
  static readonly layer = Layer.effect(
    ResultCheck,
    Effect.gen(function* () {
      const git = yield* GitPort
      // In memory: after a server restart a launch may be refused again, which does no harm.
      const refused = new Map<string, number>()
      return {
        problem: (team, agentId, launchId) => {
          const agent = own(team.agents, agentId)
          const worktree = own(team.worktrees, agentId)
          if (agent?.taskId == null || agent.launchId !== launchId || worktree === undefined) return null
          // A repeated call of a result that was taken.
          if (own(team.results, agent.taskId) !== undefined) return null
          const left = git.conflictMarkers(worktree.path, conflictFilesOf(team, agentId))
          const times = refused.get(launchId) ?? 0
          if (left.length === 0 || times >= MARKER_REFUSALS) return null
          refused.set(launchId, times + 1)
          return `these files still have conflict markers (<<<<<<<, =======, >>>>>>>): ${left.join(", ")}. They are in your task: edit them now as rework.note says, remove every marker line, then submit your result again`
        },
      }
    }),
  )
}
