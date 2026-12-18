/**
 * The database's layout, by version (`PRAGMA user_version`). A database written by a newer
 * C3Code is never opened: an older server could misread what it does not know.
 *
 * Every change to the layout is a new migration with a test (ARCHITECTURE-PLAN 11.3), and a
 * database that needs migrating is copied first, next to itself, so no history (events,
 * checkpoints, approvals) is lost if a migration goes wrong.
 */
import * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"
import { chmodSync, existsSync } from "node:fs"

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
  // 3 (R1, R2): writes refused because they came too late; each intent's attempts, last
  // error and when it may be tried again; team views gain the steps waiting for the user.
  (sql) =>
    Effect.all([
      sql`CREATE TABLE late_writes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, team_id TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL,
        command TEXT NOT NULL, agent_id TEXT, launch_id TEXT, reason TEXT NOT NULL)`,
      sql`CREATE INDEX late_writes_team ON late_writes (team_id, id)`,
      sql`ALTER TABLE outbox ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0`,
      sql`ALTER TABLE outbox ADD COLUMN last_error TEXT`,
      sql`ALTER TABLE outbox ADD COLUMN available_at TEXT`,
      sql`UPDATE projections SET team = json_set(team, '$.effects', json('[]'))`,
    ]),
  // 4 (O4): what each terminal agent's hooks and terminal last reported. Older ones reported nothing.
  (sql) => sql`UPDATE projections SET team = json_set(team, '$.agents', json((
    SELECT json_group_object(key, json_set(value, '$.hooks', NULL, '$.activity', NULL,
      '$.draft', json('false'), '$.programStatus', NULL))
    FROM json_each(projections.team, '$.agents'))))`,
  // 5 (O5-2): whether each message's text was shown to its agent. Earlier ones were typed in full.
  (sql) => sql`UPDATE projections SET team = json_set(team, '$.messages', json((
    SELECT coalesce(json_group_array(json_set(value, '$.read', json('true'))), json('[]'))
    FROM json_each(projections.team, '$.messages'))))`,
]

export const LATEST_VERSION = MIGRATIONS.length

export class NewerDatabase extends Error {}

/**
 * Copies the database before it is migrated, with SQLite's own consistent copy. Returns
 * the copy's path, or null for a database that is not a file. The copy is never replaced:
 * if one for this version exists already, the new one gets the time in its name.
 */
const backUp = (sql: SqlClient.SqlClient, version: number) =>
  Effect.gen(function* () {
    const rows = yield* sql<{ readonly name: string; readonly file: string }>`PRAGMA database_list`
    const file = rows.find((row) => row.name === "main")?.file ?? ""
    if (file === "") return null
    const plain = `${file}.v${version}.backup`
    const target = existsSync(plain) ? `${file}.v${version}.${Date.now()}.backup` : plain
    yield* sql`VACUUM INTO ${target}`
    chmodSync(target, 0o600)
    return target
  })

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
    if (version > 0 && version < LATEST_VERSION) {
      const copy = yield* backUp(sql, version)
      if (copy !== null) yield* Effect.logInfo(`database version ${version} copied to ${copy} before migrating`)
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
