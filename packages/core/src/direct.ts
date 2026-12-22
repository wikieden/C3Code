/**
 * v0.1.2, a direct task (DIRECT-TASK-DESIGN.md): the user works with one agent, with no lead,
 * plan or review. It is a team with `mode: "direct"` whose only agent has the role "solo". No I/O.
 */
import type { Event, Team } from "@c3code/contracts"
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
