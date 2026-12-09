/**
 * Writes the user's saved decisions to the agents that asked.
 */
import * as Effect from "effect/Effect"
import type { ApprovalRequest } from "@c3code/contracts"
import { own } from "@c3code/core"
import { hide } from "../store/raw.ts"
import type { Executor } from "../executor/executor.ts"
import type { AgentRuntime } from "../ports.ts"

/** The approval steps, built on the executor's shared state and the agent runtime. */
export const makeAnswer = (ex: Executor, runtime: AgentRuntime) => {
  const { store, answered, crash } = ex

  /** Writes one saved decision to the agent that asked, once. */
  const answer = Effect.fnUntraced(function* (teamId: string, approvalId: string) {
    const team = yield* Effect.orDie(store.load(teamId))
    const a = team.approvals.find((x) => x.id === approvalId)
    if (a === undefined || (a.state !== "approved" && a.state !== "denied") || answered.has(a.id)) return false
    if (runtime.secretsOf(a.launchId) === null) return false
    answered.add(a.id)
    const agent = own(team.agents, a.agentId)
    yield* crash("before-answer", agent)
    yield* runtime.answer(a.launchId, a.key, a.state === "approved", a.note)
    yield* crash("after-answer", agent)
    return true
  })

  return answer
}

/** Removes the launch's secrets from everything it asked, before the request is saved. */
export const redact = (request: ApprovalRequest, secrets: ReadonlyArray<string>): ApprovalRequest => {
  const clean = (value: string | null) => (value === null ? null : hide(value, secrets))
  return {
    kind: request.kind,
    tool: clean(request.tool),
    command: clean(request.command),
    cwd: clean(request.cwd),
    reason: clean(request.reason),
    files: request.files === null ? null : request.files.map((f) => hide(f, secrets)),
  }
}
