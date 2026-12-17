/**
 * O4: what the server learns about the agents in terminals, and who may type there.
 *
 *   hook calls      from the agent's own CLI, through C3Code's hook (POST /hook). Each is
 *                   turned into a fact (contracts HookFact) and handed to the team rules;
 *                   the call itself, with its prompt and tool input, is not kept.
 *   the user's keys the first key that may put text in the program's input box is saved as a
 *                   draft before it is written, so C3Code never types over it, even when the
 *                   server ends in between. Keys that answer an open question are no draft.
 *   status reports  in the terminal's output (programStatus.ts), for display only.
 *
 * One lock per terminal keeps the user's keys and C3Code's paste apart.
 */
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import * as Semaphore from "effect/Semaphore"
import type { Command, HookFact } from "@c3code/contracts"
import { type Agent, own } from "@c3code/core"
import { StatusScanner } from "./programStatus.ts"
import { hashToken, TeamStore } from "./store/TeamStore.ts"

/** One call of the hook, as it came. */
export interface HookCall {
  readonly id: string
  /** The CLI that called: not always this launch's own, since an agent can run another one. */
  readonly provider: string
  readonly body: string
  readonly at: string
}

export interface WatchedLaunch {
  readonly teamId: string
  readonly agentId: string
  readonly launchId: string
  /** The launch's hook token. Only its hash is kept here. */
  readonly token: string
  readonly provider: string
  /** What a call of this CLI's hook means, or null when nothing (runtime/providers). */
  readonly fact: (payload: unknown) => HookFact | null
  /** Takes the calls that waited while no server answered, oldest first. */
  readonly waiting: () => ReadonlyArray<HookCall>
}

export class TerminalWatch extends Context.Service<
  TerminalWatch,
  {
    readonly watch: (launch: WatchedLaunch) => void
    readonly forget: (launchId: string) => void
    /** One hook call. "unknown": no launch has this token. */
    readonly hook: (token: string, call: HookCall) => Effect.Effect<"taken" | "unreadable" | "unknown">
    /** Output of a watched launch's terminal. */
    readonly output: (launchId: string, data: string) => void
    /** Runs `f` while nothing else types into this terminal. */
    readonly typing: <A, E, R>(launchId: string, f: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
    /** Before the user's keys are written: saves that the input box may hold text. Run inside `typing`. */
    readonly keys: (teamId: string, agent: Agent, launchId: string, data: string) => Effect.Effect<void>
  }
>()("c3code/TerminalWatch") {}

/** How often calls left by hooks that found no server are looked for. */
export const WAITING_EVERY_MS = 2_000
/** Calls remembered per launch, to count one that arrives twice once. */
const REMEMBERED = 500

/** Focus and mouse reports: the terminal sends them by itself; the user typed nothing. */
// eslint-disable-next-line no-control-regex
const REPORTS = /\x1b\[[IO]|\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[M[\s\S]{3}/g
/** Esc and Ctrl-C stop or clear; they put nothing in the box. */
const CLEARING: ReadonlySet<string> = new Set(["", "\x1b", "\x03"])

interface Keys {
  /** Keys were typed after the last Enter, so a prompt submitted with that Enter left them in the box. */
  afterEnter: boolean
  /** The permission question (by its time) the user has answered: keys after that are text again. */
  answered: string | null
}

export const layer = Layer.effect(
  TerminalWatch,
  Effect.gen(function* () {
    const store = yield* TeamStore
    const launches = new Map<
      string,
      WatchedLaunch & {
        readonly seen: Set<string>
        readonly scanner: StatusScanner
        readonly intake: Semaphore.Semaphore
      }
    >()
    const byToken = new Map<string, string>()
    const locks = new Map<string, Semaphore.Semaphore>()
    const typed = new Map<string, Keys>()
    const statuses = yield* Queue.unbounded<{ readonly teamId: string; readonly command: Command }>()

    const system = (teamId: string, command: Command) =>
      store.execute(teamId, { _tag: "System" }, null, command).pipe(
        Effect.catchTag("Rejected", (error) =>
          Effect.as(Effect.logDebug(`${command._tag} skipped: ${error.reason}`), undefined),
        ),
        Effect.orDie,
      )
    const agentOf = (teamId: string, agentId: string) =>
      Effect.map(Effect.orDie(store.load(teamId)), (team) => own(team.agents, agentId))

    const keysOf = (launchId: string): Keys => {
      let found = typed.get(launchId)
      if (found === undefined) typed.set(launchId, (found = { afterEnter: false, answered: null }))
      return found
    }

    const take = Effect.fnUntraced(function* (launchId: string, call: HookCall) {
      const launch = launches.get(launchId)
      if (launch === undefined) return "unknown" as const
      if (launch.seen.has(call.id)) return "taken" as const
      launch.seen.add(call.id)
      if (launch.seen.size > REMEMBERED) launch.seen.delete(launch.seen.values().next().value!)
      let payload: unknown
      try {
        payload = JSON.parse(call.body)
      } catch {
        return "unreadable" as const
      }
      // Another kind of agent, started by this one.
      if (call.provider !== launch.provider) return "taken" as const
      const fact = launch.fact(payload)
      if (fact === null) return "taken" as const
      const { teamId, agentId } = launch
      const before = yield* agentOf(teamId, agentId)
      yield* system(teamId, { _tag: "RecordHook", agentId, launchId, at: call.at, fact })
      const known = before?.activity?.session ?? null
      if (fact._tag === "Prompt" && before !== undefined && (known === null || known === fact.session)) {
        const keys = keysOf(launchId)
        if (before.draft && keys.afterEnter) yield* system(teamId, { _tag: "RecordDraft", agentId, launchId })
        else keys.afterEnter = false
      }
      return "taken" as const
    })

    /** The calls that waited come first: they are older than any that arrives now. */
    const drain = Effect.fnUntraced(function* (launchId: string) {
      for (const call of launches.get(launchId)?.waiting() ?? []) yield* take(launchId, call)
    })

    yield* Queue.take(statuses).pipe(
      Effect.flatMap(({ teamId, command }) => system(teamId, command)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logError("could not save a terminal's status report", cause),
      ),
      Effect.forever,
      Effect.forkScoped,
    )
    yield* Effect.sleep(WAITING_EVERY_MS).pipe(
      Effect.andThen(
        Effect.suspend(() =>
          Effect.forEach([...launches.values()], (l) => l.intake.withPermits(1)(drain(l.launchId)), { discard: true }),
        ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logError("could not save hook calls that waited", cause),
      ),
      Effect.forever,
      Effect.forkScoped,
    )

    return {
      watch: (launch) => {
        launches.set(launch.launchId, {
          ...launch,
          token: "",
          seen: new Set(),
          scanner: new StatusScanner(),
          intake: Semaphore.makeUnsafe(1),
        })
        byToken.set(hashToken(launch.token), launch.launchId)
      },
      forget: (launchId) => {
        launches.delete(launchId)
        locks.delete(launchId)
        typed.delete(launchId)
        for (const [hash, id] of byToken) if (id === launchId) byToken.delete(hash)
      },
      hook: (token, call) =>
        Effect.suspend(() => {
          const launchId = byToken.get(hashToken(token))
          const launch = launchId === undefined ? undefined : launches.get(launchId)
          if (launch === undefined) return Effect.succeed("unknown" as const)
          return launch.intake.withPermits(1)(Effect.andThen(drain(launch.launchId), take(launch.launchId, call)))
        }),
      output: (launchId, data) => {
        const launch = launches.get(launchId)
        const report = launch?.scanner.read(data) ?? null
        if (launch === undefined || report === null) return
        const { teamId, agentId } = launch
        const status = { ...report, at: new Date().toISOString() }
        Queue.offerUnsafe(statuses, { teamId, command: { _tag: "RecordProgramStatus", agentId, launchId, status } })
      },
      typing: (launchId, f) =>
        Effect.suspend(() => {
          let lock = locks.get(launchId)
          if (lock === undefined) locks.set(launchId, (lock = Semaphore.makeUnsafe(1)))
          return lock.withPermits(1)(f)
        }),
      keys: Effect.fnUntraced(function* (teamId, agent, launchId, data) {
        const pressed = data.replace(REPORTS, "")
        if (pressed === "") return
        const keys = keysOf(launchId)
        const { activity } = agent
        if (activity?.state === "waiting") {
          // A question's keys are its answer until the CLI says it closed.
          if (activity.waitingFor === "question") return
          // A permission question closes at once; its tool then runs, maybe for long.
          if (keys.answered !== activity.at) {
            if (pressed === "\x1b" || /[\r0-9]/.test(pressed)) keys.answered = activity.at
            return
          }
        }
        if (CLEARING.has(pressed)) return
        keys.afterEnter = !pressed.endsWith("\r")
        if (!agent.draft) yield* system(teamId, { _tag: "RecordDraft", agentId: agent.id, launchId })
      }),
    }
  }),
)
