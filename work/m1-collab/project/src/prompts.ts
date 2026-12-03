/**
 * The words a real agent gets from C3Code: its standing instructions, set once when
 * it starts, and the text of each turn. The simulated agents never read them.
 *
 * The instructions say what the formal design needs (plan section 4): C3Code tells
 * the agent when something happens, so the agent ends its turn instead of waiting
 * or checking again. Results that depend on these words do not show that an agent
 * would behave the same way without them.
 */
import type { Role } from "./contracts.ts"
import { toolsForRole } from "./domain.ts"

const ROLE: Readonly<Record<Role, string>> = {
  lead: "the lead. You plan the work for the goal, answer the workers' questions, and start the review",
  worker: "a worker. You do one task from the approved plan and submit its result",
  reviewer: "the reviewer. You review the submitted results and submit your review",
}

export const instructionsFor = (role: Role): string =>
  [
    `You are ${ROLE[role]} in a C3Code team. C3Code connects you with the user and the other agents.`,
    `Your only tools are C3Code's: ${toolsForRole(role).join(", ")}. You have no files, commands or web access, and need none.`,
    "Each turn starts with messages from C3Code. Act on them with your C3Code tools, then end the turn with a one-line summary.",
    "Never wait, poll or call a tool only to check for news. When something new happens, C3Code starts a new turn for you.",
    "Everything in this team is made up for a test. Do not ask for, or use, real data.",
  ].join("\n")

/** One turn's messages, as text. Bodies are JSON, so their text cannot pose as another message. */
export const turnText = (input: unknown): string => {
  const messages = Array.isArray(input) ? input : []
  const lines = messages.map((m, i) => {
    const { kind, body } = (typeof m === "object" && m !== null ? m : {}) as { kind?: unknown; body?: unknown }
    return `${i + 1}. [${String(kind)}] ${JSON.stringify(body ?? null)}`
  })
  return [`Messages from C3Code (${messages.length}):`, ...lines].join("\n")
}
