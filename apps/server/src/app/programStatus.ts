/**
 * O4: reads a program's status reports (OSC 7501) out of its terminal output:
 *
 *   ESC ] 7501 ; key=value:key=value... BEL      (or ESC \ at the end)
 *
 * `state` and `kind` are kept; its other fields (a message, a title) are not. A report with an
 * `id` is about a part of the program, such as a subagent, and is left out. This is the only
 * thing C3Code reads in a terminal's output, and it is only shown (contracts activity.ts):
 * any program that prints to the terminal could write it.
 */
import type { ProgramStatus } from "@c3code/contracts"

type Report = Pick<ProgramStatus, "state" | "kind">

const START = "\x1b]7501;"
/** The longest report; a longer one is not a report. */
const MAX_REPORT = 4096

const STATES: ReadonlySet<string> = new Set(["idle", "working", "blocked", "done", "error"])
const KINDS: ReadonlySet<string> = new Set(["permission", "question", "auth"])

const parse = (text: string): Report | null => {
  const fields = new Map<string, string>()
  for (const field of text.split(":")) {
    const at = field.indexOf("=")
    if (at > 0) fields.set(field.slice(0, at), field.slice(at + 1))
  }
  const state = fields.get("state")
  const kind = fields.get("kind")
  if (state === undefined || !STATES.has(state) || (fields.get("id") ?? "") !== "") return null
  return {
    state: state as Report["state"],
    kind: kind !== undefined && KINDS.has(kind) ? (kind as NonNullable<Report["kind"]>) : null,
  }
}

/** Reads one terminal's output, piece by piece; a report may be split between pieces. */
export class StatusScanner {
  private rest = ""

  /** The last report in this piece, or null. */
  read(data: string): Report | null {
    let text = this.rest + data
    this.rest = ""
    let last: Report | null = null
    for (;;) {
      const at = text.indexOf(START)
      if (at === -1) {
        // The start itself may be cut in two.
        for (let n = Math.min(START.length - 1, text.length); n > 0; n--) {
          if (START.startsWith(text.slice(-n))) {
            this.rest = text.slice(-n)
            break
          }
        }
        return last
      }
      const body = text.slice(at + START.length)
      // eslint-disable-next-line no-control-regex
      const end = /\x07|\x1b/.exec(body)
      if (end === null || (end[0] === "\x1b" && end.index === body.length - 1)) {
        if (body.length <= MAX_REPORT) this.rest = text.slice(at)
        return last
      }
      const complete = end[0] === "\x07" || body[end.index + 1] === "\\"
      if (complete && end.index <= MAX_REPORT) last = parse(body.slice(0, end.index)) ?? last
      text = body.slice(end.index)
    }
  }
}
