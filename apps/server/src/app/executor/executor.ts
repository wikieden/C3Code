/**
 * What the executor's parts share: the options, the store, the work queue, and the few
 * steps every part uses (running a system command, recording a launch's end, crash points
 * for tests). The agent runtime gets some of them as its host (app/ports.ts).
 */
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import type * as Scope from "effect/Scope"
import { type Capabilities, type Command, PROCESS_DETAIL, type Provider } from "@c3code/contracts"
import type { Agent } from "@c3code/core"
import type { Check, Launch } from "../ports.ts"
import { TeamStore } from "../store/TeamStore.ts"

export interface ExecutorOptions {
  /** Each agent gets its own folder in here; Git steps keep their scratch files here too. */
  readonly workRoot: string
  /** M3: the git repository each worker gets a worktree of. */
  readonly repo?: string | undefined
  /** The capabilities `decide` uses (tests may override a provider's). */
  readonly capabilities: (provider: Provider) => Capabilities
  /** Test only: forces the server to crash here, for this role. */
  readonly crashAt?: string | undefined
}

export type Work =
  | { readonly type: "changed"; readonly teamId: string }
  | {
      readonly type: "line"
      readonly teamId: string
      readonly agentId: string
      readonly launchId: string
      readonly text: string
      readonly at: string
    }
  | { readonly type: "late"; readonly teamId: string; readonly agentId: string; readonly launchId: string }
  | { readonly type: "ended"; readonly teamId: string; readonly agentId: string; readonly launch: Launch }

export const launchOf = (agent: Agent): Launch | null =>
  agent.launchId === null ? null : { launchId: agent.launchId, pid: agent.pid, startTime: agent.startTime }

const DETAIL: Readonly<Record<Check, string>> = {
  exited: PROCESS_DETAIL.noneFound,
  alive: PROCESS_DETAIL.stillRunning,
  unknown: PROCESS_DETAIL.notChecked,
}

/** Test only: kills this server at the named point, such as `after-spawn:worker` or `intent:SendTurn:lead`. */
const crashPoint = (crashAt: string | undefined) => (point: string, agent: Agent | undefined) =>
  Effect.sync(() => {
    if (agent === undefined || crashAt !== `${point}:${agent.role}`) return
    process.kill(process.pid, "SIGKILL")
    // Never continue past the crash point while the signal arrives.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  })

/** Builds the state the executor's parts share. Runs inside the supervisor's layer. */
export const makeExecutor = (options: ExecutorOptions) =>
  Effect.gen(function* () {
    const store = yield* TeamStore
    const work = yield* Queue.unbounded<Work>()
    const scope = yield* Effect.scope
    /** Approvals whose answer was written to the agent. A restart ends every launch, so memory is enough. */
    const answered = new Set<string>()

    const crash = crashPoint(options.crashAt)

    /** Returns undefined if the state has changed and the rules no longer allow it. */
    const system = (teamId: string, command: Command) =>
      store.execute(teamId, { _tag: "System" }, null, command).pipe(
        Effect.catchTag("Rejected", (error) =>
          Effect.as(Effect.logDebug(`${command._tag} skipped: ${error.reason}`), undefined),
        ),
        Effect.orDie,
      )

    const recordEnd = (teamId: string, agentId: string, launch: Launch, check: Check) =>
      system(teamId, {
        _tag: "RecordEnd",
        agentId,
        launchId: launch.launchId,
        confirmed: check === "exited",
        detail: DETAIL[check],
      })

    return { options, store, work, scope, answered, crash, system, recordEnd }
  })

export type Executor = Effect.Success<ReturnType<typeof makeExecutor>>

/**
 * What an agent runtime gets from the executor: the steps it records through, and where
 * its launches' lines, exits and ready timeouts go (the executor's one work queue).
 */
export interface RuntimeHost {
  readonly scope: Scope.Scope
  readonly answered: Set<string>
  readonly crash: Executor["crash"]
  readonly system: Executor["system"]
  readonly recordEnd: Executor["recordEnd"]
  readonly line: (item: Extract<Work, { readonly type: "line" }>) => void
  readonly ended: (item: Extract<Work, { readonly type: "ended" }>) => void
  readonly late: (item: Extract<Work, { readonly type: "late" }>) => Effect.Effect<boolean>
}

export const hostOf = (ex: Executor): RuntimeHost => ({
  scope: ex.scope,
  answered: ex.answered,
  crash: ex.crash,
  system: ex.system,
  recordEnd: ex.recordEnd,
  line: (item) => Queue.offerUnsafe(ex.work, item),
  ended: (item) => Queue.offerUnsafe(ex.work, item),
  late: (item) => Queue.offer(ex.work, item),
})
