/**
 * Keeps one page's view of an agent's terminal going (O2): it watches the terminal, gives
 * each piece of output to the screen before asking for the next, and after a lost
 * connection continues from where it stopped. It never starts a terminal.
 */
import type { TerminalFrame, TerminalPosition } from "@c3code/contracts"
import type { Backend } from "../data/backend.ts"
import { InputQueue } from "./input.ts"

export type TerminalStatus =
  | {
      readonly kind: "connecting" | "live" | "reconnecting" | "no-terminal" | "disconnected" | "unavailable" | "session"
    }
  | { readonly kind: "exited"; readonly exitCode: number | null; readonly signal: number | null }

export type Opened = Extract<TerminalFrame, { _tag: "Opened" }>

/** Where the output is shown. Each call ends when the output has been taken in. */
export interface Screen {
  /** `again`: the same terminal that is on the screen already, possibly with a gap. */
  readonly opened: (frame: Opened, again: boolean) => Promise<void>
  readonly print: (data: string) => Promise<void>
  /** Whether the user may type now. (A screen never answers a program's questions: ptyd does, O3.) */
  readonly accept: (input: boolean) => void
  /** Everything printed before the watch began has been shown. */
  readonly caughtUp: (truncated: boolean) => void
}

export const RETRY_MS = 1000
/** Long enough for a program to notice the first of two sizes. */
const NUDGE_MS = 60

export class TerminalFeed {
  private position: TerminalPosition | null = null
  private liveFrom = 0
  private truncated = false
  private closed = false
  private stopWatch: () => void = () => {}
  private retry: ReturnType<typeof setTimeout> | null = null
  private size: { readonly cols: number; readonly rows: number } | null = null
  private sizing = false
  private nudge = false
  private readonly input: InputQueue
  private readonly backend: Backend
  private readonly teamId: string
  private readonly agentId: string
  private readonly screen: Screen
  private readonly status: (status: TerminalStatus) => void

  constructor(
    backend: Backend,
    target: { readonly teamId: string; readonly agentId: string },
    screen: Screen,
    on: { readonly status: (status: TerminalStatus) => void; readonly notSent: (reason: string) => void },
  ) {
    this.backend = backend
    this.teamId = target.teamId
    this.agentId = target.agentId
    this.screen = screen
    this.status = on.status
    this.input = new InputQueue(
      (data) =>
        this.position === null
          ? Promise.resolve({ ok: false, reason: "no terminal" })
          : backend.writeTerminal({ ...target, launchId: this.position.launchId, data }),
      on.notSent,
    )
  }

  start(): void {
    this.status({ kind: "connecting" })
    this.watch()
  }

  close(): void {
    this.closed = true
    this.input.clear()
    this.stopWatch()
    if (this.retry !== null) clearTimeout(this.retry)
  }

  type(data: string): void {
    if (!this.closed) this.input.push(data)
  }

  /** Tells the program its size. Only the newest size matters, so older ones are skipped. */
  resize(cols: number, rows: number): void {
    this.size = { cols, rows }
    if (!this.sizing) void this.sendSize()
  }

  /**
   * Makes a full-screen program draw everything again, after older output was lost: one row
   * less for a moment, then the real size. Programs draw again when their size changes.
   */
  redraw(cols: number, rows: number): void {
    this.nudge = rows > 2
    this.resize(cols, rows)
  }

  private async sendSize(): Promise<void> {
    this.sizing = true
    const send = async (cols: number, rows: number) => {
      if (this.position === null || this.closed) return
      const { teamId, agentId } = this
      await this.backend.resizeTerminal({ teamId, agentId, launchId: this.position.launchId, cols, rows })
    }
    while (this.size !== null && this.position !== null && !this.closed) {
      if (this.nudge) {
        this.nudge = false
        await send(this.size.cols, this.size.rows - 1)
        await new Promise((resume) => setTimeout(resume, NUDGE_MS))
      }
      const size = this.size
      this.size = null
      await send(size.cols, size.rows)
    }
    this.sizing = false
  }

  private watch(): void {
    let over = false
    const stop = this.backend.watchTerminal(
      { teamId: this.teamId, agentId: this.agentId, from: this.position },
      async (frame) => {
        if (this.closed || over) return
        if (frame._tag === "Absent" || frame._tag === "Exited") over = true
        await this.take(frame)
      },
      (end) => {
        if (this.closed || over) return
        over = true
        this.screen.accept(false)
        this.input.clear()
        if (end._tag === "session") return this.status({ kind: "session" })
        this.status({ kind: "reconnecting" })
        this.retry = setTimeout(() => this.watch(), RETRY_MS)
      },
    )
    this.stopWatch = stop
  }

  private async take(frame: TerminalFrame): Promise<void> {
    switch (frame._tag) {
      case "Opened": {
        const again = this.position?.daemonId === frame.daemonId && this.position.launchId === frame.launchId
        // Live output that comes late stays live: the user can always press Ctrl+C.
        if (frame.offset < frame.liveFrom) this.screen.accept(false)
        this.liveFrom = frame.liveFrom
        this.truncated = frame.truncated
        await this.screen.opened(frame, again)
        this.position = {
          daemonId: frame.daemonId,
          launchId: frame.launchId,
          offset: frame.offset + frame.data.length,
        }
        if (this.position.offset >= this.liveFrom) this.live()
        return
      }
      case "Output": {
        const replay = frame.offset < this.liveFrom
        await this.screen.print(frame.data)
        if (this.position !== null) {
          this.position = { ...this.position, offset: frame.offset + frame.data.length }
          if (replay && this.position.offset >= this.liveFrom) this.live()
        }
        return
      }
      case "Exited":
        this.ended()
        return this.status({ kind: "exited", exitCode: frame.exitCode, signal: frame.signal })
      case "Absent":
        this.ended()
        return this.status({ kind: frame.reason })
    }
  }

  private ended(): void {
    this.screen.accept(false)
    this.input.clear()
  }

  private live(): void {
    if (this.closed) return
    this.screen.accept(true)
    this.status({ kind: "live" })
    this.screen.caughtUp(this.truncated)
  }
}
