/**
 * One transaction per command: check for a repeat, replay the team's events,
 * decide, then save the events, credential and receipt together. Changes are
 * announced only after commit.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import type { SqlError } from "effect/sql/SqlError"
import { createHash } from "node:crypto"
import { type Actor, type Command, Event, Rejected, StrictParse } from "@c3code/contracts"
import { decide, emptyTeam, evolve, isCurrentAgent, own, RESUMES_SESSION, type Team } from "./domain.ts"
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient"

export interface AgentIdentity {
  readonly teamId: string
  readonly agentId: string
  readonly launchId: string
}

export type StoreError = Rejected | SqlError | Schema.SchemaError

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
    readonly events: (teamId: string) => Effect.Effect<ReadonlyArray<Event>, SqlError | Schema.SchemaError>
    readonly teamIds: Effect.Effect<ReadonlyArray<string>, SqlError>
    /** Finds who owns a token, but only while that launch is current and running. */
    readonly authenticate: (token: string) => Effect.Effect<AgentIdentity | null, SqlError | Schema.SchemaError>
    /** Team ids with new commits. The supervisor is the only reader. */
    readonly changes: Queue.Dequeue<string>
  }
>()("m1/TeamStore") {}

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
 * that starts a new session after a stop or restart (plan 4.4) does not remember its
 * earlier ids and may make up the same one, so each launch has its own.
 */
const actorKey = (team: Team, actor: Actor) => {
  if (actor._tag !== "Agent") return actor._tag.toLowerCase()
  const provider = own(team.agents, actor.agentId)?.provider
  return provider !== undefined && !RESUMES_SESSION[provider]
    ? `agent:${actor.agentId}:${actor.launchId}`
    : `agent:${actor.agentId}`
}

const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(Event), StrictParse)
const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(Event), StrictParse)

export const layer = Layer.effect(
  TeamStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`PRAGMA synchronous = NORMAL`
    yield* sql`CREATE TABLE IF NOT EXISTS events (
      team_id TEXT NOT NULL, seq INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (team_id, seq))`
    yield* sql`CREATE TABLE IF NOT EXISTS receipts (
      team_id TEXT NOT NULL, actor TEXT NOT NULL, request_id TEXT NOT NULL,
      command_hash TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY (team_id, actor, request_id))`
    yield* sql`CREATE TABLE IF NOT EXISTS credentials (
      token_hash TEXT PRIMARY KEY, team_id TEXT NOT NULL, agent_id TEXT NOT NULL, launch_id TEXT NOT NULL UNIQUE)`
    const changes = yield* Queue.unbounded<string>()

    const events = Effect.fn("TeamStore.events")(function* (teamId: string) {
      const rows = yield* sql<{ readonly payload: string }>`SELECT payload FROM events
        WHERE team_id = ${teamId} ORDER BY seq`
      return yield* Effect.forEach(rows, (row) => decodeEvent(row.payload))
    })
    const load = (teamId: string) => Effect.map(events(teamId), (list) => list.reduce(evolve, emptyTeam))

    const execute = Effect.fn("TeamStore.execute")(function* (
      teamId: string,
      actor: Actor,
      requestId: string | null,
      command: Command,
    ) {
      const hash = createHash("sha256").update(canonical(command)).digest("hex")
      const outcome = yield* sql.withTransaction(
        Effect.gen(function* () {
          const history = yield* events(teamId)
          const team = history.reduce(evolve, emptyTeam)
          // A saved result is still private: an ended or replaced launch must not read it.
          if (actor._tag === "Agent" && !isCurrentAgent(team, actor.agentId, actor.launchId)) {
            return yield* new Rejected({ reason: "this agent session is no longer active" })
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
              return { result: JSON.parse(receipt.result) as unknown, changed: false }
            }
          }
          const decision = decide(team, actor, command)
          if (decision._tag === "Rejected") return yield* new Rejected({ reason: decision.reason })
          let seq = history.length
          for (const event of decision.events) {
            // Encode and decode before saving, so an unreadable event can never be stored.
            const payload = yield* encodeEvent(event)
            yield* decodeEvent(payload)
            seq += 1
            yield* sql`INSERT INTO events (team_id, seq, payload) VALUES (${teamId}, ${seq}, ${payload})`
            if (event._tag === "LaunchStarting") {
              yield* sql`INSERT INTO credentials (token_hash, team_id, agent_id, launch_id)
                VALUES (${event.tokenHash}, ${teamId}, ${event.agentId}, ${event.launchId})`
            }
          }
          if (requestId !== null) {
            yield* sql`INSERT INTO receipts (team_id, actor, request_id, command_hash, result)
              VALUES (${teamId}, ${actorKey(team, actor)}, ${requestId}, ${hash}, ${JSON.stringify(decision.result)})`
          }
          return { result: decision.result, changed: decision.events.length > 0 }
        }),
      )
      if (outcome.changed) Queue.offerUnsafe(changes, teamId)
      return outcome.result
    })

    return TeamStore.of({
      execute,
      load,
      events,
      changes,
      teamIds: Effect.map(
        sql<{ readonly team_id: string }>`SELECT DISTINCT team_id FROM events ORDER BY team_id`,
        (rows) => rows.map((row) => row.team_id),
      ),
      authenticate: Effect.fn("TeamStore.authenticate")(function* (token: string) {
        const rows = yield* sql<{ readonly team_id: string; readonly agent_id: string; readonly launch_id: string }>`
          SELECT team_id, agent_id, launch_id FROM credentials WHERE token_hash = ${hashToken(token)}`
        const row = rows[0]
        if (row === undefined) return null
        const team = yield* load(row.team_id)
        return isCurrentAgent(team, row.agent_id, row.launch_id)
          ? { teamId: row.team_id, agentId: row.agent_id, launchId: row.launch_id }
          : null
      }),
    })
  }),
)

export const layerSqlite = (filename: string) => layer.pipe(Layer.provideMerge(SqliteClient.layer({ filename })))
