/**
 * A simulated terminal (O2): it keeps what it printed and prints back what is typed. It
 * answers like the server (apps/server/src/app/terminals.ts), one frame at a time, and the
 * tests can drop connections, lose old output, stop ptyd and end the program.
 */
import type { TerminalFrame, TerminalModes, TerminalPosition } from "@c3code/contracts"
import type { CommandOutcome, WatchEnd } from "../src/data/backend.ts"

interface Watcher {
  wake: () => void
  open: boolean
  end: WatchEnd | null
}

const nothing = () => {}

export class MockTerminal {
  readonly launchId: string
  daemonId = "mock-ptyd-1"
  /** Everything typed, and every size asked for, in order. */
  readonly typed: Array<string> = []
  readonly sizes: Array<string> = []
  echo = true
  /** Makes the next write fail, as when the connection is lost in the middle. */
  failWrites = 0
  /** The modes ptyd says the program set (O3); null as from an older ptyd. */
  modes: TerminalModes | null = null
  private kept = ""
  private start = 0
  private exit: { readonly exitCode: number | null; readonly signal: number | null } | null = null
  private gone = false
  private cols = 80
  private rows = 24
  private readonly watchers = new Set<Watcher>()

  constructor(launchId: string) {
    this.launchId = launchId
  }

  print(data: string): void {
    this.kept += data
    this.wakeAll()
  }

  /** Drops output from the front, as ptyd does past its limit. */
  forget(characters: number): void {
    this.start += characters
    this.kept = this.kept.slice(characters)
  }

  finish(exitCode: number | null, signal: number | null): void {
    this.exit = { exitCode, signal }
    this.wakeAll()
  }

  /** ptyd stops, and its terminals with it. */
  stopPtyd(): void {
    this.gone = true
    this.wakeAll()
  }

  /** Every page loses its connection, and may come back. */
  disconnect(): void {
    for (const w of this.watchers) w.end = { _tag: "error" }
    this.wakeAll()
  }

  get watched(): number {
    return this.watchers.size
  }

  write(launchId: string, data: string): CommandOutcome {
    if (launchId !== this.launchId || this.exit !== null || this.gone || this.failWrites > 0) {
      this.failWrites = Math.max(0, this.failWrites - 1)
      return { ok: false, reason: "that launch has ended" }
    }
    this.typed.push(data)
    if (this.echo) this.print(data.replaceAll("\r", "\r\n$ "))
    return { ok: true, result: null }
  }

  resize(launchId: string, cols: number, rows: number): CommandOutcome {
    if (launchId !== this.launchId) return { ok: false, reason: "that launch has ended" }
    this.cols = cols
    this.rows = rows
    this.sizes.push(`${cols}x${rows}`)
    return { ok: true, result: null }
  }

  watch(
    from: TerminalPosition | null,
    onFrame: (frame: TerminalFrame) => Promise<void>,
    onEnd: (end: WatchEnd) => void,
  ): () => void {
    const watcher: Watcher = { wake: nothing, open: true, end: null }
    this.watchers.add(watcher)
    const run = async () => {
      const known = from?.launchId === this.launchId
      if (this.gone) return onFrame({ _tag: "Absent", reason: known ? "disconnected" : "no-terminal" })
      const wanted = known && from.daemonId === this.daemonId ? from.offset : null
      let at = Math.max(wanted ?? this.start, this.start)
      const truncated = at > (wanted ?? 0)
      const data = this.kept.slice(at - this.start)
      const { daemonId, launchId, cols, rows } = this
      const opened = { daemonId, launchId, cols, rows, truncated, reset: wanted === null || truncated }
      at += data.length
      await onFrame({ _tag: "Opened", ...opened, offset: at - data.length, data, modes: this.modes, liveFrom: at })
      while (watcher.open && watcher.end === null) {
        const end = this.start + this.kept.length
        if (end > at) {
          const output = this.kept.slice(Math.max(at, this.start) - this.start)
          at = end
          await onFrame({ _tag: "Output", offset: end - output.length, data: output })
        } else if (this.gone) {
          return onFrame({ _tag: "Absent", reason: "disconnected" })
        } else if (this.exit !== null) {
          return onFrame({ _tag: "Exited", ...this.exit })
        } else {
          await new Promise<void>((done) => (watcher.wake = done))
        }
      }
    }
    setTimeout(() => {
      void run().finally(() => {
        this.watchers.delete(watcher)
        if (watcher.open) onEnd(watcher.end ?? { _tag: "closed" })
      })
    }, 0)
    return () => {
      watcher.open = false
      watcher.wake()
    }
  }

  private wakeAll(): void {
    for (const w of this.watchers) w.wake()
  }
}
