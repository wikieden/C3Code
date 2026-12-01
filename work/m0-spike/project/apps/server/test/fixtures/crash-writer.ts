/**
 * Child process for the crash tests. Usage: node crash-writer.ts <db> <mode>
 *   loop             submit notes forever, printing "committed <seq>" after each commit
 *   mid-transaction  commit 5 notes, then SIGKILL itself inside the 6th transaction
 */
import * as Effect from "effect/Effect"
import * as NoteStore from "../../src/NoteStore.ts"
import { command, storeLayer } from "../helpers.ts"

const [dbPath, mode] = process.argv.slice(2)
if (dbPath === undefined || (mode !== "loop" && mode !== "mid-transaction")) {
  throw new Error("usage: crash-writer.ts <db> loop|mid-transaction")
}

const killNow = Effect.sync(() => {
  process.kill(process.pid, "SIGKILL")
})

const program = Effect.gen(function* () {
  const store = yield* NoteStore.NoteStore
  for (let n = 1; ; n++) {
    if (mode === "mid-transaction" && n === 6) {
      yield* store.submit(command(`${process.pid}-${n}`)).pipe(Effect.provideService(NoteStore.BeforeCommit, killNow))
    }
    const note = yield* store.submit(command(`${process.pid}-${n}`))
    process.stdout.write(`committed ${note.seq}\n`)
    if (mode === "mid-transaction" && n === 5) process.stdout.write("about to crash\n")
  }
}).pipe(Effect.provide(storeLayer(dbPath)))

Effect.runPromise(program).catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`)
  process.exit(1)
})
