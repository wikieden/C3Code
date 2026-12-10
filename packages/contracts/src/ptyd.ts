/**
 * O1: the protocol between ptyd (apps/ptyd, the process that holds every terminal) and its
 * clients: the server, and later the desktop app. One JSON message per line on a local
 * socket. ptyd knows terminals only, never teams or tasks.
 *
 * Versions (ARCHITECTURE-PLAN 2.1 item 5, after Orca's daemon): any change to these shapes
 * needs a new PTYD_PROTOCOL_VERSION, and a released version never changes. The contracts
 * test holds a fingerprint of every released version and fails on an unversioned change.
 * A client and ptyd agree on a version in Hello/Welcome; with none in common, ptyd answers
 * Refused and closes. Nothing is guessed.
 */
import * as Schema from "effect/Schema"

export const PTYD_PROTOCOL_VERSION = 1
/** Earlier versions this ptyd still speaks. None yet. */
export const PTYD_PREVIOUS_VERSIONS: ReadonlyArray<number> = []

/** Longest line either side accepts; a longer one closes the connection (resource budget). */
export const PTYD_MAX_LINE = 4 * 1024 * 1024

/** A terminal's name, chosen by the client (the server uses the agent's launch id). */
export const TerminalId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/))
const RequestNo = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
/** Columns or rows. */
export const TerminalSize = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }))
/** Signals a client may send to a terminal's whole process group. */
export const PtySignal = Schema.Literals(["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT", "SIGKILL"])
export type PtySignal = typeof PtySignal.Type

export const TerminalInfo = Schema.Struct({
  terminalId: TerminalId,
  pid: Schema.Int,
  file: Schema.String,
  cwd: Schema.String,
  cols: TerminalSize,
  rows: TerminalSize,
  state: Schema.Literals(["running", "exited"]),
  exitCode: Schema.NullOr(Schema.Int),
  signal: Schema.NullOr(Schema.Int),
  startedAt: Schema.String,
  /** Offset just past the last output (characters since the terminal started). */
  end: Schema.Int,
})
export type TerminalInfo = typeof TerminalInfo.Type

/** Client to ptyd. Every message but Hello carries `id`, which the answer repeats. */
export const PtydRequest = Schema.Union([
  Schema.TaggedStruct("Hello", { versions: Schema.Array(Schema.Int) }),
  /** Starts a program in a new terminal. `env` is the whole environment: ptyd adds nothing. */
  Schema.TaggedStruct("Open", {
    id: RequestNo,
    terminalId: TerminalId,
    file: Schema.String,
    args: Schema.Array(Schema.String),
    cwd: Schema.String,
    env: Schema.Record(Schema.String, Schema.String),
    cols: TerminalSize,
    rows: TerminalSize,
  }),
  /**
   * Sends the output kept since `from` (null: all that is kept), then every new output on
   * this connection. Works for a terminal that has exited, until it is forgotten.
   */
  Schema.TaggedStruct("Attach", { id: RequestNo, terminalId: TerminalId, from: Schema.NullOr(Schema.Int) }),
  Schema.TaggedStruct("Detach", { id: RequestNo, terminalId: TerminalId }),
  Schema.TaggedStruct("Write", { id: RequestNo, terminalId: TerminalId, data: Schema.String }),
  Schema.TaggedStruct("Resize", { id: RequestNo, terminalId: TerminalId, cols: TerminalSize, rows: TerminalSize }),
  /** To the terminal's whole process group, so the program's children get it too. */
  Schema.TaggedStruct("Signal", { id: RequestNo, terminalId: TerminalId, signal: PtySignal }),
  /** Drops an exited terminal and its kept output. A running one is refused. */
  Schema.TaggedStruct("Forget", { id: RequestNo, terminalId: TerminalId }),
  Schema.TaggedStruct("List", { id: RequestNo }),
  /** `onlyIfIdle`: stop only when no terminal is running; otherwise hang up every terminal first. */
  Schema.TaggedStruct("Shutdown", { id: RequestNo, onlyIfIdle: Schema.Boolean }),
])
export type PtydRequest = typeof PtydRequest.Type

/** ptyd to client: answers (with `id`) and events. */
export const PtydMessage = Schema.Union([
  Schema.TaggedStruct("Welcome", { version: Schema.Int, daemonId: Schema.String, pid: Schema.Int }),
  Schema.TaggedStruct("Refused", { reason: Schema.String, versions: Schema.Array(Schema.Int) }),
  Schema.TaggedStruct("Ok", { id: RequestNo }),
  Schema.TaggedStruct("Failed", { id: RequestNo, reason: Schema.String }),
  Schema.TaggedStruct("Opened", { id: RequestNo, terminal: TerminalInfo }),
  /**
   * `start`: offset of `data`'s first character. Above the asked `from` when older output
   * was dropped (`truncated`): each terminal keeps a fixed amount.
   */
  Schema.TaggedStruct("Attached", {
    id: RequestNo,
    terminal: TerminalInfo,
    start: Schema.Int,
    data: Schema.String,
    truncated: Schema.Boolean,
  }),
  Schema.TaggedStruct("Listed", { id: RequestNo, terminals: Schema.Array(TerminalInfo) }),
  Schema.TaggedStruct("Stopping", { id: RequestNo, stopping: Schema.Boolean }),
  /** New output of an attached terminal; `offset` is that of its first character. */
  Schema.TaggedStruct("Output", { terminalId: TerminalId, offset: Schema.Int, data: Schema.String }),
  Schema.TaggedStruct("Exited", {
    terminalId: TerminalId,
    exitCode: Schema.NullOr(Schema.Int),
    signal: Schema.NullOr(Schema.Int),
  }),
])
export type PtydMessage = typeof PtydMessage.Type

/** The fingerprint the protocol-version test compares: both directions, as JSON Schema. */
export const ptydProtocolSchema = () =>
  Schema.toJsonSchemaDocument(Schema.Struct({ PtydRequest, PtydMessage }), { onExcessProperty: "error" })
