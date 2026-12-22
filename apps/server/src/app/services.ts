/**
 * What the application offers the transports (L5), and what it needs from the channel
 * agents talk to it on. Transports import these; the application implements or receives
 * them, so it never imports a transport (ARCHITECTURE-PLAN.md section 2).
 */
import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import type * as Stream from "effect/Stream"
import type {
  Capabilities,
  ChangesView,
  HookAction,
  HookApplied,
  HookChanges,
  HookInfo,
  NoticeId,
  Provider,
  Rejected,
  TerminalFrame,
  TerminalPosition,
  TerminalGate,
  UnavailableReason,
} from "@c3code/contracts"

/** Re-checks an agent's processes. The server supplies the result, never the caller. */
export class Recheck extends Context.Service<
  Recheck,
  { readonly agent: (teamId: string, agentId: string) => Effect.Effect<unknown, Rejected> }
>()("c3code/Recheck") {}

/** M6: the merged result's changes and the current conflict, read from git when asked. */
export class Changes extends Context.Service<
  Changes,
  { readonly get: (teamId: string) => Effect.Effect<ChangesView, Rejected> }
>()("c3code/Changes") {}

/** O2: agents' terminals for the interface, found by team and agent (app/terminals.ts). */
export class Terminals extends Context.Service<
  Terminals,
  {
    readonly watch: (
      teamId: string,
      agentId: string,
      from: TerminalPosition | null,
    ) => Stream.Stream<TerminalFrame, Rejected>
    readonly write: (teamId: string, agentId: string, launchId: string, data: string) => Effect.Effect<void, Rejected>
    readonly resize: (
      teamId: string,
      agentId: string,
      launchId: string,
      cols: number,
      rows: number,
    ) => Effect.Effect<void, Rejected>
  }
>()("c3code/Terminals") {}

/**
 * O7: how many agents would be stopped if C3Code stopped now, for the desktop app's question
 * when the user quits (app/running.ts).
 */
export class RunningAgents extends Context.Service<
  RunningAgents,
  { readonly count: Effect.Effect<{ readonly chat: number; readonly terminal: number }> }
>()("c3code/RunningAgents") {}

/** O7: C3Code's hook in the CLIs' own settings, from the interface (runtime/terminal/agentHooks.ts). */
export class AgentHooks extends Context.Service<
  AgentHooks,
  {
    readonly list: Effect.Effect<ReadonlyArray<HookInfo>>
    /** What would change. Reads only. */
    readonly plan: (provider: Provider, action: HookAction) => Effect.Effect<HookChanges, Rejected>
    /** Makes the changes named by `seen`, and no others. */
    readonly apply: (provider: Provider, action: HookAction, seen: string) => Effect.Effect<HookApplied, Rejected>
  }
>()("c3code/AgentHooks") {}

/** The providers this server knows, with what each declares, for ListProviders. */
export class Providers extends Context.Service<
  Providers,
  {
    /** Those listed for the user. */
    readonly all: ReadonlyArray<Provider>
    readonly configured: ReadonlyArray<string>
    readonly capabilities: (provider: Provider) => Capabilities
    /** M7: what to tell the user before it starts, as fixed codes. */
    readonly notices: (provider: Provider) => ReadonlyArray<NoticeId>
    /** M7: why it cannot be used, or null. */
    readonly unavailable: (provider: Provider) => UnavailableReason | null
    /** O5-3: its own CLI can run in a terminal here. */
    readonly terminal: (provider: Provider) => boolean
    /** O6: what C3Code holds back of an agent in a terminal. */
    readonly terminalGate: TerminalGate
  }
>()("c3code/Providers") {}

/**
 * The channel agents reach C3Code on (step A2). Today it is MCP (transport/mcp.ts); the
 * Orca route replaces it with the `c3code` command. The executor only needs to know which
 * protocol version a launch was using when it got ready.
 */
export class AgentChannel extends Context.Service<
  AgentChannel,
  { readonly versionOf: (launchId: string) => string | null }
>()("c3code/AgentChannel") {}
