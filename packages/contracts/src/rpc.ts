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
import { HookAction, HookApplied, HookChanges, HookInfo } from "./hooks.ts"
import { NoFields, Provider } from "./primitives.ts"
import { TerminalModes, TerminalSize } from "./ptyd.ts"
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

/** Longest text one WriteTerminal may carry; a client splits longer input. */
export const TERMINAL_WRITE_MAX = 64 * 1024

/** Where a client stopped reading a terminal, so a new watch continues without a gap. */
export const TerminalPosition = Schema.Struct({
  daemonId: Schema.String,
  launchId: Schema.String,
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
export type TerminalPosition = typeof TerminalPosition.Type

/**
 * O2: what a watched terminal shows. Terminal output and typed text are never saved as
 * events: ptyd keeps the recent output, and only the watching browser sees it.
 */
export const TerminalFrame = Schema.Union([
  /**
   * The terminal is there. `reset`: clear the screen first; `data` is not the continuation
   * of what the client had. `truncated`: older output was dropped, so `data` may begin in
   * the middle of a screen; ask the program to draw again.
   */
  Schema.TaggedStruct("Opened", {
    daemonId: Schema.String,
    launchId: Schema.String,
    reset: Schema.Boolean,
    truncated: Schema.Boolean,
    cols: Schema.Int,
    rows: Schema.Int,
    offset: Schema.Int,
    data: Schema.String,
    /**
     * O3: the modes the program has set, as ptyd keeps them (null from an older ptyd). When
     * `truncated`, the screen sets them before `data`: the output that set them was dropped.
     */
    modes: Schema.NullOr(TerminalModes),
    /**
     * Output before this offset was printed before the watch began, and the rest is live. A page must not answer
     * questions in it (such as "what is the cursor position?"): the program asked them long
     * ago and would take the answers for typing.
     */
    liveFrom: Schema.Int,
  }),
  Schema.TaggedStruct("Output", { offset: Schema.Int, data: Schema.String }),
  Schema.TaggedStruct("Exited", { exitCode: Schema.NullOr(Schema.Int), signal: Schema.NullOr(Schema.Int) }),
  /**
   * Nothing to show, and the watch ends. "no-terminal": this agent does not run in one.
   * "disconnected": its terminal is gone, because ptyd stopped; nothing is started again.
   * "unavailable": ptyd cannot be reached or speaks another protocol version.
   */
  Schema.TaggedStruct("Absent", { reason: Schema.Literals(["no-terminal", "disconnected", "unavailable"]) }),
])
export type TerminalFrame = typeof TerminalFrame.Type

/** Names a terminal by its agent, so a page reaches no other. `launchId` guards against a newer launch. */
const terminalTarget = { teamId: Id, agentId: Id, launchId: Schema.String }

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
  /** O2: an agent's terminal, from `from` on (null: all that is kept), then live. */
  Rpc.make("WatchTerminal", {
    payload: Schema.Struct({ teamId: Id, agentId: Id, from: Schema.NullOr(TerminalPosition) }),
    success: TerminalFrame,
    error: Rejected,
    stream: true,
  }).annotate(Rpc.ParseOptions, StrictParse),
  /** O2: what the user typed. Refused when that launch is no longer the agent's current one. */
  Rpc.make("WriteTerminal", {
    payload: Schema.Struct({
      ...terminalTarget,
      data: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(TERMINAL_WRITE_MAX)),
    }),
    error: Rejected,
  }).annotate(Rpc.ParseOptions, StrictParse),
  Rpc.make("ResizeTerminal", {
    payload: Schema.Struct({ ...terminalTarget, cols: TerminalSize, rows: TerminalSize }),
    error: Rejected,
  }).annotate(Rpc.ParseOptions, StrictParse),
  Rpc.make("ListTeams", { payload: NoFields, success: Schema.Array(Id) }).annotate(Rpc.ParseOptions, StrictParse),
  /** Each provider with its declared capabilities, so the UI can show what is unavailable. */
  Rpc.make("ListProviders", { payload: NoFields, success: Schema.Array(ProviderInfo) }).annotate(
    Rpc.ParseOptions,
    StrictParse,
  ),
  /** O7: the CLIs that can run in a terminal here, and whether C3Code's hook is installed. Changes nothing. */
  Rpc.make("ListHooks", { payload: NoFields, success: Schema.Array(HookInfo) }).annotate(Rpc.ParseOptions, StrictParse),
  /** O7: which files installing or removing the hook would change. Changes nothing. */
  Rpc.make("PlanHooks", {
    payload: Schema.Struct({ provider: Provider, action: HookAction }),
    success: HookChanges,
    error: Rejected,
  }).annotate(Rpc.ParseOptions, StrictParse),
  /** O7: makes the changes the user was shown (`seen`). Refused when they would be others by now. */
  Rpc.make("ApplyHooks", {
    payload: Schema.Struct({ provider: Provider, action: HookAction, seen: Schema.String }),
    success: HookApplied,
    error: Rejected,
  }).annotate(Rpc.ParseOptions, StrictParse),
) {}
