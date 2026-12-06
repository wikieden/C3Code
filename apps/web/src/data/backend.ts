/**
 * What the interface needs from a backend. The real one speaks M5's WebSocket RPC
 * (`C3Rpcs`); the simulated one (development and tests only) answers from fixtures through
 * the same group. The interface code never knows which one it has.
 */
import type { EventEntry, TeamSnapshot, UserRequest } from "@c3code/contracts"
import type { GitAction, GitView } from "./gitShapes.ts"
import type { ProviderEntry } from "./notices.ts"

export type Request = typeof UserRequest.Type

/**
 * One event. `at` is the time the server committed it; M5 does not send it yet (M7 plan
 * 3.2), so the interface shows times only when it is there.
 */
export type Entry = EventEntry & { readonly at?: string | undefined }

export type CommandOutcome =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly reason: string }

/** Why a watch ended. "session" means the server no longer knows this browser (401). */
export type WatchEnd = { readonly _tag: "closed" } | { readonly _tag: "session" } | { readonly _tag: "error" }

/** Whether the server still knows this browser, asked outside the RPC connection. */
export type Session = "ok" | "gone" | "unreachable"

export interface Backend {
  readonly kind: "server" | "mock"
  readonly session: () => Promise<Session>
  readonly listTeams: () => Promise<ReadonlyArray<string>>
  readonly listProviders: () => Promise<ReadonlyArray<ProviderEntry>>
  readonly getTeam: (teamId: string) => Promise<TeamSnapshot>
  /** Every event after `afterSeq`, then new ones. Returns a function that stops watching. */
  readonly watchTeam: (
    teamId: string,
    afterSeq: number,
    onEntry: (entry: Entry) => void,
    onEnd: (end: WatchEnd) => void,
  ) => () => void
  readonly command: (request: Request) => Promise<CommandOutcome>
  /**
   * The Git side of a team (M6). Only the simulated backend has it until M6's contracts
   * exist; the real one returns null, and the interface shows that part as not available yet.
   */
  readonly git: (teamId: string) => Promise<GitView | null>
  /** The user's Git decisions (M6). The real backend refuses them until M6 exists. */
  readonly gitCommand: (teamId: string, action: GitAction) => Promise<CommandOutcome>
}

let counter = 0
/** A fresh request id for every user action, so a retry of the same click is not doubled. */
export const newRequestId = () => `web-${Date.now().toString(36)}-${(++counter).toString(36)}`
