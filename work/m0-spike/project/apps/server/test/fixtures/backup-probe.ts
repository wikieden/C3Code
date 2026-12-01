/**
 * Measures whether writes can commit while a backup runs. Not part of the test suite.
 * Usage: node backup-probe.ts. Uses a temporary database of about 200 MB.
 */
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as SqlClient from "effect/sql/SqlClient"
import { rmSync, statSync } from "node:fs"
import { dirname } from "node:path"
import * as NoteStore from "../../src/NoteStore.ts"
import { command, storeLayer, tempDb } from "../helpers.ts"

const dbPath = tempDb()
const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const store = yield* NoteStore.NoteStore
  yield* sql`CREATE TABLE pad (id INTEGER PRIMARY KEY, data BLOB)`
  yield* sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50000)
    INSERT INTO pad (data) SELECT randomblob(4000) FROM n`
  yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`

  const state = { backupDone: false }
  let during = 0
  const start = performance.now()
  const writer = yield* Effect.gen(function* () {
    for (let n = 1; !state.backupDone; n++) {
      yield* store.submit(command(n))
      if (!state.backupDone) during++
      yield* Effect.sleep("1 millis")
    }
  }).pipe(Effect.forkChild)
  yield* Effect.sleep("20 millis")
  const beforeBackup = during
  const backupStart = performance.now()
  yield* store.backup(`${dbPath}.backup`)
  const backupMs = performance.now() - backupStart
  state.backupDone = true
  yield* Fiber.join(writer)
  console.log(
    JSON.stringify({
      dbMB: Math.round(statSync(dbPath).size / 1e6),
      backupMs: Math.round(backupMs),
      commitsBeforeBackup: beforeBackup,
      commitsDuringBackup: during - beforeBackup,
      totalMs: Math.round(performance.now() - start),
    }),
  )
}).pipe(Effect.provide(storeLayer(dbPath)))

Effect.runPromise(program).finally(() => rmSync(dirname(dbPath), { recursive: true, force: true }))
