/**
 * O7: how many agents are running now. A chat agent stops with the server. A terminal agent's
 * program is ptyd's, so ptyd is asked: a program can still run after C3Code lost its launch.
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { TerminalHost } from "./ports.ts"
import { RunningAgents } from "./services.ts"
import { TeamStore } from "./store/TeamStore.ts"

/** The app waits for this answer before it can ask the user, so a ptyd that hangs is not waited for. */
const PTYD_WAIT_MS = 1_500

export const layer = Layer.effect(
  RunningAgents,
  Effect.gen(function* () {
    const store = yield* TeamStore
    const host = yield* TerminalHost

    /** The programs running in ptyd: none when there is no ptyd, null when it did not say. */
    const inTerminals = Effect.tryPromise(async () => {
      const to = await host.find()
      if (to === null) return 0
      try {
        return (await to.list()).filter((t) => t.state === "running").length
      } finally {
        to.close()
      }
    }).pipe(
      Effect.timeoutOption(PTYD_WAIT_MS),
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
    )

    return {
      count: Effect.gen(function* () {
        let chat = 0
        let terminal = 0
        for (const teamId of yield* Effect.orDie(store.teamIds)) {
          for (const agent of Object.values((yield* Effect.orDie(store.load(teamId))).agents)) {
            if (agent.process !== "starting" && agent.process !== "running") continue
            if (agent.runtime === "terminal") terminal++
            else chat++
          }
        }
        return { chat, terminal: (yield* inTerminals) ?? terminal }
      }),
    }
  }),
)
