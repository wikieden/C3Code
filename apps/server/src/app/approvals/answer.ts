/**
 * Writes the user's saved decisions to the agents that asked.
 */
import * as Effect from "effect/Effect"
import type { ApprovalRequest } from "@c3code/contracts"
import { own } from "../../domain/index.ts"
import { hide } from "../store/raw.ts"
import type { Runtime } from "../../runtime/runtime.ts"

/** The approval steps, built on the shared runtime. */
export const makeAnswer = (rt: Runtime) => {
  const { store, running, answered, crash, writeTo } = rt

  /** Writes one saved decision to the agent that asked, once. */
  const answer = Effect.fnUntraced(function* (teamId: string, approvalId: string) {
    const team = yield* Effect.orDie(store.load(teamId))
    const a = team.approvals.find((x) => x.id === approvalId)
    if (a === undefined || (a.state !== "approved" && a.state !== "denied") || answered.has(a.id)) return false
    const target = running.get(a.launchId)
    if (target === undefined) return false
    answered.add(a.id)
    const agent = own(team.agents, a.agentId)
    yield* crash("before-answer", agent)
    yield* writeTo(a.launchId, target.adapter.answer(a.key, a.state === "approved", a.note))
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
