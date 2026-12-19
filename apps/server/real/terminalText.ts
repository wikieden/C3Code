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
  dispose(): void
  readonly buffer: {
    readonly active: {
      readonly length: number
      getLine(i: number): { translateToString(trimRight: boolean): string } | undefined
    }
  }
}

/** What the terminal shows after `output`, with what scrolled away, drawn by the emulator ptyd uses. */
export const terminalText = (output: string) => {
  const require = createRequire(join(import.meta.dirname, "../../ptyd/package.json"))
  const { Terminal } = require("@xterm/headless") as { Terminal: HeadlessTerminal }
  const terminal = new Terminal({ cols: 120, rows: 32, scrollback: 10_000, allowProposedApi: true, logLevel: "off" })
  return new Promise<string>((done) =>
    terminal.write(output, () => {
      const buffer = terminal.buffer.active
      const lines: Array<string> = []
      for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? "")
      terminal.dispose()
      done(lines.join("\n").replace(/\n+$/, "\n"))
    }),
  )
}

export interface TerminalOutputs {
  /** Each launch's output so far, by launch id. */
  readonly all: () => ReadonlyMap<string, string>
  readonly close: () => void
}

/** Collects the output of every terminal of this ptyd, once there is one. It only reads. */
export const collectOutputs = (socket: string, everyMs = 300): TerminalOutputs => {
  const outputs = new Map<string, { text: string; end: number }>()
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
    for (const { terminalId } of await client.list()) {
      if (outputs.has(terminalId)) continue
      const { start, data } = await client.attach(terminalId, 0)
      outputs.set(terminalId, { text: data, end: start + data.length })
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
    all: () => new Map([...outputs].map(([launchId, { text }]) => [launchId, text])),
    close: () => void (closed = true),
  }
}
