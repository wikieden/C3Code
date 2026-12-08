/**
 * The user's API: Effect RPC over WebSocket at /rpc (c3code-approach 3.2). Every RPC decodes
 * its payload strictly (decoding rule 1); a test checks that none is missing the annotation.
 * Non-browser clients may also send the same `UserRequest` to POST /user/command.
 */
import * as Rpc from "effect/rpc/Rpc"
import * as RpcGroup from "effect/rpc/RpcGroup"
import * as Schema from "effect/Schema"
import { CommitId, Event, Id, Rejected, RepoPath, StrictParse, TaskId, UserRequest } from "./base.ts"
import { ProviderInfo } from "./capabilities.ts"
import { NoFields } from "./primitives.ts"
import { TeamView } from "./view.ts"

export const TeamSnapshot = Schema.Struct({
  /** The last event's number. A client that reconnects watches from here. */
  seq: Schema.Int,
  team: TeamView,
})
export type TeamSnapshot = typeof TeamSnapshot.Type

/** `at` (M7): when the server committed it, for display only. Null for events saved before M7. */
export const EventEntry = Schema.Struct({ seq: Schema.Int, event: Event, at: Schema.NullOr(Schema.String) })
export type EventEntry = typeof EventEntry.Type

/** Text of one version of a file, cut to a size limit. Null when that side has no such file. */
const FileText = Schema.NullOr(
  Schema.Struct({ text: Schema.String, truncated: Schema.Boolean, binary: Schema.Boolean }),
)

/**
 * M6: the merged result's changes, and the current conflict's three versions of each file.
 * Read from git when asked, never kept in the team's state (the wire budget).
 */
export const ChangesView = Schema.Struct({
  base: Schema.NullOr(CommitId),
  commit: Schema.NullOr(CommitId),
  /** Each changed file, with the tasks whose commits changed it. This is not line attribution. */
  files: Schema.Array(Schema.Struct({ path: RepoPath, status: Schema.String, tasks: Schema.Array(TaskId) })),
  diff: Schema.String,
  truncated: Schema.Boolean,
  conflict: Schema.NullOr(
    Schema.Array(Schema.Struct({ path: RepoPath, base: FileText, ours: FileText, theirs: FileText })),
  ),
})
export type ChangesView = typeof ChangesView.Type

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
  /** M6: the merged result's changes, by task, and the current conflict. */
  Rpc.make("GetChanges", { payload: Schema.Struct({ teamId: Id }), success: ChangesView, error: Rejected }).annotate(
    Rpc.ParseOptions,
    StrictParse,
  ),
  Rpc.make("ListTeams", { payload: NoFields, success: Schema.Array(Id) }).annotate(Rpc.ParseOptions, StrictParse),
  /** Each provider with its declared capabilities, so the UI can show what is unavailable. */
  Rpc.make("ListProviders", { payload: NoFields, success: Schema.Array(ProviderInfo) }).annotate(
    Rpc.ParseOptions,
    StrictParse,
  ),
) {}
