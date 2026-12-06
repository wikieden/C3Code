/**
 * The user's API: Effect RPC over WebSocket at /rpc (c3code-approach 3.2). Every RPC decodes
 * its payload strictly (decoding rule 1); a test checks that none is missing the annotation.
 * Non-browser clients may also send the same `UserRequest` to POST /user/command.
 */
import * as Rpc from "effect/rpc/Rpc"
import * as RpcGroup from "effect/rpc/RpcGroup"
import * as Schema from "effect/Schema"
import { Event, Id, Rejected, StrictParse, UserRequest } from "./base.ts"
import { ProviderInfo } from "./capabilities.ts"
import { NoFields } from "./primitives.ts"
import { TeamView } from "./view.ts"

export const TeamSnapshot = Schema.Struct({
  /** The last event's number. A client that reconnects watches from here. */
  seq: Schema.Int,
  team: TeamView,
})
export type TeamSnapshot = typeof TeamSnapshot.Type

export const EventEntry = Schema.Struct({ seq: Schema.Int, event: Event })
export type EventEntry = typeof EventEntry.Type

export class C3Rpcs extends RpcGroup.make(
  /** One user command. The result's shape depends on the command (see apps/server/src/domain). */
  Rpc.make("Command", { payload: UserRequest, success: Schema.Unknown, error: Rejected }).annotate(
    Rpc.ParseOptions,
    StrictParse,
  ),
  Rpc.make("GetTeam", { payload: Schema.Struct({ teamId: Id }), success: TeamSnapshot, error: Rejected }).annotate(
    Rpc.ParseOptions,
    StrictParse,
  ),
  /** Every event after `afterSeq`, then new ones as they are committed. */
  Rpc.make("WatchTeam", {
    payload: Schema.Struct({ teamId: Id, afterSeq: Schema.Int }),
    success: EventEntry,
    error: Rejected,
    stream: true,
  }).annotate(Rpc.ParseOptions, StrictParse),
  Rpc.make("ListTeams", { payload: NoFields, success: Schema.Array(Id) }).annotate(Rpc.ParseOptions, StrictParse),
  /** Each provider with its declared capabilities, so the UI can show what is unavailable. */
  Rpc.make("ListProviders", { payload: NoFields, success: Schema.Array(ProviderInfo) }).annotate(
    Rpc.ParseOptions,
    StrictParse,
  ),
) {}
