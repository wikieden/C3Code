/**
 * The side effects (outbox intents) a state asks for. No I/O.
 */
import type { Intent, Team } from "@c3code/contracts"
import { hasEnded, own } from "./team.ts"

/**
 * The side effects a state asks for, each with a key. `decide` emits an intent when its key
 * appears: something that was not wanted before this command is wanted after it. A wanted
 * effect that is already waiting is not asked for twice, and the executor checks the state
 * again before acting, so an intent whose moment has passed does nothing.
 */
const wanted = (team: Team): ReadonlyArray<readonly [string, Intent]> => {
  const out: Array<readonly [string, Intent]> = []
  // Decisions first, as the prototype did, so an answer is written before anything else.
  for (const a of team.approvals) {
    if (a.state === "approved" || a.state === "denied")
      out.push([`answer:${a.id}`, { _tag: "AnswerApproval", approvalId: a.id }])
  }
  for (const agent of Object.values(team.agents)) {
    const { taskId } = agent
    if (
      taskId !== null &&
      own(team.worktrees, agent.id) !== undefined &&
      own(team.results, taskId) !== undefined &&
      own(team.scopes, taskId) === undefined &&
      agent.turn === null
    ) {
      out.push([`scope:${taskId}`, { _tag: "CheckScope", taskId }])
    }
  }
  for (const agent of Object.values(team.agents)) {
    if (team.status === "stopping") {
      // Includes "unknown", because the user asked to stop everything.
      if (!hasEnded(agent.process) && agent.process !== "requested" && agent.launchId !== null) {
        const { launchId, pid } = agent
        out.push([`stop:${agent.id}:${launchId}:${pid}`, { _tag: "StopLaunch", agentId: agent.id, launchId, pid }])
      }
    } else if (team.status === "active") {
      if (agent.process === "requested") out.push([`start:${agent.id}`, { _tag: "StartLaunch", agentId: agent.id }])
      else if (
        agent.process === "running" &&
        agent.launchId !== null &&
        agent.ready &&
        agent.paused === null &&
        agent.turn === null &&
        team.messages.some((m) => m.to === agent.id && m.delivery === "queued")
      ) {
        out.push([
          `send:${agent.id}:${agent.launchId}`,
          { _tag: "SendTurn", agentId: agent.id, launchId: agent.launchId },
        ])
      }
    }
  }
  return out
}

/** The intents whose keys are wanted after the events and were not wanted before them. */
export const intentsFor = (before: Team, after: Team): ReadonlyArray<Intent> => {
  const already = new Set(wanted(before).map(([key]) => key))
  return wanted(after).flatMap(([key, intent]) => (already.has(key) ? [] : [intent]))
}
