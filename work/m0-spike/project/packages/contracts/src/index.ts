/**
 * M0 contracts: the only source of the wire format, shared by server and web.
 * Imports only `effect`, like T3's packages/contracts.
 */
import * as Tool from "effect/ai/Tool"
import * as Toolkit from "effect/ai/Toolkit"
import * as Rpc from "effect/rpc/Rpc"
import * as RpcGroup from "effect/rpc/RpcGroup"
import * as Schema from "effect/Schema"

/** Decoding rule 1: commands reject unknown fields, nested ones included. */
export const StrictParse = { onExcessProperty: "error", errors: "all" } as const

export const NoteSource = Schema.Literals(["web", "mcp"])

export const NoteText = Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(500))

/** A command. `origin` is nested so tests can check nested unknown fields. */
export const AddNote = Schema.Struct({
  commandId: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
  text: NoteText,
  origin: Schema.Struct({
    source: NoteSource,
    client: Schema.String.check(Schema.isMaxLength(64)),
  }),
})
export type AddNote = typeof AddNote.Type

/** Projection row sent to clients. */
export const Note = Schema.Struct({
  seq: Schema.Int,
  id: Schema.String,
  text: Schema.String,
  source: NoteSource,
  createdAt: Schema.String,
})
export type Note = typeof Note.Type

export const ServerInfo = Schema.Struct({
  node: Schema.String,
  sqlite: Schema.String,
  pid: Schema.Int,
})

export class NoteRejected extends Schema.TaggedError<NoteRejected, { readonly brand: unique symbol }>()(
  "NoteRejected",
  {
    reason: Schema.String,
  },
) {}

/**
 * Stored event envelope. Decoding rule 3: unknown fields are kept, also inside
 * `data`, so a newer writer's fields survive an older reader.
 */
const Open = [Schema.Record(Schema.String, Schema.Unknown)] as const
export const EventEnvelope = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    data: Schema.StructWithRest(Schema.Struct({}), Open),
  }),
  Open,
)
export type EventEnvelope = typeof EventEnvelope.Type

export const NoteAddedData = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  source: NoteSource,
})

// ---- RPC -------------------------------------------------------------------

export class M0Rpcs extends RpcGroup.make(
  Rpc.make("AddNote", { payload: AddNote, success: Note, error: NoteRejected }).annotate(Rpc.ParseOptions, StrictParse),
  Rpc.make("WatchNotes", {
    payload: Schema.Struct({ afterSeq: Schema.Int }),
    success: Note,
    stream: true,
  }),
  Rpc.make("ServerInfo", { success: ServerInfo }),
) {}

// ---- MCP -------------------------------------------------------------------

export const ListNotesTool = Tool.make("list_notes", {
  description: "List the most recent notes.",
  parameters: Schema.Struct({
    limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
  }),
  success: Schema.Array(Note),
})
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)

export const AddNoteTool = Tool.make("add_note", {
  description: "Add a note. It appears live in the web page.",
  parameters: Schema.Struct({ text: NoteText }),
  success: Note,
  failure: NoteRejected,
}).annotate(Tool.Strict, true)

export const M0Toolkit = Toolkit.make(ListNotesTool, AddNoteTool)

export { resumeNotes } from "./resume.ts"
