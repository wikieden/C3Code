/**
 * Command → pure decision → one SQLite transaction (event, projection,
 * receipt, outbox) → publish to live subscribers after commit.
 */
import { type AddNote, EventEnvelope, type Note, NoteAddedData, NoteRejected } from "@m0/contracts"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as PubSub from "effect/PubSub"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import type { SqlError } from "effect/sql/SqlError"
import * as Stream from "effect/Stream"
import { decideAddNote } from "./decide.ts"
import * as SqliteClient from "./sqlite/SqliteClient.ts"

export class UnknownEventError extends Schema.TaggedError<UnknownEventError, { readonly brand: unique symbol }>()(
  "UnknownEventError",
  {
    seq: Schema.Int,
    type: Schema.String,
  },
) {}

export interface ProjectionCheck {
  readonly events: number
  readonly matches: boolean
}

/** Test hook: runs inside the transaction after every write, just before commit. */
export const BeforeCommit = Context.Reference<Effect.Effect<void, NoteRejected>>("m0/BeforeCommit", {
  defaultValue: () => Effect.void,
})

export class NoteStore extends Context.Service<
  NoteStore,
  {
    readonly submit: (command: AddNote) => Effect.Effect<Note, NoteRejected | SqlError>
    readonly list: (afterSeq: number, limit: number) => Effect.Effect<ReadonlyArray<Note>, SqlError>
    readonly recent: (limit: number) => Effect.Effect<ReadonlyArray<Note>, SqlError>
    /** Existing notes after `afterSeq`, then live ones, with no gap or duplicate. */
    readonly watch: (afterSeq: number) => Stream.Stream<Note, SqlError>
    /** Rebuilds the projection from events. Unknown events stop it (decoding rule 5). */
    readonly checkProjection: Effect.Effect<ProjectionCheck, UnknownEventError | Schema.SchemaError | SqlError>
    readonly backup: (destination: string) => Effect.Effect<void, SqlError>
  }
>()("m0/NoteStore") {}

interface NoteRow {
  readonly seq: number
  readonly id: string
  readonly text: string
  readonly source: "web" | "mcp"
  readonly created_at: string
}

const toNote = (row: NoteRow): Note => ({
  seq: row.seq,
  id: row.id,
  text: row.text,
  source: row.source,
  createdAt: row.created_at,
})

export const migrate = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  // WAL is enabled by the client. NORMAL loses nothing on an app crash.
  yield* sql`PRAGMA synchronous = NORMAL`
  yield* sql`PRAGMA foreign_keys = ON`
  yield* sql`CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    command_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`
  yield* sql`CREATE TABLE IF NOT EXISTS notes (
    seq INTEGER PRIMARY KEY REFERENCES events(seq),
    id TEXT NOT NULL UNIQUE,
    text TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`
  yield* sql`CREATE TABLE IF NOT EXISTS receipts (
    command_id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL REFERENCES events(seq)
  )`
  yield* sql`CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    seq INTEGER NOT NULL REFERENCES events(seq),
    kind TEXT NOT NULL,
    done_at TEXT
  )`
})

export const layer = (options: { readonly maxNotes: number }) =>
  Layer.effect(
    NoteStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const sqlite = yield* SqliteClient.SqliteClient
      yield* migrate
      const pubsub = yield* PubSub.unbounded<Note>()

      const selectNotes = (afterSeq: number, limit: number) =>
        sql<NoteRow>`SELECT seq, id, text, source, created_at FROM notes
          WHERE seq > ${afterSeq} ORDER BY seq LIMIT ${limit}`.pipe(Effect.map((rows) => rows.map(toNote)))

      const submit = Effect.fn("NoteStore.submit")(function* (command: AddNote) {
        const result = yield* sql.withTransaction(
          Effect.gen(function* () {
            const receipt = yield* sql<{ readonly seq: number }>`SELECT seq FROM receipts
              WHERE command_id = ${command.commandId}`
            const done = receipt[0]
            if (done !== undefined) {
              const rows = yield* sql<NoteRow>`SELECT seq, id, text, source, created_at FROM notes
                WHERE seq = ${done.seq}`
              const row = rows[0]
              if (row === undefined) return yield* Effect.die(`receipt ${command.commandId} has no note`)
              return { note: toNote(row), fresh: false }
            }
            const rows = yield* sql<{ readonly lastSeq: number; readonly noteCount: number }>`SELECT
              (SELECT COALESCE(MAX(seq), 0) FROM events) AS lastSeq,
              (SELECT COUNT(*) FROM notes) AS noteCount`
            const state = rows[0] ?? { lastSeq: 0, noteCount: 0 }
            const now = new Date(yield* Clock.currentTimeMillis).toISOString()
            const decision = decideAddNote(state, command, { now, maxNotes: options.maxNotes })
            if (decision._tag === "Rejected") {
              return yield* new NoteRejected({ reason: decision.reason })
            }
            const { seq, event, createdAt } = decision
            const payload = JSON.stringify(event)
            yield* sql`INSERT INTO events (seq, type, payload, command_id, created_at)
              VALUES (${seq}, ${event.type}, ${payload}, ${command.commandId}, ${createdAt})`
            yield* sql`INSERT INTO notes (seq, id, text, source, created_at)
              VALUES (${seq}, ${event.data.id}, ${event.data.text}, ${event.data.source}, ${createdAt})`
            yield* sql`INSERT INTO receipts (command_id, seq) VALUES (${command.commandId}, ${seq})`
            for (const item of decision.outbox) {
              yield* sql`INSERT INTO outbox (seq, kind) VALUES (${seq}, ${item.kind})`
            }
            yield* yield* BeforeCommit
            const note: Note = { seq, ...event.data, createdAt }
            return { note, fresh: true }
          }),
        )
        // Publish only after commit, so subscribers never see rolled-back notes.
        if (result.fresh) yield* PubSub.publish(pubsub, result.note)
        return result.note
      })

      const watch = (afterSeq: number): Stream.Stream<Note, SqlError> =>
        Stream.unwrap(
          Effect.gen(function* () {
            // Subscribe before reading, so nothing committed in between is lost.
            const subscription = yield* PubSub.subscribe(pubsub)
            const existing = yield* selectNotes(afterSeq, 10_000)
            const last = existing.at(-1)?.seq ?? afterSeq
            return Stream.concat(
              Stream.fromIterable(existing),
              Stream.fromSubscription(subscription).pipe(Stream.filter((note) => note.seq > last)),
            )
          }),
        )

      const decodeEnvelope = Schema.decodeUnknownEffect(Schema.fromJsonString(EventEnvelope))
      const decodeNoteAdded = Schema.decodeUnknownEffect(NoteAddedData)

      const checkProjection = Effect.gen(function* () {
        const events = yield* sql<{ readonly seq: number; readonly payload: string; readonly created_at: string }>`
          SELECT seq, payload, created_at FROM events ORDER BY seq`
        const rebuilt: Array<Note> = []
        for (const row of events) {
          const envelope = yield* decodeEnvelope(row.payload)
          if (envelope.type !== "note.added") {
            return yield* new UnknownEventError({ seq: row.seq, type: envelope.type })
          }
          const data = yield* decodeNoteAdded(envelope.data)
          rebuilt.push({ seq: row.seq, ...data, createdAt: row.created_at })
        }
        const current = yield* selectNotes(0, Number.MAX_SAFE_INTEGER)
        return { events: events.length, matches: JSON.stringify(rebuilt) === JSON.stringify(current) }
      })

      return NoteStore.of({
        submit,
        list: selectNotes,
        recent: (limit) =>
          sql<NoteRow>`SELECT seq, id, text, source, created_at FROM notes ORDER BY seq DESC LIMIT ${limit}`.pipe(
            Effect.map((rows) => rows.map(toNote)),
          ),
        watch,
        checkProjection,
        backup: (destination) => Effect.asVoid(sqlite.backup(destination)),
      })
    }),
  )

export const layerSqlite = (filename: string) => SqliteClient.layer({ filename })
