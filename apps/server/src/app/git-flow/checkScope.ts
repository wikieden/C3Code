/**
 * The CheckScope intent: lists the files a task changed and those outside its scope.
 * M6 moves this into the Git layer.
 */
import * as Effect from "effect/Effect"
import { own } from "../../domain/index.ts"
import { changedFiles, outsideScope } from "../../infra/git.ts"
import type { Runtime } from "../../runtime/runtime.ts"

/** The scope check, built on the shared runtime. */
export const makeCheckScope = (rt: Runtime) => {
  const { store, system } = rt

  /** Lists a task's changes once its worker has submitted and finished the turn (M3 plan 3.6). */
  const checkScope = Effect.fnUntraced(function* (teamId: string, taskId: string) {
    const team = yield* Effect.orDie(store.load(teamId))
    const agent = Object.values(team.agents).find((a) => a.taskId === taskId)
    const worktree = agent === undefined ? undefined : own(team.worktrees, agent.id)
    const contract = team.approved?.plan.tasks.find((t) => t.taskId === taskId)
    if (agent === undefined || worktree === undefined || contract === undefined) return false
    if (own(team.results, taskId) === undefined || own(team.scopes, taskId) !== undefined || agent.turn !== null) {
      return false
    }
    const changed = yield* Effect.promise(() => changedFiles(worktree.path, worktree.base))
    if (changed === null) return false
    const saved = yield* system(teamId, {
      _tag: "RecordScope",
      taskId,
      changed,
      outside: outsideScope(changed, contract.scope),
    })
    return saved !== undefined
  })

  return checkScope
}
