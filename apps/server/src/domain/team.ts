/**
 * The team's state and the small helpers every rule uses. No I/O.
 */
import type { Agent, Capabilities, Provider, Team } from "@c3code/contracts"

/** What `decide` needs from outside: the capabilities each provider's adapter declares. */
export interface DecideContext {
  readonly capabilities: (provider: Provider) => Capabilities
  /** M6: the server has a repository, so new teams use the Git layer. */
  readonly git?: boolean | undefined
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
