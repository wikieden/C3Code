/**
 * What the executor's parts share: the options, the store, the work queue, and the few
 * steps every part uses (running a system command, recording a launch's end, crash points
 * for tests). The agent runtime gets some of them as its host (app/ports.ts).
 */
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import type * as Scope from "effect/Scope"
import { type Capabilities, type Command, type Intent, PROCESS_DETAIL, type Provider } from "@c3code/contracts"
import { type Agent, recentConversation } from "@c3code/core"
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
  /** R2: how long before a failed step is tried again the first time; it doubles after. Default 1 second. */
  readonly retryDelayMs?: number | undefined
  /** How long the optional part of a checkpoint may take (CHECKPOINT_BUDGET_MS by default). */
  readonly checkpointBudgetMs?: number | undefined
  /** Test only: `intent:<step>:<n>` makes the first n attempts of that step fail while this server runs. */
  readonly failAt?: string | undefined
}

/**
 * M6 decision 9: Git steps that read the repository again before they write, and write only
 * what is missing. Doing one again is safe, so one cut short by a crash is done again, and
 * one that failed is tried again (R2), up to MAX_ATTEMPTS times in all.
 */
export const REDOABLE: ReadonlySet<Intent["_tag"]> = new Set([
  "InspectRepo",
  "CheckScope",
  "MergeTasks",
  "PrepareRework",
  "PrepareConflict",
  "RecordResolution",
  "PrepareReview",
  "CheckReview",
])

/**
 * R3 (ARCHITECTURE-PLAN 2.1 rule 3): steps that act on one launch through its runtime. A
 * restart ends every launch, so these are retired, never replayed, whether they were begun
 * or not; the state the restart leaves (an agent "unknown" or "interrupted", a turn not
 * sent) is what the user acts on. Starting and stopping are retired only once begun: one not
 * begun checks the state again, as every step does.
 */
export const LAUNCH_BOUND: ReadonlySet<Intent["_tag"]> = new Set(["SendTurn", "AnswerApproval", "FinishLaunch"])
/**
 * O3: of those, the ones carried out again when the launch outlived the restart (a terminal
 * ptyd holds). Each checks the state first, so one that had already happened does nothing.
 * Retired, they were never asked for again: the agent sat idle beside its waiting messages, or
 * was never ended, so its work was never recorded (found by O8's restart test).
 */
export const goesOnWith = (intent: Intent, kept: ReadonlySet<string>): boolean =>
  (intent._tag === "SendTurn" || intent._tag === "FinishLaunch") && kept.has(intent.launchId)
export const LAUNCH_BOUND_ONCE_BEGUN: ReadonlySet<Intent["_tag"]> = new Set(["StartLaunch", "StopLaunch"])

/**
 * COMBINED-DESIGN 1.4: the time a checkpoint's optional part (the ignored files'
 * fingerprint) may take. Past it, that part is skipped and recorded as skipped, and the
 * flow goes on: a large worktree never makes a checkpoint fail or retry forever.
 */
export const CHECKPOINT_BUDGET_MS = 30_000

/** R2: how many times a step is tried in all before it waits for the user. */
export const MAX_ATTEMPTS = 3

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

/** The message that starts a new session after a stop (`continueBody` in the rules). */
const isNew = ({ kind, body }: { readonly kind: unknown; readonly body: any }) =>
  kind === "continue" && body.session === "new"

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

    /**
     * Begins a turn, and returns its messages. A new session of a direct task's agent is told
     * the conversation so far here, from the log, so its saved message stays small.
     */
    const beginTurn = Effect.fnUntraced(function* (teamId: string, agent: Agent, launchId: string, turnId: string) {
      const input = yield* system(teamId, { _tag: "BeginTurn", agentId: agent.id, launchId, turnId })
      if (agent.role !== "solo" || !Array.isArray(input)) return input
      if (!input.some(isNew)) return input
      const team = yield* Effect.orDie(store.load(teamId))
      const events = yield* Effect.orDie(store.events(teamId))
      const said = recentConversation(
        team,
        agent.id,
        events.map((e) => e.event),
      )
      return input.map((m) => (isNew(m) ? { ...m, body: { ...m.body, ...said } } : m))
    })

    return { options, store, work, scope, answered, crash, system, beginTurn, recordEnd }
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
  readonly beginTurn: Executor["beginTurn"]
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
  beginTurn: ex.beginTurn,
  recordEnd: ex.recordEnd,
  line: (item) => Queue.offerUnsafe(ex.work, item),
  ended: (item) => Queue.offerUnsafe(ex.work, item),
  late: (item) => Queue.offer(ex.work, item),
})
