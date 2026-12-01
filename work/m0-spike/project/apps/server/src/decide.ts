/**
 * Pure command decision. No I/O and no Effect services: the caller passes the
 * current state, the time and the new id, so this can be tested on its own.
 */
import type { AddNote } from "@m0/contracts"

export interface State {
  readonly lastSeq: number
  readonly noteCount: number
}

export interface Context {
  readonly now: string
  readonly maxNotes: number
}

export type Decision =
  | {
      readonly _tag: "Accepted"
      readonly seq: number
      readonly event: {
        readonly type: "note.added"
        readonly data: { readonly id: string; readonly text: string; readonly source: "web" | "mcp" }
      }
      readonly outbox: ReadonlyArray<{ readonly kind: "notify" }>
      readonly createdAt: string
    }
  | { readonly _tag: "Rejected"; readonly reason: string }

export const decideAddNote = (state: State, command: AddNote, ctx: Context): Decision => {
  if (state.noteCount >= ctx.maxNotes) {
    return { _tag: "Rejected", reason: `note limit of ${ctx.maxNotes} reached` }
  }
  const seq = state.lastSeq + 1
  return {
    _tag: "Accepted",
    seq,
    event: {
      type: "note.added",
      data: { id: `n${seq}`, text: command.text, source: command.origin.source },
    },
    outbox: [{ kind: "notify" }],
    createdAt: ctx.now,
  }
}
