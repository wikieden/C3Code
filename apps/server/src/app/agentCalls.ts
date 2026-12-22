/**
 * One call an agent makes to C3Code, whichever way it came: an MCP tool (an agent in a chat)
 * or the `c3code` command (O5, an agent in a terminal). Both run the same rules: the agent's
 * identity comes only from its launch's credential, the call becomes one agent command, and
 * only a rule's rejection is shown to the agent.
 */
import * as Effect from "effect/Effect"
import { createHash } from "node:crypto"
import { type AgentCommand, AgentTools, Rejected, type Role, type Team, type ToolName } from "@c3code/contracts"
import { own } from "@c3code/core"
import type { ResultCheck } from "./resultCheck.ts"
import type { Direction } from "./store/raw.ts"
import type { AgentIdentity, TeamStore } from "./store/TeamStore.ts"

/** Who is calling: from the launch's credential, never from what the call says. */
export interface CallingAgent extends AgentIdentity {
  readonly role: Role
  readonly token: string
}

/** One call, as recorded: never what the agent said. */
export interface CallRecord {
  readonly command: AgentCommand
  readonly turnId: string | null
  readonly fingerprint: string
  readonly outcome: "accepted" | "rejected"
  readonly reason: string | null
}

/** The way a call came, kept with its raw record. */
export type CallWay = "mcp" | "command"

const DIRECTIONS: Readonly<Record<CallWay, readonly [Direction, Direction]>> = {
  mcp: ["mcp-call", "mcp-result"],
  command: ["command-call", "command-result"],
}

/**
 * Runs the tool's command for the agent. `params` were already checked against the tool's
 * parameters. `onRecord` sees every call once, accepted or not.
 */
export const callAgentTool = Effect.fnUntraced(function* (
  store: TeamStore["Service"],
  check: ResultCheck["Service"],
  agent: CallingAgent,
  tool: ToolName,
  params: { readonly requestId: string },
  way: CallWay,
  onRecord: (record: CallRecord) => void = () => {},
) {
  const { requestId, ...fields } = params
  const command = { _tag: AgentTools[tool].command, ...fields } as AgentCommand
  const [callDirection, resultDirection] = DIRECTIONS[way]
  const raw = (direction: Direction, value: unknown) =>
    store
      .saveRaw(
        [
          {
            teamId: agent.teamId,
            agentId: agent.agentId,
            launchId: agent.launchId,
            direction,
            at: new Date().toISOString(),
            text: JSON.stringify(value),
          },
        ],
        [agent.token],
      )
      .pipe(Effect.orDie)
  yield* raw(callDirection, { tool, params })
  const team = yield* Effect.orDie(store.load(agent.teamId))
  // The turn the agent was in when it called. Null between turns.
  const turnId = own(team.agents, agent.agentId)?.turn?.id ?? null
  const record = (outcome: CallRecord["outcome"], reason: string | null) =>
    onRecord({
      command,
      turnId,
      // Tells repeated calls apart without keeping what they said.
      fingerprint: createHash("sha256").update(JSON.stringify(command)).digest("hex").slice(0, 16),
      outcome,
      reason,
    })
  // Messages are saved and sent to other agents, so they must never contain a credential.
  if (JSON.stringify([requestId, command]).includes(agent.token)) {
    record("rejected", "contains the credential")
    yield* raw(resultDirection, { rejected: "contains the credential" })
    return yield* new Rejected({ reason: "a message must not contain your credential" })
  }
  const problem = command._tag === "SubmitResult" ? check.problem(team, agent.agentId, agent.launchId) : null
  if (problem !== null) {
    record("rejected", problem)
    yield* raw(resultDirection, { rejected: problem })
    return yield* new Rejected({ reason: problem })
  }
  const actor = { _tag: "Agent", agentId: agent.agentId, launchId: agent.launchId } as const
  // Only a rule's rejection is shown to the agent. Storage errors are internal.
  return yield* store.execute(agent.teamId, actor, requestId, command).pipe(
    Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
    Effect.tap((result) =>
      Effect.andThen(
        Effect.sync(() => record("accepted", null)),
        raw(resultDirection, { result }),
      ),
    ),
    // A rejection's reason is one of the rules' fixed texts, never the agent's words.
    Effect.tapError((error) =>
      Effect.andThen(
        Effect.sync(() => record("rejected", error.reason)),
        raw(resultDirection, { rejected: error.reason }),
      ),
    ),
  )
})

/** One message, as an agent reads it. Bodies are JSON, so their text cannot pose as another message. */
const messageLine = (m: { readonly kind: unknown; readonly body: unknown }, i: number) =>
  `${i + 1}. [${String(m.kind)}] ${JSON.stringify(m.body ?? null)}`

/**
 * O5: what `c3code check` prints: O5-2's new messages first (now marked read), then the
 * agent's own task, its result and its questions. Only what this agent may already see.
 */
export const checkText = (
  team: Team,
  agentId: string,
  fresh: ReadonlyArray<{ readonly kind: unknown; readonly body: unknown }>,
): string =>
  [
    fresh.length === 0
      ? "No new messages."
      : [`New messages from C3Code (${fresh.length}). Act on them:`, ...fresh.map(messageLine)].join("\n"),
    "",
    statusText(team, agentId),
  ].join("\n")

/** O5-3: what a lead in a terminal needs to see again: the plan, each task, and what waits for it. */
const leadStatus = (team: Team): ReadonlyArray<string> => {
  const lines = [`Goal: ${team.goal}`]
  if (team.pending !== null) lines.push(`Plan version ${team.pending.version}: waiting for the user to decide.`)
  const approved = team.approved
  if (approved === null) {
    if (team.pending === null) lines.push("Plan: none proposed yet.")
    return lines
  }
  lines.push(`Approved plan: version ${approved.version}.`)
  for (const task of approved.plan.tasks) {
    const worker = Object.values(team.agents).find((a) => a.role === "worker" && a.taskId === task.taskId)
    const result = own(team.results, task.taskId)
    const state = result !== undefined ? `result: ${result}` : worker === undefined ? "not assigned" : "working"
    lines.push(`Task ${task.taskId} (${task.provider}): ${state}`)
  }
  lines.push(
    approved.plan.reviewer === null
      ? "Reviewer: none in the plan."
      : team.review !== null
        ? `Review: ${team.review.verdict}: ${team.review.summary}`
        : team.agents.reviewer !== undefined
          ? "Review: started."
          : "Review: not started.",
  )
  for (const q of team.questions.filter((open) => open.status === "lead")) {
    lines.push(`Question ${q.id} from ${q.agentId}, waiting for you: ${q.text}`)
  }
  return lines
}

const statusText = (team: Team, agentId: string): string => {
  const agent = own(team.agents, agentId)
  if (agent === undefined) return "C3Code does not know this agent."
  const lines: Array<string> = []
  const task = agent.taskId === null ? undefined : team.approved?.plan.tasks.find((t) => t.taskId === agent.taskId)
  if (agent.role === "solo") {
    lines.push(`The user's task: ${team.goal}`)
  } else if (task !== undefined) {
    lines.push(`Your task (${task.taskId}): ${task.goal}`)
    lines.push(`Scope: ${task.scope.join(", ")}`)
    lines.push(`Done when: ${task.doneWhen}`)
    const result = own(team.results, task.taskId)
    lines.push(result === undefined ? "Result: not submitted yet." : `Result: submitted: ${result}`)
  } else if (agent.role === "reviewer") {
    lines.push(`Goal: ${team.goal}`)
    lines.push(team.review === null ? "Review: not submitted yet." : `Review: submitted (${team.review.verdict}).`)
  } else if (agent.role === "lead") {
    lines.push(...leadStatus(team))
  }
  const questions = team.questions.filter((q) => q.agentId === agentId)
  for (const q of questions) {
    const answer =
      q.answer !== null
        ? `answered by the ${q.answer.by}: ${q.answer.text}`
        : q.status === "user"
          ? "waiting for the user"
          : "waiting for the lead"
    lines.push(`Your question ${q.id}: ${q.text} (${answer})`)
  }
  return lines.join("\n")
}
