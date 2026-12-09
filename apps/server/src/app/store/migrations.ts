/**
 * The database's layout, by version (`PRAGMA user_version`). A database written by a newer
 * C3Code is never opened: an older server could misread what it does not know.
 */
import * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"

const MIGRATIONS: ReadonlyArray<(sql: SqlClient.SqlClient) => Effect.Effect<unknown, unknown>> = [
  // 1: events, projections, receipts, credentials, outbox and raw agent messages.
  (sql) =>
    Effect.all([
      sql`CREATE TABLE events (
        team_id TEXT NOT NULL, seq INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (team_id, seq))`,
      sql`CREATE TABLE projections (team_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, team TEXT NOT NULL)`,
      sql`CREATE TABLE receipts (
        team_id TEXT NOT NULL, actor TEXT NOT NULL, request_id TEXT NOT NULL,
        command_hash TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY (team_id, actor, request_id))`,
      sql`CREATE TABLE credentials (
        token_hash TEXT PRIMARY KEY, team_id TEXT NOT NULL, agent_id TEXT NOT NULL, launch_id TEXT NOT NULL UNIQUE)`,
      sql`CREATE TABLE outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT, team_id TEXT NOT NULL, seq INTEGER NOT NULL,
        payload TEXT NOT NULL, status TEXT NOT NULL)`,
      sql`CREATE INDEX outbox_team_status ON outbox (team_id, status)`,
      sql`CREATE TABLE raw_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, team_id TEXT NOT NULL, agent_id TEXT NOT NULL,
        launch_id TEXT NOT NULL, direction TEXT NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL,
        redactions TEXT NOT NULL)`,
      sql`CREATE INDEX raw_messages_launch ON raw_messages (launch_id, id)`,
    ]),
  // 2 (M7): when each event was committed, for display only. Older events have none.
  (sql) => sql`ALTER TABLE events ADD COLUMN at TEXT`,
]

export const LATEST_VERSION = MIGRATIONS.length

export class NewerDatabase extends Error {}

export const migrate = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    // Every commit reaches the disk before it counts (v0.1 decision, 2026-12-06): approvals
    // and plan decisions must survive a power loss, not only a crash.
    yield* sql`PRAGMA synchronous = FULL`
    yield* sql`PRAGMA foreign_keys = ON`
    const rows = yield* sql<{ readonly user_version: number }>`PRAGMA user_version`
    const version = rows[0]?.user_version ?? 0
    if (version > LATEST_VERSION) {
      return yield* Effect.die(
        new NewerDatabase(`the database is version ${version}; this C3Code reads up to ${LATEST_VERSION}`),
      )
    }
    for (let next = version; next < LATEST_VERSION; next++) {
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* MIGRATIONS[next]!(sql)
          yield* sql.unsafe(`PRAGMA user_version = ${next + 1}`)
        }),
      )
    }
  }).pipe(Effect.orDie)
