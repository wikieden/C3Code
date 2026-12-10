/**
 * What the user types into a terminal, on its way to the server (O2). One request at a time,
 * so keys arrive in the order typed; what is typed meanwhile goes together in the next one.
 * A request that fails is never sent again: part of it may have arrived, and a repeated
 * Enter could run a command twice. What waited behind it is dropped, and the user is told.
 */
import { TERMINAL_WRITE_MAX } from "@c3code/contracts"
import type { CommandOutcome } from "../data/backend.ts"

export class InputQueue {
  private waiting = ""
  private sending = false
  private readonly send: (data: string) => Promise<CommandOutcome>
  private readonly failed: (reason: string) => void

  constructor(send: (data: string) => Promise<CommandOutcome>, failed: (reason: string) => void) {
    this.send = send
    this.failed = failed
  }

  push(data: string): void {
    this.waiting += data
    void this.pump()
  }

  /** Forgets what has not been sent, when the terminal it was meant for is gone. */
  clear(): void {
    this.waiting = ""
  }

  private async pump(): Promise<void> {
    if (this.sending) return
    this.sending = true
    while (this.waiting !== "") {
      let cut = Math.min(this.waiting.length, TERMINAL_WRITE_MAX)
      // Never split a character made of two code units.
      if (/[\uDC00-\uDFFF]/.test(this.waiting.charAt(cut))) cut--
      const data = this.waiting.slice(0, cut)
      this.waiting = this.waiting.slice(cut)
      const outcome = await this.send(data)
      if (!outcome.ok) {
        this.waiting = ""
        this.failed(outcome.reason)
      }
    }
    this.sending = false
  }
}

/**
 * Pasted text as it may enter a terminal. Control characters are removed, except tab and
 * line ends: text copied from a page can hide an escape sequence that ends the paste early
 * and runs what follows as if it were typed.
 */
export const cleanPaste = (text: string): string =>
  // oxlint-disable-next-line no-control-regex
  text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "")
