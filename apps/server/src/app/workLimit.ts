/**
 * Stops an agent that has worked too long without a break (ui-design 4.3). The rules, and what
 * counts as work, are core's (workLimit.ts); this gives them the time.
 *
 * The count is built from the saved events, so it goes on after a restart, when an agent in a
 * terminal may have worked all along. Time the Mac slept is not work: while the server runs,
 * a look that comes far too late shows it. A sleep before the last restart is not known any
 * more, and counts.
 */
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as PubSub from "effect/PubSub"
import { countEvent, MAX_WORK_MS, newWorkClock, type WorkClock, workedBy } from "@c3code/core"
import { Supervisor } from "./executor/Supervisor.ts"
import { TeamStore } from "./store/TeamStore.ts"

const LOOK_EVERY_MS = 5_000

/** The config's `workLimitMinutes` in milliseconds, the default when it is absent, or null when it cannot be used. */
export const limitOf = (minutes: unknown): number | null => {
  if (minutes === undefined) return MAX_WORK_MS
  return typeof minutes === "number" && Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440
    ? minutes * 60_000
    : null
}

/** A look this much later than it should be means the Mac slept. */
const SLEPT_MS = 30_000

/** Turns the time of day into time the Mac was awake, so a difference never holds a sleep. */
export const awakeTime = (everyMs: number) => {
  const sleeps: Array<{ readonly from: number; readonly to: number }> = []
  let last: number | null = null
  return {
    looked: (now: number) => {
      if (last !== null && now - last > everyMs + SLEPT_MS) sleeps.push({ from: last, to: now })
      last = now
    },
    at: (time: number) => sleeps.reduce((awake, { from, to }) => awake - Math.max(0, Math.min(time, to) - from), time),
  }
}

export const layer = (options: { readonly limitMs?: number | undefined } = {}) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      // After it: what the last server left, and hook calls made since, are saved by then.
      yield* Supervisor
      const store = yield* TeamStore
      const limitMs = options.limitMs ?? MAX_WORK_MS
      const everyMs = Math.min(LOOK_EVERY_MS, Math.ceil(limitMs / 10))
      const awake = awakeTime(everyMs)
      const clocks = new Map<string, { readonly seq: number; readonly clock: WorkClock }>()

      // Subscribed before the teams are listed, so none is missed.
      const committed = yield* PubSub.subscribe(store.committed)
      const changed = new Set(yield* Effect.orDie(store.teamIds))
      yield* PubSub.take(committed).pipe(
        Effect.tap(({ teamId }) => Effect.sync(() => changed.add(teamId))),
        Effect.forever,
        Effect.forkScoped,
      )

      const look = Effect.gen(function* () {
        awake.looked(Date.now())
        for (const teamId of changed) {
          changed.delete(teamId)
          const before = clocks.get(teamId) ?? { seq: 0, clock: newWorkClock }
          const events = yield* store
            .events(teamId, before.seq)
            .pipe(Effect.tapError(() => Effect.sync(() => changed.add(teamId))))
          const clock = events.reduce(
            (c, { event, at }) => countEvent(c, event, at === null ? null : awake.at(Date.parse(at))),
            before.clock,
          )
          clocks.set(teamId, { seq: events.at(-1)?.seq ?? before.seq, clock })
        }
        for (const [teamId, { clock }] of clocks) {
          for (const [agentId, ms] of Object.entries(workedBy(clock, awake.at(Date.now())))) {
            const { launchId, turn } = clock.team.agents[agentId]!
            if (ms < limitMs || launchId === null) continue
            yield* Effect.logInfo(`${agentId} of team ${teamId} reached the work limit`)
            yield* (
              store
                .execute(teamId, { _tag: "System" }, null, {
                  _tag: "StopAtWorkLimit",
                  agentId,
                  launchId,
                  turnId: turn?.id ?? null,
                  limitMs,
                })
                // It ended or asked the user in the meantime: the next look counts with that.
                .pipe(
                  Effect.catchTag("Rejected", (error) => Effect.logInfo(`${agentId} was not stopped: ${error.reason}`)),
                )
            )
          }
        }
      })

      yield* Effect.sleep(everyMs).pipe(
        Effect.andThen(look),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logError("could not check how long the agents have worked", cause),
        ),
        Effect.forever,
        Effect.forkScoped,
      )
    }),
  )
