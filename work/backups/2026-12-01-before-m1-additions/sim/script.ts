/** What a simulated agent does. Tests write this to a file, and C3Code never reads it. */
import type { Plan } from "../src/contracts.ts"

export interface Behavior {
  /** Wait this long in each turn. */
  readonly delayMs?: number
  /** Send every tool call twice at the same time, with the same request id. */
  readonly duplicateCalls?: boolean
  /** Question to ask before submitting. */
  readonly ask?: string
  /** Take the first turn but never finish it. */
  readonly hang?: boolean
  /** Exit in the middle of the first turn. */
  readonly exitMidTurn?: boolean
  readonly ignoreSigterm?: boolean
  /** Keep running after the server closes stdin. */
  readonly ignoreEof?: boolean
  /** After stdin closes, keep trying to submit with the old token. */
  readonly keepCalling?: boolean
  /** Start a child: in this group, in a new group, or a system program that also leaves its parent. */
  readonly child?: "same-group" | "new-group" | "orphaned-system"
}

export interface Script {
  readonly log: string
  readonly plan: Plan
  /** Lead: try to assign a task before proposing the plan, and again while it waits for approval. */
  readonly assignEarly?: boolean
  /** Lead: answers by task id. Any other question goes to the user. */
  readonly answers?: Readonly<Record<string, string>>
  /** Keyed by "lead", "reviewer" or task id. */
  readonly behavior?: Readonly<Record<string, Behavior>>
}

export interface LogEntry {
  readonly at: number
  readonly pid: number
  readonly launchId: string
  readonly role: string
  readonly event: "ready" | "turn" | "call" | "result" | "turn-end" | "child" | "http"
  readonly turnId?: string
  readonly data?: any
}
