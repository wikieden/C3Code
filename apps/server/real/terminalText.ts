/** For the real runs' records: what the agents' terminals showed, as text. */
import { createRequire } from "node:module"
import { join } from "node:path"
import { findPtyd, type PtydClient } from "@c3code/ptyd/client"

/** The part of @xterm/headless used here (a dependency of ptyd, not of the server). */
type HeadlessTerminal = new (options: {
  cols: number
  rows: number
  scrollback: number
  allowProposedApi: boolean
  logLevel: "off"
}) => {
  write(data: string, done: () => void): void
  resize(cols: number, rows: number): void
  dispose(): void
  readonly buffer: {
    readonly active: {
      readonly type: "normal" | "alternate"
      readonly length: number
      getLine(i: number): { translateToString(trimRight: boolean): string } | undefined
    }
  }
}

/** A terminal's output, and its sizes: each from this many characters of output on. */
export interface TerminalOutput {
  readonly text: string
  readonly sizes: ReadonlyArray<{ readonly at: number; readonly cols: number; readonly rows: number }>
}

const DEFAULT_SIZE = { at: 0, cols: 120, rows: 32 }
/** Drawn in pieces this long at most, so a screen that soon changes is seen too. */
const PIECE = 2_000
/** Before a full screen is left (its text then goes), and after each whole frame. */
// oxlint-disable-next-line no-control-regex
const FRAMES = /(?=\u001b\[\?(?:1049|1047|47)l)|(?<=\u001b\[\?2026l)/

const pieces = ({ text, sizes }: TerminalOutput) => {
  const out: Array<{ readonly data: string; readonly size: { readonly cols: number; readonly rows: number } | null }> =
    []
  for (const [i, size] of sizes.entries()) {
    out.push({ data: "", size })
    for (const frame of text.slice(size.at, sizes[i + 1]?.at).split(FRAMES))
      for (let from = 0; from < frame.length; from += PIECE)
        out.push({ data: frame.slice(from, from + PIECE), size: null })
  }
  return out
}

/**
 * What the terminal shows after `output`, with what scrolled away, drawn by the emulator ptyd
 * uses. A program that fills the screen (Claude 2.1.352) clears it when it ends, and what scrolls
 * off it is gone (O8's first real run kept nothing of it), so every line its screen showed comes
 * first, once, in the order it appeared.
 */
export const terminalText = async (output: string | TerminalOutput): Promise<string> => {
  const given = typeof output === "string" ? { text: output, sizes: [] } : output
  const sizes = given.sizes[0]?.at === 0 ? given.sizes : [DEFAULT_SIZE, ...given.sizes]
  const require = createRequire(join(import.meta.dirname, "../../ptyd/package.json"))
  const { Terminal } = require("@xterm/headless") as { Terminal: HeadlessTerminal }
  const { cols, rows } = sizes[0]!
  const terminal = new Terminal({ cols, rows, scrollback: 10_000, allowProposedApi: true, logLevel: "off" })
  const lines = () => {
    const buffer = terminal.buffer.active
    return Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true) ?? "")
  }
  const fullScreen = new Set<string>()
  for (const { data, size } of pieces({ text: given.text, sizes })) {
    if (size !== null) terminal.resize(size.cols, size.rows)
    await new Promise<void>((done) => terminal.write(data, done))
    if (terminal.buffer.active.type === "alternate")
      for (const line of lines()) if (line.trim() !== "") fullScreen.add(line)
  }
  const last = lines().join("\n").replace(/\n+$/, "\n")
  terminal.dispose()
  return fullScreen.size === 0
    ? last
    : `[every line its full screen showed, once]\n${[...fullScreen].join("\n")}\n[the screen at the end]\n${last}`
}

export interface TerminalOutputs {
  /** Each launch's output so far, by launch id. */
  readonly all: () => ReadonlyMap<string, TerminalOutput>
  readonly close: () => void
}

/** Collects the output of every terminal of this ptyd, once there is one. It only reads. */
export const collectOutputs = (socket: string, everyMs = 300): TerminalOutputs => {
  const outputs = new Map<string, { text: string; end: number; sizes: Array<TerminalOutput["sizes"][number]> }>()
  let client: PtydClient | null = null
  let closed = false
  const look = async () => {
    if (client === null) {
      const found = await findPtyd(socket)
      if (found === null) return
      client = found
      found.onClose(() => (client = null))
      found.onOutput((terminalId, offset, data) => {
        const output = outputs.get(terminalId)
        if (output === undefined || offset < output.end) return
        output.text += data
        output.end = offset + data.length
      })
    }
    for (const { terminalId, cols, rows } of await client.list()) {
      const known = outputs.get(terminalId)
      if (known !== undefined) {
        // The page that shows a terminal sets its size. Seen a moment late, which the next frame mends.
        const now = known.sizes.at(-1)!
        if (now.cols !== cols || now.rows !== rows) known.sizes.push({ at: known.text.length, cols, rows })
        continue
      }
      const { start, data } = await client.attach(terminalId, 0)
      outputs.set(terminalId, { text: data, end: start + data.length, sizes: [{ at: 0, cols, rows }] })
    }
  }
  const loop = async (): Promise<void> => {
    if (closed) return client?.close()
    // ptyd can be gone or starting; the next look tries again.
    await look().catch(() => {})
    await new Promise((done) => setTimeout(done, everyMs))
    return loop()
  }
  void loop()
  return {
    all: () => new Map([...outputs].map(([launchId, { text, sizes }]) => [launchId, { text, sizes: [...sizes] }])),
    close: () => void (closed = true),
  }
}
