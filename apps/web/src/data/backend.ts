/**
 * What the interface needs from a backend. The real one speaks M5's WebSocket RPC
 * (`C3Rpcs`); the simulated one (development and tests only) answers from fixtures through
 * the same group. The interface code never knows which one it has.
 */
import type {
  ChangesView,
  EventEntry,
  HookAction,
  HookApplied,
  HookChanges,
  HookInfo,
  Provider,
  ProviderInfo,
  TeamSnapshot,
  TerminalFrame,
  TerminalPosition,
  UserRequest,
} from "@c3code/contracts"

export type Request = typeof UserRequest.Type

/** One event, with the time the server committed it (null for events from before M7). */
export type Entry = EventEntry

export type CommandOutcome =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly reason: string }

export type Answer<A> = { readonly ok: true; readonly result: A } | { readonly ok: false; readonly reason: string }

/** Why a watch ended. "session" means the server no longer knows this browser (401). */
export type WatchEnd = { readonly _tag: "closed" } | { readonly _tag: "session" } | { readonly _tag: "error" }

/** Whether the server still knows this browser, asked outside the RPC connection. */
export type Session = "ok" | "gone" | "unreachable"

export interface Backend {
  readonly kind: "server" | "mock"
  readonly session: () => Promise<Session>
  readonly listTeams: () => Promise<ReadonlyArray<string>>
  readonly listProviders: () => Promise<ReadonlyArray<ProviderInfo>>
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
   * The merged result's changes and the current conflict's three versions (M6), read from
   * the repository when asked. Null when the team has no repository.
   */
  readonly getChanges: (teamId: string) => Promise<ChangesView | null>
  /**
   * O2: an agent's terminal, from `from` on (null: all that is kept), then live. The next
   * frame comes only after `onFrame` has finished with the last one. Returns a stop function.
   */
  readonly watchTerminal: (
    target: { readonly teamId: string; readonly agentId: string; readonly from: TerminalPosition | null },
    onFrame: (frame: TerminalFrame) => Promise<void>,
    onEnd: (end: WatchEnd) => void,
  ) => () => void
  /** O7: C3Code's hook in the settings of the CLIs that can run in a terminal here. */
  readonly listHooks: () => Promise<ReadonlyArray<HookInfo>>
  /** Which files would change; nothing is written. */
  readonly planHooks: (provider: Provider, action: HookAction) => Promise<Answer<HookChanges>>
  /** Makes exactly the changes that were shown. */
  readonly applyHooks: (changes: HookChanges) => Promise<Answer<HookApplied>>
  readonly writeTerminal: (request: LaunchTarget & { readonly data: string }) => Promise<CommandOutcome>
  readonly resizeTerminal: (
    request: LaunchTarget & { readonly cols: number; readonly rows: number },
  ) => Promise<CommandOutcome>
}

/** The terminal of one launch of an agent. */
export interface LaunchTarget {
  readonly teamId: string
  readonly agentId: string
  readonly launchId: string
}

let counter = 0
/** A fresh request id for every user action, so a retry of the same click is not doubled. */
export const newRequestId = () => `web-${Date.now().toString(36)}-${(++counter).toString(36)}`
