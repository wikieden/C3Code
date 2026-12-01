import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as NoteStore from "../src/NoteStore.ts"

export const tempDb = (name = "m0.db") => join(mkdtempSync(join(tmpdir(), "m0-")), name)

export const storeLayer = (filename: string, maxNotes = 10_000) =>
  NoteStore.layer({ maxNotes }).pipe(Layer.provideMerge(NoteStore.layerSqlite(filename)))

export const counts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ events: number; notes: number; receipts: number; outbox: number; maxSeq: number }>`SELECT
    (SELECT COUNT(*) FROM events) AS events,
    (SELECT COUNT(*) FROM notes) AS notes,
    (SELECT COUNT(*) FROM receipts) AS receipts,
    (SELECT COUNT(*) FROM outbox) AS outbox,
    (SELECT COALESCE(MAX(seq), 0) FROM events) AS maxSeq`
  return rows[0]!
})

export const command = (n: number | string, text = `note ${n}`) => ({
  commandId: `c-${n}`,
  text,
  origin: { source: "web" as const, client: "test" },
})
