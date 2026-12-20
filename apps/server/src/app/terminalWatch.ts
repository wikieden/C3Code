/**
 * O4: what the server learns about the agents in terminals, and who may type there.
 *
 *   hook calls      from the agent's own CLI, through C3Code's hook (POST /hook). Each is
 *                   turned into a fact (contracts HookFact) and handed to the team rules;
 *                   the call itself, with its prompt and tool input, is not kept.
 *   its questions   O6: when the CLI asks for a permission, or is about to run a guarded command,
 *                   the action is saved as an approval, as in chat, and the hook waits: it asks
 *                   for the answer again and again (`answer`). The saved decision is the answer,
 *                   so it is found after a restart too. A request nobody waits for any more is
 *                   withdrawn.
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
import * as Option from "effect/Option"
import * as PubSub from "effect/PubSub"
import * as Queue from "effect/Queue"
import * as Semaphore from "effect/Semaphore"
import {
  type ApprovalRequest,
  type Command,
  type HookFact,
  REQUEST_TEXT_MAX,
  type TerminalAsk,
} from "@c3code/contracts"
import { type Agent, approvedGuard, guardedBy, openAsks, own } from "@c3code/core"
import { redact } from "./approvals/answer.ts"
import { StatusScanner } from "./programStatus.ts"
import { hashToken, TeamStore } from "./store/TeamStore.ts"

/** One call of the hook, as it came. */
export interface HookCall {
  readonly id: string
  /** The CLI that called: not always this launch's own, since an agent can run another one. */
  readonly provider: string
  readonly body: string
  readonly at: string
  /** O6: the hook can wait for the user's answer. */
  readonly canWait: boolean
}

/** O6: what a hook call is about to do. `Question`: its CLI asks for permission (contracts TerminalAsk). */
export type HookAsk =
  | {
      readonly _tag: "Question"
      readonly open: boolean
      /**
       * False when the CLI's own reviewer answers it, not the user: C3Code then only passes on
       * the user's approval of the same guarded command, and otherwise says nothing.
       */
      readonly forUser: boolean
      readonly session: string
      readonly request: ApprovalRequest
    }
  /** `command`: in full, also where the request shows only its start. */
  | { readonly _tag: "Command"; readonly command: string; readonly request: ApprovalRequest }

export interface HookAnswer {
  readonly ask: TerminalAsk
  /** "none": nobody answered, so nothing is approved. */
  readonly answer: "approved" | "declined" | "none"
  readonly note: string | null
}

/**
 * What the hook is told.
 *   Taken       nothing: it ends without a word
 *   Reply       print this
 *   Wait        the user is being asked: ask for the answer, and print `otherwise` if none comes
 *   Unreadable  not a call of the hook, or nothing known to wait for
 *   Unknown     no running launch has this token
 */
export type HookOutcome =
  | { readonly _tag: "Taken" | "Unreadable" | "Unknown" }
  | { readonly _tag: "Reply"; readonly text: string }
  | { readonly _tag: "Wait"; readonly otherwise: string }

export interface WatchedLaunch {
  readonly teamId: string
  readonly agentId: string
  readonly launchId: string
  /** The launch's hook token. Only its hash is kept here. */
  readonly token: string
  readonly provider: string
  /** What a call of this CLI's hook means, or null when nothing (runtime/providers). */
  readonly fact: (payload: unknown) => HookFact | null
  /** O6: these three as in HookDefinition (runtime/terminal/hooks.ts), for the CLI that called. */
  readonly action: (payload: unknown) => ApprovalRequest | null
  readonly ask: (provider: string, payload: unknown) => HookAsk | null
  readonly reply: (provider: string, answer: HookAnswer) => string
  /** O6: the commands that need the user's approval in every mode. */
  readonly guarded: ReadonlyArray<string>
  /** Takes the calls that waited while no server answered, oldest first. */
  readonly waiting: () => ReadonlyArray<Omit<HookCall, "canWait">>
}

export class TerminalWatch extends Context.Service<
  TerminalWatch,
  {
    readonly watch: (launch: WatchedLaunch) => void
    readonly forget: (launchId: string) => void
    /** One hook call. */
    readonly hook: (token: string, call: HookCall) => Effect.Effect<HookOutcome>
    /** O6: the answer to an earlier call that was told to wait. Answers "Wait" again after a few seconds. */
    readonly answer: (token: string, call: Pick<HookCall, "id" | "provider">) => Effect.Effect<HookOutcome>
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
/** O6: how long one request for an answer is held. Short, because a stopping server waits for it. */
export const ANSWER_HELD_MS = 4_000
/**
 * O6: after this many looks (WAITING_EVERY_MS apart) without a hook asking for the answer,
 * nothing waits for it. Counted in looks, so a Mac that slept does not skip them.
 */
const MISSED_LOOKS = 5

const TAKEN: HookOutcome = { _tag: "Taken" }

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
        /** O6: the open requests by key, and how many looks passed since a hook asked. */
        readonly missed: Map<string, number>
        /** O6: guarded commands whose approval also answered the CLI's own question. */
        readonly passed: Set<string>
        /** Requests left open by an earlier server are still to be added to `missed`. */
        adopted: boolean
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

    const load = (teamId: string) => Effect.orDie(store.load(teamId))

    /** Saves what a call says about the agent's state. */
    const record = Effect.fnUntraced(function* (launchId: string, call: HookCall, payload: unknown) {
      const launch = launches.get(launchId)!
      // Another kind of agent, started by this one.
      if (call.provider !== launch.provider) return
      const fact = launch.fact(payload)
      if (fact === null) return
      const { teamId, agentId } = launch
      const before = yield* agentOf(teamId, agentId)
      const action = fact._tag === "ToolEnd" ? launch.action(payload) : null
      yield* system(teamId, {
        _tag: "RecordHook",
        agentId,
        launchId,
        at: call.at,
        fact,
        ...(action === null ? {} : { action: redact(action, []) }),
      })
      const known = before?.activity?.session ?? null
      if (fact._tag === "Prompt" && before !== undefined && (known === null || known === fact.session)) {
        const keys = keysOf(launchId)
        if (before.draft && keys.afterEnter) yield* system(teamId, { _tag: "RecordDraft", agentId, launchId })
        else keys.afterEnter = false
      }
    })

    const take = Effect.fnUntraced(function* (launchId: string, call: HookCall) {
      const launch = launches.get(launchId)
      if (launch === undefined) return { _tag: "Unknown" } as const
      let payload: unknown
      try {
        payload = JSON.parse(call.body)
      } catch {
        return { _tag: "Unreadable" } as const
      }
      const { teamId, agentId } = launch
      const asked = call.canWait ? launch.ask(call.provider, payload) : null
      const request = asked === null ? null : redact(asked.request, [])
      if (asked?._tag === "Question") {
        // Only for a CLI that cannot allow a command before it runs: the user approved this one already.
        // Two commands cut at the same length can look the same, so a cut one is asked about again.
        const whole = (asked.request.command?.length ?? 0) < REQUEST_TEXT_MAX
        const guard = whole ? approvedGuard(yield* load(teamId), launchId, request!) : undefined
        if (guard !== undefined && !launch.passed.has(guard.id)) {
          launch.passed.add(guard.id)
          const ask = { _tag: "Question" as const, open: asked.open }
          return { _tag: "Reply", text: launch.reply(call.provider, { ask, answer: "approved", note: null }) } as const
        }
      }
      // A call sent again (the answer to the first came too late) counts once, but still gets its answer.
      if (!launch.seen.has(call.id)) {
        launch.seen.add(call.id)
        if (launch.seen.size > REMEMBERED) launch.seen.delete(launch.seen.values().next().value!)
        yield* record(launchId, call, payload)
      }
      if (asked === null || (asked._tag === "Question" && !asked.forUser)) return TAKEN

      let ask: TerminalAsk
      if (asked._tag === "Question") {
        // An agent this one runs has no question in this terminal.
        const session = (yield* agentOf(teamId, agentId))?.activity?.session ?? null
        if (call.provider !== launch.provider || session !== asked.session) return TAKEN
        ask = { _tag: "Question", open: asked.open }
      } else {
        const entry = guardedBy(asked.command, launch.guarded)
        if (entry === null) return TAKEN
        ask = { _tag: "Guarded", entry }
      }
      const otherwise = launch.reply(call.provider, { ask, answer: "none", note: null })
      const saved = yield* system(teamId, {
        _tag: "RequestApproval",
        agentId,
        launchId,
        key: call.id,
        request: request!,
        ask,
      })
      // The user cannot be asked now, for example because the team is stopping.
      if (saved === undefined) return otherwise === "" ? TAKEN : ({ _tag: "Reply", text: otherwise } as const)
      launch.missed.set(call.id, 0)
      return { _tag: "Wait", otherwise } as const
    })

    const byHash = (token: string) => {
      const launchId = byToken.get(hashToken(token))
      return launchId === undefined ? undefined : launches.get(launchId)
    }

    const answer = Effect.fnUntraced(function* (token: string, { id, provider }: Pick<HookCall, "id" | "provider">) {
      const launch = byHash(token)
      if (launch === undefined) return { _tag: "Unknown" } as const
      const { teamId, launchId } = launch
      const find = Effect.map(load(teamId), (team) =>
        team.approvals.find((a) => a.launchId === launchId && a.key === id && a.ask !== undefined),
      )
      if (launch.missed.has(id)) launch.missed.set(id, 0)
      // Subscribed before the first look, so a decision made in between is not missed.
      const settled = Effect.gen(function* () {
        const events = yield* PubSub.subscribe(store.committed)
        let approval = yield* find
        while (approval?.state === "pending") {
          const { event } = yield* PubSub.take(events)
          if (
            (event._tag === "ApprovalDecided" || event._tag === "ApprovalSettled") &&
            event.approvalId === approval.id
          )
            approval = yield* find
        }
        return approval
      }).pipe(Effect.scoped, Effect.timeoutOption(ANSWER_HELD_MS))
      const outcome = yield* settled
      if (launch.missed.has(id)) launch.missed.set(id, 0)
      if (Option.isNone(outcome)) return { _tag: "Wait", otherwise: "" } as const
      const approval = outcome.value
      if (approval?.ask === undefined) return { _tag: "Unreadable" } as const
      launch.missed.delete(id)
      const given = approval.state === "approved" ? "approved" : approval.state === "denied" ? "declined" : "none"
      const text = launch.reply(provider, { ask: approval.ask, answer: given, note: approval.note })
      return text === "" ? TAKEN : ({ _tag: "Reply", text } as const)
    })

    /** Withdraws the requests no hook waits for: the CLI stopped it, or it gave up. */
    const look = Effect.fnUntraced(function* (launchId: string) {
      const launch = launches.get(launchId)
      if (launch === undefined) return
      const { teamId, agentId, missed } = launch
      if (!launch.adopted) {
        launch.adopted = true
        for (const { key } of openAsks(yield* load(teamId), launchId)) if (!missed.has(key)) missed.set(key, 0)
      }
      for (const [key, looks] of missed) {
        if (looks < MISSED_LOOKS) missed.set(key, looks + 1)
        else {
          missed.delete(key)
          yield* system(teamId, { _tag: "WithdrawApproval", agentId, launchId, key })
        }
      }
    })

    /** The calls that waited come first: they are older than any that arrives now. */
    const drain = Effect.fnUntraced(function* (launchId: string) {
      // Their hooks have ended, so nothing can be answered.
      for (const call of launches.get(launchId)?.waiting() ?? []) yield* take(launchId, { ...call, canWait: false })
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
          Effect.forEach(
            [...launches.values()],
            (l) => l.intake.withPermits(1)(Effect.andThen(drain(l.launchId), look(l.launchId))),
            { discard: true },
          ),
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
          missed: new Map(),
          passed: new Set(),
          adopted: false,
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
          const launch = byHash(token)
          if (launch === undefined) return Effect.succeed<HookOutcome>({ _tag: "Unknown" })
          return launch.intake.withPermits(1)(Effect.andThen(drain(launch.launchId), take(launch.launchId, call)))
        }),
      answer,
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
          // O6: while the CLI waits for C3Code, its question is not in the terminal yet.
          const asks = openAsks(yield* load(teamId), launchId).filter((a) => a.ask?._tag === "Question")
          const shown = asks.filter((a) => a.ask?._tag === "Question" && a.ask.open)
          // A permission question closes at once; its tool then runs, maybe for long.
          if (asks.length === shown.length && keys.answered !== activity.at) {
            if (pressed === "\x1b" || /[\r0-9]/.test(pressed)) {
              keys.answered = activity.at
              // Answered here first: the card for it goes.
              const key = shown[0]?.key
              if (key !== undefined)
                yield* system(teamId, { _tag: "WithdrawApproval", agentId: agent.id, launchId, key })
            }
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
