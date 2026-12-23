/**
 * The team's state and the small helpers every rule uses. No I/O.
 */
import { lateHook } from "./activity.ts"
import type { Actor, Agent, Capabilities, Command, Provider, Team } from "@c3code/contracts"

/** What `decide` needs from outside: the capabilities each provider's adapter declares. */
export interface DecideContext {
  readonly capabilities: (provider: Provider) => Capabilities
  /** M6: the server has a repository, so new teams use the Git layer. */
  readonly git?: boolean | undefined
  /** O5-3: whether this provider's own CLI can run in a terminal here. Absent: none can. */
  readonly terminals?: ((provider: Provider) => boolean) | undefined
  /** v0.1.2: for `CreateTeam` with `from`: that task, read in the same transaction. */
  readonly source?: Team | undefined
}

/** Agents besides the lead, including the reviewer. This is not a spending cap. */
export const MAX_AGENTS = 3

type ProcessStatus = Agent["process"]

export const emptyTeam: Team = {
  exists: false,
  goal: "",
  status: "active",
  planVersion: 0,
  pending: null,
  approved: null,
  agents: {},
  questions: [],
  results: {},
  review: null,
  messages: [],
  faults: [],
  approvals: [],
  unapproved: [],
  worktrees: {},
  scopes: {},
  git: null,
  effects: [],
}

/** Looks up saved entries only. `record["constructor"]` would find a built-in instead. */
export const own = <A>(record: Readonly<Record<string, A>>, key: string): A | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

export const hasEnded = (process: ProcessStatus) =>
  process === "stopped" || process === "interrupted" || process === "finished"

/** The current launch of a running agent in an active team. Nothing else may act. */
export const isCurrentAgent = (team: Team, agentId: string, launchId: string): boolean => {
  const agent = own(team.agents, agentId)
  return team.status === "active" && agent?.process === "running" && agent.launchId === launchId
}

/**
 * R1 (ARCHITECTURE-PLAN 2.1 rule 1): why a write arrives too late to count, or null. Every
 * write from or about an agent names the launch it comes from (one launch is one process)
 * and, for a turn, the turn. If that launch or turn is no longer the current one, the write
 * is late: it comes from an earlier process, or from a turn that has ended. The store checks
 * this in the transaction that would save the write, refuses it, and records it as ignored,
 * so a late write never changes newer state.
 */
export const lateReason = (team: Team, actor: Actor, command: Command): string | null => {
  if (actor._tag === "Agent") {
    return isCurrentAgent(team, actor.agentId, actor.launchId) ? null : "this agent session is no longer active"
  }
  if (actor._tag !== "System" || command._tag === "BeginLaunch") return null
  if (!("agentId" in command) || !("launchId" in command)) return null
  const agent = own(team.agents, command.agentId)
  if (agent === undefined) return null
  if (agent.launchId !== command.launchId) return "this is an earlier launch"
  if ((command._tag === "TurnStarted" || command._tag === "TurnEnded") && agent.turn?.id !== command.turnId) {
    return "this is not the current turn"
  }
  if (command._tag === "RecordHook" && lateHook(agent, command.fact)) return "this is the end of an earlier prompt"
  return null
}
