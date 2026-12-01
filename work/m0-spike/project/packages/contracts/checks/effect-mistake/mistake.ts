// Deliberate Effect mistake for M0 check 2. Plain tsc accepts this file;
// effect-tsgo must reject it because the first Effect is created but never run.
import * as Effect from "effect/Effect"

export const program = Effect.gen(function* () {
  Effect.log("this log is created but never runs")
  yield* Effect.log("this one runs")
})
