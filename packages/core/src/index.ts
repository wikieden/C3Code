/**
 * Collaboration rules as pure functions: `decide` turns a command into events and the
 * side effects they ask for (outbox intents), and `evolve` applies events. No I/O, clocks
 * or random values. The store calls `decide` inside its transaction, so every check here
 * holds at commit time, and the events and intents are saved together.
 *
 * The rules never look at a provider's name. What differs between agents comes from the
 * capabilities its adapter declared, saved on the agent when it was requested.
 */
export type { Agent, Approval, Message, ProcessStatus, Question, Team } from "@c3code/contracts"
export { ROLE_COMMANDS, SUPPORTED_MCP, TOOL_COMMANDS, toolsForRole } from "@c3code/contracts"
export { type DecideContext, emptyTeam, hasEnded, isCurrentAgent, lateReason, MAX_AGENTS, own } from "./team.ts"
export { mayType, noResultState, observeHook, shownActivity } from "./activity.ts"
export { approvedGuard, type HookAction, openAsks } from "./asks.ts"
export { evolve } from "./evolve.ts"
export { decide, type Decision, NEW_SESSION_NOTE, UNCERTAIN_NOTE } from "./decide.ts"
export { DEFAULT_GUARDED, guardedBy, guardProblem } from "./guard.ts"
export { countEvent, MAX_WORK_MS, newWorkClock, type WorkClock, workedBy, workState } from "./workLimit.ts"
export {
  directBusy,
  directInspection,
  directUnsavable,
  notStartable,
  snapshotDue,
  recentConversation,
  SOLO_AGENT,
  SOLO_TASK,
} from "./direct.ts"
export { intentsFor } from "./intents.ts"
