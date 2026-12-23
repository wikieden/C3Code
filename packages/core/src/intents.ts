/**
 * The side effects (outbox intents) a state asks for. No I/O.
 */
import { mayType } from "./activity.ts"
import { type Agent, type Intent, isRecordOnly, type Team } from "@c3code/contracts"
import { directInspection, SOLO_TASK, snapshotDue } from "./direct.ts"
import { allMerged, taskGit, wantedMerge } from "./git.ts"
import { hasEnded, own } from "./team.ts"

/** M6: whether the Git layer lets this agent start yet. */
const mayStart = (team: Team, agent: Agent): boolean => {
  const git = team.git
  if (git === null) return true
  // A worker waits for its worktree to be prepared after a conflict rework.
  if (agent.role === "worker" && agent.taskId !== null) return taskGit(git, agent.taskId).prepare === null
  // A reviewer waits for its worktree of the current merged result.
  if (agent.role === "reviewer") {
    return git.review !== null && git.review.status === "ready" && git.review.commit === git.merge.commit
  }
  // The agent of a direct task waits until the repository was checked.
  if (agent.role === "solo") return git.base !== null
  return true
}

/** M6: the Git layer's steps (plan 2.4 to 2.8). */
const wantedGit = (team: Team, out: Array<readonly [string, Intent]>) => {
  const git = team.git
  if (git === null) return
  const pending = team.pending
  if (team.status === "active" && pending !== null && git.inspection?.version !== pending.version) {
    out.push([`inspect:${pending.version}`, { _tag: "InspectRepo", version: pending.version }])
  }
  const direct = directInspection(team)
  if (direct !== null) out.push([`inspect:${direct}`, { _tag: "InspectRepo", version: direct }])
  if (git.base === null) return
  // Before the next message is sent (below), so a snapshot holds the turns up to it.
  if (snapshotDue(team) && git.blocked === null) {
    out.push([`record:${SOLO_TASK}:${taskGit(git, SOLO_TASK).attempt}`, { _tag: "CheckScope", taskId: SOLO_TASK }])
  }
  // Decision 2: a worker's launch ends once it has delivered; a reviewer's once it has reviewed.
  if (team.status === "active") {
    for (const agent of Object.values(team.agents)) {
      const done =
        (agent.role === "worker" && agent.taskId !== null && own(team.results, agent.taskId) !== undefined) ||
        (agent.role === "reviewer" && team.review !== null)
      if (done && agent.process === "running" && agent.launchId !== null && agent.turn === null) {
        const { launchId } = agent
        out.push([`finish:${agent.id}:${launchId}`, { _tag: "FinishLaunch", agentId: agent.id, launchId }])
      }
    }
  }
  for (const taskId of team.approved?.plan.tasks.map((t) => t.taskId) ?? []) {
    const task = taskGit(git, taskId)
    if (task.prepare === "conflict") {
      out.push([`rework:${taskId}:${task.attempt}`, { _tag: "PrepareRework", taskId }])
      continue
    }
    const worker = Object.values(team.agents).find((a) => a.role === "worker" && a.taskId === taskId)
    if (
      worker !== undefined &&
      hasEnded(worker.process) &&
      own(team.results, taskId) !== undefined &&
      task.record === null &&
      git.blocked === null
    ) {
      out.push([`record:${taskId}:${task.attempt}`, { _tag: "CheckScope", taskId }])
    }
  }
  const conflict = git.merge.conflict
  if (git.blocked === null && conflict === null && git.save?.status !== "requested") {
    const merge = wantedMerge(team, git)
    const same =
      merge.length === git.merge.entries.length &&
      merge.every((m, i) => git.merge.entries[i]!.taskId === m.taskId && git.merge.entries[i]!.commit === m.commit)
    if (merge.length > 0 && !same) {
      out.push([`merge:${merge.map((m) => `${m.taskId}@${m.commit}`).join(",")}`, { _tag: "MergeTasks" }])
    }
  }
  if (conflict !== null && conflict.by === "user") {
    if (conflict.path === null)
      out.push([`conflict-worktree:${conflict.at}:${conflict.taskId}`, { _tag: "PrepareConflict" }])
    else if (conflict.request > 0) {
      out.push([`resolve:${conflict.request}`, { _tag: "RecordResolution", request: conflict.request }])
    }
  }
  const commit = git.merge.commit
  const reviewer = own(team.agents, "reviewer")
  if (reviewer !== undefined && commit !== null && git.blocked === null && allMerged(team, git)) {
    // The review worktree is moved to the new result only while no reviewer works in it.
    const idle = reviewer.process === "requested" || hasEnded(reviewer.process)
    if (git.review?.commit !== commit && team.status === "active" && idle) {
      out.push([`review-worktree:${commit}`, { _tag: "PrepareReview", commit }])
    }
    if (
      git.review?.commit === commit &&
      git.review.status === "ready" &&
      team.review !== null &&
      hasEnded(reviewer.process)
    ) {
      out.push([`check-review:${commit}:${reviewer.launchId}`, { _tag: "CheckReview", commit }])
    }
  }
  if (git.save?.status === "requested")
    out.push([`save:${git.save.request}`, { _tag: "SaveBranch", request: git.save.request }])
}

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
  wantedGit(team, out)
  for (const agent of Object.values(team.agents)) {
    const { taskId } = agent
    if (
      team.git === null &&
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
    } else if (agent.stopRequested) {
      // M7: the user, or the work limit, stopped this agent alone. The limit also holds in an
      // interrupted team, where an agent in a terminal may still be working (O3).
      if (!hasEnded(agent.process) && agent.process !== "requested" && agent.launchId !== null) {
        const { launchId, pid } = agent
        out.push([`stop:${agent.id}:${launchId}:${pid}`, { _tag: "StopLaunch", agentId: agent.id, launchId, pid }])
      }
    } else if (team.status === "active") {
      if (agent.process === "requested") {
        if (mayStart(team, agent)) out.push([`start:${agent.id}`, { _tag: "StartLaunch", agentId: agent.id }])
      } else if (
        agent.process === "running" &&
        agent.launchId !== null &&
        agent.ready &&
        agent.paused === null &&
        agent.turn === null &&
        // O4: into a terminal, only while the program is at an empty prompt.
        (agent.runtime !== "terminal" || mayType(agent)) &&
        // O5-2: a message only recorded does not start a turn; it goes with the next one.
        team.messages.some((m) => m.to === agent.id && m.delivery === "queued" && !isRecordOnly(m.kind))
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
