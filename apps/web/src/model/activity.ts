/**
 * O4: what a terminal agent is doing, for the interface: the state and who reported it
 * (@c3code/core, `shownActivity`), whether it waits for the user, and what the user can do
 * about messages C3Code holds back. Pure functions: the time is an input.
 */
import { type Agent, type Approval, HOOK_SILENCE_MS, type ShownActivity, type Team } from "@c3code/contracts"
import { mayType, shownActivity } from "@c3code/core/activity"

/**
 * A question in the terminal is brought to the user after this long. A CLI that approves an
 * action by itself reports a question for a moment first; that one needs nobody.
 */
export const ASK_SETTLES_MS = 3_000

export interface TerminalState extends ShownActivity {
  /** When it was reported, if the report had a time. */
  readonly at: string | null
  /** The tool an open question is about, by the CLI's own name. */
  readonly tool: string | null
  /** O6: the approval the program waits for, which the user can answer in C3Code. */
  readonly card: Approval | null
  /** A question is open that only the terminal can answer. */
  readonly needsUser: boolean
}

const time = (at: string | null) => (at === null ? 0 : Date.parse(at))

/** Null for an agent that does not run in a terminal now. */
export const terminalState = (
  agent: Agent,
  now: number,
  approvals: ReadonlyArray<Approval> = [],
): TerminalState | null => {
  if (agent.runtime !== "terminal" || agent.process !== "running") return null
  const shown = shownActivity(agent, now)
  const fromHook = shown.source === "hook"
  const at = fromHook ? agent.activity!.at : shown.source === "terminal" ? agent.programStatus!.at : null
  const card = approvals.find((a) => a.launchId === agent.launchId && a.state === "pending" && a.ask !== undefined)
  return {
    ...shown,
    at,
    card: card ?? null,
    tool: fromHook ? agent.activity!.tool : null,
    needsUser: card === undefined && shown.state === "waiting" && now - time(at) >= ASK_SETTLES_MS,
  }
}

/** When the passing of time alone next changes what is shown; null if it does not. */
export const nextActivityChange = (teams: ReadonlyArray<Team>, now: number): number | null => {
  const moments = teams
    .flatMap((team) => Object.values(team.agents))
    .filter((agent) => agent.runtime === "terminal" && agent.process === "running")
    .flatMap((agent) => [agent.activity?.at, agent.programStatus?.at])
    .filter((at) => at != null)
    .flatMap((at) => [time(at) + ASK_SETTLES_MS, time(at) + HOOK_SILENCE_MS])
    .filter((moment) => moment > now)
  return moments.length === 0 ? null : Math.min(...moments)
}

/** Why C3Code types nothing into this terminal now; null if it may. */
export type Holding = "paused" | "question" | "draft" | "working" | "not-known"
export const holding = (agent: Agent, state: TerminalState): Holding | null => {
  // Its turn was interrupted or failed: it goes on when the user says so, here or in the terminal.
  if (agent.paused !== null) return "paused"
  if (mayType(agent)) return null
  if (agent.activity?.state === "waiting") return "question"
  if (agent.activity?.state === "idle") return "draft"
  // Its own hook says it works, and nothing else says otherwise.
  return state.source === "hook" && state.state === "working" ? "working" : "not-known"
}

/**
 * Whether the user is offered to say that the program waits at an empty prompt: when only
 * they can know, or when its hook has reported nothing new for two minutes (an end it never
 * reported would otherwise hold the messages for good). Never while a question is open.
 */
export const canMarkIdle = (agent: Agent, state: TerminalState, now: number): boolean => {
  const why = holding(agent, state)
  if (why === "draft" || why === "not-known") return state.state !== "waiting"
  return why === "working" && now - time(state.at) >= HOOK_SILENCE_MS
}

export const queuedFor = (team: Team, agent: Agent): number =>
  team.messages.filter((m) => m.to === agent.id && m.delivery === "queued").length
