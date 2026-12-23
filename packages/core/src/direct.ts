/**
 * v0.1.2, a direct task (DIRECT-TASK-DESIGN.md): the user works with one agent, with no lead,
 * plan or review. It is a team with `mode: "direct"` whose only agent has the role "solo". No I/O.
 */
import { type Event, type Git, SAVE_REASON, type Team } from "@c3code/contracts"
import { patchTask, taskGit, unconfirmed } from "./git.ts"
import { own } from "./team.ts"

/** The only agent of a direct task, and the task its worktree's record belongs to. */
export const SOLO_AGENT = "agent"
export const SOLO_TASK = "task"

/**
 * The check of the repository a direct task waits for, or null. Its agent starts once the
 * repository was checked; after a refusal it ends, and continuing it asks for another check.
 */
export const directInspection = (team: Team): number | null => {
  if (team.mode !== "direct" || team.git === null || team.git.base !== null || team.status !== "active") return null
  return own(team.agents, SOLO_AGENT)?.process === "requested" ? (team.git.inspection?.version ?? 0) + 1 : null
}

/**
 * The Git state once the files of a direct task may have changed: a snapshot is needed. Its
 * worktree must exist. The last snapshot stays, and is shown, until the new one is taken.
 */
export const needsSnapshot = (team: Team): Git | null => {
  const { git } = team
  if (team.mode !== "direct" || git === null || own(team.worktrees, SOLO_AGENT) === undefined) return git
  return patchTask(git, SOLO_TASK, { attempt: taskGit(git, SOLO_TASK).attempt + 1 })
}

/** Whether a direct task waits for a snapshot of its worktree. */
export const snapshotDue = (team: Team): boolean => {
  if (team.mode !== "direct" || team.git === null) return false
  const { attempt, record } = taskGit(team.git, SOLO_TASK)
  return attempt > 0 && record?.attempt !== attempt
}

/** Why the agent of a direct task may be changing files now, or null. */
export const directBusy = (team: Team): string | null => {
  const agent = own(team.agents, SOLO_AGENT)
  if (agent === undefined) return SAVE_REASON.noAgent
  if (agent.process === "unknown") return SAVE_REASON.unchecked
  if (agent.process === "requested" || agent.process === "starting") return SAVE_REASON.starting
  const inTerminal = agent.process === "running" && agent.runtime === "terminal" ? agent.activity?.state : undefined
  if (agent.turn !== null || inTerminal === "working" || inTerminal === "waiting") {
    return SAVE_REASON.working
  }
  return null
}

/** Why a direct task cannot be saved now, or null. The files themselves are compared later. */
export const directUnsavable = (team: Team, git: Git): string | null => {
  const busy = directBusy(team)
  if (busy !== null) return busy
  if (snapshotDue(team)) return SAVE_REASON.reading
  const task = taskGit(git, SOLO_TASK)
  if (task.record === null || (task.record.changed.length === 0 && git.saved === undefined)) {
    return SAVE_REASON.nothing
  }
  return unconfirmed(task) ? SAVE_REASON.unapproved : null
}

/** Why a team cannot start from this commit of a direct task, or null. */
export const notStartable = (source: Team | undefined, commit: string): string | null => {
  const git = source?.git ?? null
  if (source?.mode !== "direct" || git === null || git.base === null)
    return "a team can only start from the changes of a direct task"
  if (git.merge.commit !== commit) return SAVE_REASON.notSeen
  const task = taskGit(git, SOLO_TASK)
  if ((task.record?.changed.length ?? 0) === 0) return "that task has no changes for a team to start from yet"
  return unconfirmed(task) ? SAVE_REASON.unapproved : null
}

/** How many of the changed files the lead is told about. */
const EARLIER_FILES = 100

/** What the lead of such a team is told: it cannot see the files that are there already. */
export const earlierWork = (source: Team) => {
  const changed = source.git?.tasks[SOLO_TASK]?.record?.changed ?? []
  return {
    note: "The project's files already hold work one agent did with the user on an earlier task. It is part of what this team starts from. Plan only what the goal still needs.",
    task: source.goal,
    changedFiles: changed.slice(0, EARLIER_FILES),
    ...(changed.length > EARLIER_FILES ? { moreFiles: changed.length - EARLIER_FILES } : {}),
  }
}

/** How much of the conversation a new session is given, in characters. */
export const CONVERSATION_MAX = 30_000

export interface Conversation {
  /** Oldest first. "you" is the agent itself, in its earlier sessions. */
  readonly conversation: ReadonlyArray<{ readonly from: "user" | "you"; readonly text: string }>
  readonly earlierLeftOut?: true
}

/**
 * What the user and the agent said, newest pieces first in line for the space: the user's
 * messages that reached it (or may have) and the agent's own words. The task itself is not
 * among them, because a new session is always told it. What a terminal shows is never read.
 */
export const recentConversation = (
  team: Team,
  agentId: string,
  events: ReadonlyArray<Event>,
  max = CONVERSATION_MAX,
): Conversation => {
  const messages = new Map(team.messages.map((m) => [m.id, m]))
  const all: Array<Conversation["conversation"][number]> = []
  for (const event of events) {
    if (event._tag === "AgentSaid" && event.agentId === agentId) all.push({ from: "you", text: event.text })
    if (event._tag !== "TurnSending" || event.agentId !== agentId) continue
    for (const id of event.messageIds) {
      const m = messages.get(id)
      // Sent in this turn and not again later, and not still on its way.
      if (m?.kind !== "user" || m.turnId !== event.turnId) continue
      if (m.delivery !== "delivered" && m.delivery !== "unknown") continue
      const { text } = m.body as { readonly text?: unknown }
      if (typeof text === "string") all.push({ from: "user", text })
    }
  }
  let from = all.length
  for (let left = max; from > 0 && all[from - 1]!.text.length <= left; from--) left -= all[from - 1]!.text.length
  return { conversation: all.slice(from), ...(from > 0 ? { earlierLeftOut: true } : {}) }
}

/** What an agent in a new session of a direct task is told first. The conversation follows it. */
export const SOLO_SESSION_NOTE =
  "C3Code stopped or restarted, and the user chose to continue. This is a new session, so you do not remember the earlier one. task is what the user first asked. conversation is what you and the user said since then, oldest first, without what you read or ran; words typed directly into a terminal are missing too. Your folder still holds your work. If something was left unfinished, carry on from there, and do not redo what is done. If nothing was, say so in one line and end your turn: the user's next message follows."
export const SOLO_AGAIN_NOTE =
  "Your last turn did not finish, and the user chose to continue. Carry on from where it stopped."
