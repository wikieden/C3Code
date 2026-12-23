/**
 * One transaction per command: check for a repeat, load the team's projection, decide, then
 * save the events, the new projection, the receipt, the launch credential and the outbox
 * intents together (c3code-approach 3.2). Changes are announced only after commit.
 *
 * The events are the record; the projection is a copy kept for speed. At startup each team
 * is rebuilt from its events and compared with its projection. A team whose events cannot
 * be read, or whose projection differs, is not loaded at all (decoding rule 5).
 */
import { type Actor, type Command, Event, Intent, Rejected, StrictParse, TeamView } from "@c3code/contracts"
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as PubSub from "effect/PubSub"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import type { SqlError } from "effect/sql/SqlError"
import { createHash } from "node:crypto"
import { chmodSync, existsSync } from "node:fs"
import { type DecideContext, decide, emptyTeam, evolve, isCurrentAgent, lateReason, own, type Team } from "@c3code/core"
import { migrate } from "./migrations.ts"
import { type RawEntry, redactRaw } from "./raw.ts"

export interface AgentIdentity {
  readonly teamId: string
  readonly agentId: string
  readonly launchId: string
}

export type StoreError = Rejected | SqlError | Schema.SchemaError

/**
 * An outbox row. `started` means the executor began it; a start is never repeated by itself.
 * `attempts` counts the starts; `availableAt` is when a failed one may be tried again (R2).
 */
export interface OutboxEntry {
  readonly id: number
  readonly teamId: string
  readonly intent: Intent
  readonly attempts: number
  readonly lastError: string | null
  readonly availableAt: string | null
}

/**
 * pending: not begun, or waiting to be tried again. started: begun. done, skipped: finished.
 * failed: it failed every time it was tried (R2). uncertain: it was cut short and may or may
 * not have happened (R3). retired: bound to a launch that a restart ended, so never carried
 * out (R3). Failed and uncertain ones wait for the user's decision in the team view.
 */
export type OutboxStatus = "pending" | "started" | "done" | "skipped" | "failed" | "uncertain" | "retired"

/** R1: a write refused because it named a launch or turn that was no longer current. */
export interface LateWrite {
  readonly at: string
  readonly actor: string
  readonly command: string
  readonly agentId: string | null
  readonly launchId: string | null
  readonly reason: string
}

export class TeamStore extends Context.Service<
  TeamStore,
  {
    /** A repeated request id returns the saved result. System commands have no request id. */
    readonly execute: (
      teamId: string,
      actor: Actor,
      requestId: string | null,
      command: Command,
    ) => Effect.Effect<unknown, StoreError>
    readonly load: (teamId: string) => Effect.Effect<Team, SqlError | Schema.SchemaError>
    /** The team with the number of its last event. */
    readonly snapshot: (teamId: string) => Effect.Effect<{ readonly seq: number; readonly team: Team }, StoreError>
    readonly events: (
      teamId: string,
      afterSeq?: number,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly seq: number; readonly event: Event; readonly at: string | null }>,
      SqlError | Schema.SchemaError
    >
    readonly teamIds: Effect.Effect<ReadonlyArray<string>, SqlError>
    /** Finds who owns a token, but only while that launch is current and running. */
    readonly authenticate: (token: string) => Effect.Effect<AgentIdentity | null, SqlError | Schema.SchemaError>
    /**
     * Finds who owns a token while that launch's processes may still be running, even if the
     * team is stopping. Only for closing its MCP session: an agent that is being stopped
     * closes the session on its way out, and that must not fail (M1 report 10.4: HTTP 401).
     */
    readonly authenticateClosing: (token: string) => Effect.Effect<AgentIdentity | null, SqlError | Schema.SchemaError>
    /** Team ids with new commits. The supervisor is the only reader. */
    readonly changes: Queue.Dequeue<string>
    /** Every committed event, for clients watching a team. */
    readonly committed: PubSub.PubSub<{
      readonly teamId: string
      readonly seq: number
      readonly event: Event
      readonly at: string | null
    }>
    readonly pendingIntents: (
      teamId: string,
    ) => Effect.Effect<ReadonlyArray<OutboxEntry>, SqlError | Schema.SchemaError>
    /** Moves an intent on. Only a pending one can start, so it never runs twice. Each start is counted. */
    readonly markIntent: (id: number, from: OutboxStatus, to: OutboxStatus) => Effect.Effect<boolean, SqlError>
    /**
     * R2: a started intent failed. It goes back to pending (to be tried again at
     * `availableAt`), or to failed or uncertain, with the error.
     */
    readonly holdIntent: (
      id: number,
      to: "pending" | "failed" | "uncertain",
      error: string,
      availableAt: string | null,
    ) => Effect.Effect<boolean, SqlError>
    /** R1: the team's late writes, oldest first. */
    readonly lateWrites: (teamId: string) => Effect.Effect<ReadonlyArray<LateWrite>, SqlError>
    readonly outbox: (
      teamId: string,
    ) => Effect.Effect<ReadonlyArray<OutboxEntry & { readonly status: OutboxStatus }>, SqlError | Schema.SchemaError>
    /**
     * Saves raw agent messages, after removing the given secrets (decoding rule 2). Saved
     * before they are decoded, so what C3Code acted on can always be looked at again.
     */
    readonly saveRaw: (
      entries: ReadonlyArray<RawEntry>,
      secrets: ReadonlyArray<string>,
    ) => Effect.Effect<void, SqlError>
    readonly raw: (
      launchId: string,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly direction: RawEntry["direction"]; readonly text: string; readonly redactions: string }>,
      SqlError
    >
    /** Teams that could not be loaded at startup, with the reason. They are never acted on. */
    readonly unreadable: ReadonlyMap<string, string>
  }
>()("c3code/TeamStore") {}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex")

/** JSON with sorted keys, so the same content always has the same hash. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  )

/**
 * Whose request ids a receipt belongs to. An agent that resumes its session keeps its ids
 * across launches, so a call it sends again after a restart gets the saved result. An agent
 * that starts a new session after a stop or restart (M1 report 10.3, item 2) does not
 * remember its earlier ids and may make up the same one, so each launch has its own.
 */
const actorKey = (team: Team, actor: Actor) => {
  if (actor._tag !== "Agent") return actor._tag.toLowerCase()
  const agent = own(team.agents, actor.agentId)
  return agent !== undefined && !agent.capabilities.resumesSession
    ? `agent:${actor.agentId}:${actor.launchId}`
    : `agent:${actor.agentId}`
}

const EventJson = Schema.fromJsonString(Event)
const decodeEvent = Schema.decodeUnknownEffect(EventJson, StrictParse)
const encodeEvent = Schema.encodeEffect(EventJson, StrictParse)
const TeamJson = Schema.fromJsonString(TeamView)
const decodeTeam = Schema.decodeUnknownEffect(TeamJson, StrictParse)
const encodeTeam = Schema.encodeEffect(TeamJson, StrictParse)
const IntentJson = Schema.fromJsonString(Intent)
const decodeIntent = Schema.decodeUnknownEffect(IntentJson, StrictParse)
const encodeIntent = Schema.encodeEffect(IntentJson, StrictParse)

export const layer = (context: DecideContext) =>
  Layer.effect(
    TeamStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate(sql)
      const changes = yield* Queue.unbounded<string>()
      const committed = yield* PubSub.unbounded<{
        readonly teamId: string
        readonly seq: number
        readonly event: Event
        readonly at: string | null
      }>()

      const events = Effect.fn("TeamStore.events")(function* (teamId: string, afterSeq = 0) {
        const rows = yield* sql<{
          readonly seq: number
          readonly payload: string
          readonly at: string | null
        }>`SELECT seq, payload, at FROM events
          WHERE team_id = ${teamId} AND seq > ${afterSeq} ORDER BY seq`
        return yield* Effect.forEach(rows, (row) =>
          Effect.map(decodeEvent(row.payload), (event) => ({ seq: row.seq, event, at: row.at })),
        )
      })

      // Rebuild every team from its events and compare with its saved projection.
      const unreadable = new Map<string, string>()
      const teams = yield* sql<{ readonly team_id: string; readonly seq: number; readonly team: string }>`
        SELECT team_id, seq, team FROM projections ORDER BY team_id`
      for (const row of teams) {
        const problem = yield* Effect.gen(function* () {
          const list = yield* events(row.team_id)
          const rebuilt = list.reduce((team, entry) => evolve(team, entry.event), emptyTeam)
          const saved = yield* decodeTeam(row.team)
          if (list.at(-1)?.seq !== row.seq) return "the projection is not at the last event"
          return canonical(saved) === canonical(rebuilt) ? null : "the projection differs from the events"
        }).pipe(Effect.catchTag("SchemaError", (error) => Effect.succeed(`an event cannot be read: ${error.message}`)))
        if (problem !== null) unreadable.set(row.team_id, problem)
      }

      const snapshot = Effect.fn("TeamStore.snapshot")(function* (teamId: string) {
        const reason = unreadable.get(teamId)
        if (reason !== undefined) return yield* new Rejected({ reason: `this team cannot be loaded: ${reason}` })
        const rows = yield* sql<{ readonly seq: number; readonly team: string }>`SELECT seq, team FROM projections
          WHERE team_id = ${teamId}`
        const row = rows[0]
        if (row === undefined) return { seq: 0, team: emptyTeam }
        return { seq: row.seq, team: yield* decodeTeam(row.team) }
      })
      const load = (teamId: string) =>
        snapshot(teamId).pipe(
          Effect.map((s) => s.team),
          Effect.catchTag("Rejected", (error) => Effect.die(error)),
        )

      const execute = Effect.fn("TeamStore.execute")(function* (
        teamId: string,
        actor: Actor,
        requestId: string | null,
        command: Command,
      ) {
        const hash = createHash("sha256").update(canonical(command)).digest("hex")
        const outcome = yield* sql.withTransaction(
          Effect.gen(function* () {
            const { seq: last, team } = yield* snapshot(teamId)
            // R1: checked first, in this transaction. A write from an earlier launch or an
            // ended turn is refused and recorded, and never changes newer state. This also
            // keeps saved results private: an ended or replaced launch must not read them.
            const late = lateReason(team, actor, command)
            if (late !== null) {
              const agentId = actor._tag === "Agent" ? actor.agentId : "agentId" in command ? command.agentId : null
              const launchId = actor._tag === "Agent" ? actor.launchId : "launchId" in command ? command.launchId : null
              yield* sql`INSERT INTO late_writes (team_id, at, actor, command, agent_id, launch_id, reason)
                VALUES (${teamId}, ${new Date().toISOString()}, ${actor._tag.toLowerCase()}, ${command._tag},
                ${agentId}, ${launchId}, ${late})`
              return { late, result: undefined, saved: [] }
            }
            if (requestId !== null) {
              const rows = yield* sql<{ readonly command_hash: string; readonly result: string }>`
                SELECT command_hash, result FROM receipts
                WHERE team_id = ${teamId} AND actor = ${actorKey(team, actor)} AND request_id = ${requestId}`
              const receipt = rows[0]
              if (receipt !== undefined) {
                if (receipt.command_hash !== hash) {
                  return yield* new Rejected({ reason: "this request id was already used for something else" })
                }
                return { late: null, result: JSON.parse(receipt.result) as unknown, saved: [] }
              }
            }
            const from = command._tag === "CreateTeam" ? command.from : undefined
            const source = from === undefined ? undefined : (yield* snapshot(from.team)).team
            const decision = decide(team, actor, command, { ...context, source })
            if (decision._tag === "Rejected") return yield* new Rejected({ reason: decision.reason })
            let seq = last
            let next = team
            const saved: Array<{ readonly seq: number; readonly event: Event; readonly at: string }> = []
            // M7: when the server committed it, for display and for counting work (workLimit.ts); `decide` never reads it.
            const at = new Date().toISOString()
            for (const event of decision.events) {
              // Encode and decode before saving, so an unreadable event can never be stored.
              const payload = yield* encodeEvent(event)
              yield* decodeEvent(payload)
              seq += 1
              yield* sql`INSERT INTO events (team_id, seq, payload, at) VALUES (${teamId}, ${seq}, ${payload}, ${at})`
              saved.push({ seq, event, at })
              next = evolve(next, event)
              if (event._tag === "LaunchStarting") {
                yield* sql`INSERT INTO credentials (token_hash, team_id, agent_id, launch_id)
                  VALUES (${event.tokenHash}, ${teamId}, ${event.agentId}, ${event.launchId})`
              }
            }
            if (saved.length > 0) {
              const projection = yield* encodeTeam(next)
              yield* sql`INSERT INTO projections (team_id, seq, team) VALUES (${teamId}, ${seq}, ${projection})
                ON CONFLICT (team_id) DO UPDATE SET seq = excluded.seq, team = excluded.team`
            }
            for (const intent of decision.intents) {
              const payload = yield* encodeIntent(intent)
              yield* sql`INSERT INTO outbox (team_id, seq, payload, status) VALUES (${teamId}, ${seq}, ${payload}, 'pending')`
            }
            if (requestId !== null) {
              yield* sql`INSERT INTO receipts (team_id, actor, request_id, command_hash, result)
                VALUES (${teamId}, ${actorKey(team, actor)}, ${requestId}, ${hash}, ${JSON.stringify(decision.result)})`
            }
            return { late: null, result: decision.result, saved }
          }),
        )
        if (outcome.late !== null) {
          yield* Effect.logInfo(`late, ignored: ${command._tag} for team ${teamId}: ${outcome.late}`)
          return yield* new Rejected({ reason: outcome.late })
        }
        if (outcome.saved.length > 0) {
          for (const entry of outcome.saved) PubSub.publishUnsafe(committed, { teamId, ...entry })
          Queue.offerUnsafe(changes, teamId)
        }
        return outcome.result
      })

      const identify = (closing: boolean) =>
        Effect.fn("TeamStore.authenticate")(function* (token: string) {
          const rows = yield* sql<{ readonly team_id: string; readonly agent_id: string; readonly launch_id: string }>`
            SELECT team_id, agent_id, launch_id FROM credentials WHERE token_hash = ${hashToken(token)}`
          const row = rows[0]
          if (row === undefined || unreadable.has(row.team_id)) return null
          const team = yield* load(row.team_id)
          const agent = own(team.agents, row.agent_id)
          const current = closing
            ? agent?.launchId === row.launch_id && (agent.process === "running" || agent.process === "starting")
            : isCurrentAgent(team, row.agent_id, row.launch_id)
          return current ? { teamId: row.team_id, agentId: row.agent_id, launchId: row.launch_id } : null
        })

      interface OutboxRow {
        readonly id: number
        readonly payload: string
        readonly status: OutboxStatus
        readonly attempt_count: number
        readonly last_error: string | null
        readonly available_at: string | null
      }
      const outboxRows = Effect.fn("TeamStore.outbox")(function* (teamId: string, status: OutboxStatus | null) {
        const rows =
          status === null
            ? yield* sql<OutboxRow>`SELECT id, payload, status, attempt_count, last_error, available_at
                FROM outbox WHERE team_id = ${teamId} ORDER BY id`
            : yield* sql<OutboxRow>`SELECT id, payload, status, attempt_count, last_error, available_at
                FROM outbox WHERE team_id = ${teamId} AND status = ${status} ORDER BY id`
        return yield* Effect.forEach(rows, (row) =>
          Effect.map(decodeIntent(row.payload), (intent) => ({
            id: row.id,
            teamId,
            intent,
            status: row.status,
            attempts: row.attempt_count,
            lastError: row.last_error,
            availableAt: row.available_at,
          })),
        )
      })

      return TeamStore.of({
        execute,
        load,
        snapshot,
        events,
        changes,
        committed,
        unreadable,
        teamIds: Effect.map(
          sql<{ readonly team_id: string }>`SELECT team_id FROM projections ORDER BY team_id`,
          (rows) => rows.map((row) => row.team_id).filter((id) => !unreadable.has(id)),
        ),
        authenticate: identify(false),
        authenticateClosing: identify(true),
        pendingIntents: (teamId) => outboxRows(teamId, "pending"),
        outbox: (teamId) => outboxRows(teamId, null),
        markIntent: (id, from, to) =>
          Effect.map(
            sql<{ readonly id: number }>`UPDATE outbox
              SET status = ${to}, attempt_count = attempt_count + ${to === "started" ? 1 : 0}
              WHERE id = ${id} AND status = ${from} RETURNING id`,
            (rows) => rows.length === 1,
          ),
        holdIntent: (id, to, error, availableAt) =>
          Effect.map(
            sql<{ readonly id: number }>`UPDATE outbox
              SET status = ${to}, last_error = ${error}, available_at = ${availableAt}
              WHERE id = ${id} AND status = 'started' RETURNING id`,
            (rows) => rows.length === 1,
          ),
        lateWrites: (teamId) =>
          Effect.map(
            sql<{
              readonly at: string
              readonly actor: string
              readonly command: string
              readonly agent_id: string | null
              readonly launch_id: string | null
              readonly reason: string
            }>`SELECT at, actor, command, agent_id, launch_id, reason FROM late_writes
              WHERE team_id = ${teamId} ORDER BY id`,
            (rows) =>
              rows.map((row) => ({
                at: row.at,
                actor: row.actor,
                command: row.command,
                agentId: row.agent_id,
                launchId: row.launch_id,
                reason: row.reason,
              })),
          ),
        saveRaw: (entries, secrets) =>
          sql.withTransaction(
            Effect.forEach(
              entries,
              (entry) => {
                const { text, redactions } = redactRaw(entry.text, secrets)
                return sql`INSERT INTO raw_messages (team_id, agent_id, launch_id, direction, at, text, redactions)
                  VALUES (${entry.teamId}, ${entry.agentId}, ${entry.launchId}, ${entry.direction}, ${entry.at},
                  ${text}, ${JSON.stringify(redactions)})`
              },
              { discard: true },
            ),
          ),
        raw: (launchId) =>
          sql<{ readonly direction: RawEntry["direction"]; readonly text: string; readonly redactions: string }>`
            SELECT direction, text, redactions FROM raw_messages WHERE launch_id = ${launchId} ORDER BY id`,
      })
    }),
  )

/** The database file and its WAL files are readable by this user only (release-plan 2.1). */
const restrictFiles = (filename: string) => {
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(`${filename}${suffix}`)) chmodSync(`${filename}${suffix}`, 0o600)
  }
}

export const layerSqlite = (filename: string, context: DecideContext) =>
  layer(context).pipe(
    Layer.provideMerge(SqliteClient.layer({ filename })),
    Layer.tap(() => Effect.sync(() => restrictFiles(filename))),
  )
