/**
 * When `Enter` in the message box sends (ui-design section 5). While an input method is
 * choosing characters, `Enter` confirms the choice and must not send.
 *
 *   Chrome:  keydown (isComposing: true, keyCode 229) → compositionend
 *   Safari:  compositionend → keydown (isComposing: false, keyCode 229)
 *
 * Both orders are covered: a keydown during composition, with keyCode 229, or in the same
 * moment a composition ended, never sends.
 */
export interface KeyFacts {
  readonly key: string
  readonly shiftKey: boolean
  readonly metaKey: boolean
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly isComposing: boolean
  readonly keyCode: number
  readonly timeStamp: number
}

export type EnterAction = "none" | "send" | "send-now" | "newline"

/** How close to a composition's end a keydown still belongs to it (Safari's order). */
export const COMPOSITION_GRACE_MS = 30

export class EnterGuard {
  private composing = false
  private endedAt = Number.NEGATIVE_INFINITY

  compositionStart(): void {
    this.composing = true
  }

  compositionEnd(timeStamp: number): void {
    this.composing = false
    this.endedAt = timeStamp
  }

  get isComposing(): boolean {
    return this.composing
  }

  decide(key: KeyFacts): EnterAction {
    if (key.key !== "Enter") return "none"
    if (this.composing || key.isComposing || key.keyCode === 229) return "none"
    if (key.timeStamp - this.endedAt < COMPOSITION_GRACE_MS) return "none"
    if (key.shiftKey || key.altKey) return "newline"
    if (key.metaKey || key.ctrlKey) return "send-now"
    return "send"
  }
}
