import { NoteRejected } from "@m0/contracts"
import { describe, expect, it } from "@effect/vitest"
import * as Chunk from "effect/Chunk"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as SqlClient from "effect/sql/SqlClient"
import * as Stream from "effect/Stream"
import * as NodeSqlite from "node:sqlite"
import * as NoteStore from "../src/NoteStore.ts"
import { command, counts, storeLayer, tempDb } from "./helpers.ts"

describe("SQLite transaction", () => {
  it.live("commits event, projection, receipt and outbox together", () =>
    Effect.gen(function* () {
      const store = yield* NoteStore.NoteStore
      for (const n of [1, 2, 3]) yield* store.submit(command(n))
      expect(yield* counts).toEqual({ events: 3, notes: 3, receipts: 3, outbox: 3, maxSeq: 3 })
      expect(yield* store.checkProjection).toEqual({ events: 3, matches: true })
    }).pipe(Effect.provide(storeLayer(tempDb()))),
  )

  it.live("treats a repeated command id as the same command", () =>
    Effect.gen(function* () {
      const store = yield* NoteStore.NoteStore
      const first = yield* store.submit(command(1))
      const again = yield* store.submit(command(1, "different text"))
      expect(again).toEqual(first)
      expect((yield* counts).events).toBe(1)
    }).pipe(Effect.provide(storeLayer(tempDb()))),
  )

  it.live("rolls back every table when the transaction fails before commit", () =>
    Effect.gen(function* () {
      const store = yield* NoteStore.NoteStore
      const exit = yield* store
        .submit(command(1))
        .pipe(
          Effect.provideService(NoteStore.BeforeCommit, Effect.fail(new NoteRejected({ reason: "injected" }))),
          Effect.exit,
        )
      expect(Exit.isFailure(exit)).toBe(true)
      expect(yield* counts).toEqual({ events: 0, notes: 0, receipts: 0, outbox: 0, maxSeq: 0 })
      // The command id was not used up, and numbering continues from 1.
      expect((yield* store.submit(command(1))).seq).toBe(1)
    }).pipe(Effect.provide(storeLayer(tempDb()))),
  )

  it.live("writes nothing when the decision rejects", () =>
    Effect.gen(function* () {
      const store = yield* NoteStore.NoteStore
      yield* store.submit(command(1))
      const exit = yield* Effect.exit(store.submit(command(2)))
      expect(Exit.isFailure(exit)).toBe(true)
      expect((yield* counts).events).toBe(1)
    }).pipe(Effect.provide(storeLayer(tempDb(), 1))),
  )

  it.live("stops rebuilding on an unknown event (decoding rule 5)", () =>
    Effect.gen(function* () {
      const store = yield* NoteStore.NoteStore
      const sql = yield* SqlClient.SqlClient
      yield* store.submit(command(1))
      const payload = JSON.stringify({ type: "note.renamed", data: { id: "n1", text: "x" } })
      yield* sql`INSERT INTO events (seq, type, payload, command_id, created_at)
        VALUES (2, 'note.renamed', ${payload}, 'future', '2026-12-01T00:00:00.000Z')`
      const exit = yield* Effect.exit(store.checkProjection)
      expect(exit).toMatchObject({ _tag: "Failure" })
      expect(JSON.stringify(exit)).toContain("UnknownEventError")
    }).pipe(Effect.provide(storeLayer(tempDb()))),
  )
})

describe("live updates", () => {
  it.live("sends existing notes, then new ones, with no gap or duplicate", () =>
    Effect.gen(function* () {
      const store = yield* NoteStore.NoteStore
      yield* store.submit(command(1))
      yield* store.submit(command(2))
      const fiber = yield* store.watch(0).pipe(Stream.take(4), Stream.runCollect, Effect.forkChild)
      yield* Effect.sleep("50 millis")
      yield* store.submit(command(3))
      yield* store.submit(command(4))
      const seen = Chunk.toReadonlyArray(Chunk.fromIterable(yield* Fiber.join(fiber))).map((n) => n.seq)
      expect(seen).toEqual([1, 2, 3, 4])
    }).pipe(Effect.provide(storeLayer(tempDb()))),
  )
})

describe("backup", () => {
  it.live("produces a consistent copy; concurrent writes wait and then succeed", () => {
    const dbPath = tempDb()
    const backupPath = `${dbPath}.backup`
    return Effect.gen(function* () {
      const store = yield* NoteStore.NoteStore
      for (let n = 1; n <= 50; n++) yield* store.submit(command(n))
      const writer = yield* Effect.forEach(
        Array.from({ length: 150 }, (_, i) => i + 51),
        (n) => store.submit(command(n)).pipe(Effect.andThen(Effect.yieldNow)),
        { discard: true },
      ).pipe(Effect.forkChild)
      yield* store.backup(backupPath)
      yield* Fiber.join(writer)
      expect((yield* counts).events).toBe(200)

      const copy = new NodeSqlite.DatabaseSync(backupPath, { readOnly: true })
      try {
        const check = copy.prepare("PRAGMA integrity_check").get() as { integrity_check: string }
        expect(check.integrity_check).toBe("ok")
        const c = copy
          .prepare(
            `SELECT (SELECT COUNT(*) FROM events) AS events, (SELECT COUNT(*) FROM notes) AS notes,
             (SELECT COUNT(*) FROM receipts) AS receipts, (SELECT COUNT(*) FROM outbox) AS outbox`,
          )
          .get() as { events: number; notes: number; receipts: number; outbox: number }
        expect(c.events).toBeGreaterThanOrEqual(50)
        expect([c.notes, c.receipts, c.outbox]).toEqual([c.events, c.events, c.events])
      } finally {
        copy.close()
      }
    }).pipe(Effect.provide(storeLayer(dbPath)))
  })
})
