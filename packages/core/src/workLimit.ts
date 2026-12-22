/**
 * The limit on one agent's continuous work (ui-design 4.3): how long it has worked without a
 * break, not counting the time it waits for the user. No I/O or clocks: every time is given.
 *
 * The count comes from the saved events and when each was saved, so a restart of C3Code goes
 * on counting. It starts again when the agent's turn ends, or its process does.
 */
import type { Agent, Event, Team } from "@c3code/contracts"
import { evolve } from "./evolve.ts"
import { emptyTeam } from "./team.ts"

/** The default, 30 minutes. Like the number of agents, this is not a spending cap. */
export const MAX_WORK_MS = 30 * 60_000

/**
 * What the count does now: goes on (working), keeps still (waiting for the user), or starts
 * again (idle).
 *
 * In chat a turn is the work. In a terminal the user also gives the agent work directly, and
 * without hooks nothing says that a turn ended, so there the program's own reports decide;
 * with none at all the agent is not counted, because C3Code cannot tell whether it works.
 */
export const workState = (team: Team, agent: Agent): "working" | "waiting" | "idle" => {
  // In an interrupted team, an agent whose terminal outlived the server still works.
  if (team.status === "stopping" || team.status === "stopped") return "idle"
  if (agent.process !== "running" || agent.stopRequested) return "idle"
  const asks = team.approvals.some(
    (a) => a.agentId === agent.id && a.launchId === agent.launchId && a.state === "pending",
  )
  if (agent.runtime !== "terminal") return agent.turn === null ? "idle" : asks ? "waiting" : "working"
  const { activity, programStatus } = agent
  const program = programStatus === null ? null : programStatus.state
  if (activity === null || activity.state === "unknown") {
    if (program === "working") return asks ? "waiting" : "working"
    return program === "blocked" ? "waiting" : "idle"
  }
  if (activity.state === "idle") return "idle"
  if (activity.state === "waiting" || asks) return "waiting"
  // The hooks say it works. A later report that it does not (a question they do not know of,
  // or the user stopped it) holds the count, until either says that it works again.
  const later = programStatus !== null && activity.at !== null && Date.parse(programStatus.at) > Date.parse(activity.at)
  return later && program !== "working" ? "waiting" : "working"
}

export interface WorkClock {
  readonly team: Team
  /** The time of the last event that had one. */
  readonly at: number | null
  /** Agent id to milliseconds worked up to `at`. An idle agent has none. */
  readonly worked: Readonly<Record<string, number>>
}

export const newWorkClock: WorkClock = { team: emptyTeam, at: null, worked: {} }

/** How long each agent that is not idle had worked by `now`. */
export const workedBy = (clock: WorkClock, now: number): Readonly<Record<string, number>> => {
  const passed = clock.at === null ? 0 : Math.max(0, now - clock.at)
  return Object.fromEntries(
    Object.values(clock.team.agents).flatMap((agent) => {
      const state = workState(clock.team, agent)
      if (state === "idle") return []
      return [[agent.id, (clock.worked[agent.id] ?? 0) + (state === "working" ? passed : 0)]]
    }),
  )
}

/** The clock after one saved event. Events from before their time was saved have null: no time passes. */
export const countEvent = (clock: WorkClock, event: Event, at: number | null): WorkClock => {
  const now = at ?? clock.at
  const worked = now === null ? clock.worked : workedBy(clock, now)
  const next: WorkClock = {
    team: evolve(clock.team, event),
    at: now === null ? null : Math.max(now, clock.at ?? now),
    worked,
  }
  // An agent that this event made idle starts again from nothing.
  return { ...next, worked: next.at === null ? {} : workedBy(next, next.at) }
}
