import * as Effect from "effect/Effect"
import * as Schedule from "effect/Schedule"
import * as Stream from "effect/Stream"
import type { Note } from "./index.ts"

/**
 * Keeps a note subscription going across server restarts.
 *
 * Reconnecting the socket does not restart a stream that already failed, so
 * after a connection error this subscribes again from the last note received.
 * Server defects are not typed failures, so they are not retried.
 */
export const resumeNotes = <E, R>(watch: (afterSeq: number) => Stream.Stream<Note, E, R>): Stream.Stream<Note, E, R> =>
  Stream.suspend(() => {
    let lastSeq = 0
    return Stream.suspend(() => watch(lastSeq)).pipe(
      Stream.tap((note) =>
        Effect.sync(() => {
          lastSeq = note.seq
        }),
      ),
      Stream.retry(Schedule.spaced("500 millis")),
    )
  })
