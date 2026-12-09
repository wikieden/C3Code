/**
 * Carries out the outbox: each commit's intents (start an agent, send a turn, write an
 * answer, stop a launch, check a scope), in order. There is no polling: each commit, agent
 * message and process exit adds work to one queue, handled in order.
 *
 * Every outside action is saved BEFORE it happens: the intent is marked started, and the
 * state says what may have happened. After a crash:
 *   pending              never begun, so it is carried out after the restart (the state is
 *                        checked again first, and the restart has ended every launch)
 *   started              it may have happened, so it is never repeated: the intent becomes
 *                        "uncertain", and so does the state it left ("starting" -> unknown,
 *                        "sending" -> unknown), until the user decides
 *
 * Every line to and from an agent is saved raw, after its secrets are removed, before it is
 * decoded (decoding rule 2).
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import type { AgentSignal } from "../../runtime/chat/adapters.ts"
import { Rejected } from "@c3code/contracts"
import { makeAnswer, redact } from "../approvals/answer.ts"
import { own } from "../../domain/index.ts"
import { Changes, Recheck } from "../../transport/http.ts"
import { makeCheckScope } from "../git-flow/checkScope.ts"
import { makeGitSteps } from "../git-flow/gitSteps.ts"
import { makeOutbox } from "./runOutbox.ts"
import { checkLaunch, observeLaunch, stopLaunch } from "../../infra/processes.ts"
import { hide } from "../store/raw.ts"
import { makeLaunches } from "../../runtime/launches.ts"
import { launchOf, makeRuntime, type SupervisorOptions, type Work } from "../../runtime/runtime.ts"
export type { SupervisorOptions } from "../../runtime/runtime.ts"

/** M6 decision 9: Git steps carried out again after a crash (CheckScope records a delivery). */
const REDONE_AFTER_CRASH: ReadonlyArray<string> = [
  "InspectRepo",
  "CheckScope",
  "MergeTasks",
  "PrepareRework",
  "PrepareConflict",
  "RecordResolution",
  "PrepareReview",
  "CheckReview",
]

export class Supervisor extends Context.Service<Supervisor, { readonly started: true }>()("c3code/Supervisor") {}

export const layer = (options: SupervisorOptions) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const rt = yield* makeRuntime(options)
      const { store, work, connections, running, stopping, crash, writeTo, system, recordEnd } = rt
      const { start, send, stop } = makeLaunches(rt)
      const answer = makeAnswer(rt)
      const checkScope = makeCheckScope(rt)
      const git = makeGitSteps(rt, { stop })
      const runOutbox = makeOutbox(rt, { start, send, stop, answer, checkScope, git })

      const onSignal = Effect.fnUntraced(function* (
        item: Extract<Work, { readonly type: "line" }>,
        signal: AgentSignal,
      ) {
        const { teamId, agentId, launchId } = item
        const launch = { agentId, launchId }
        switch (signal.type) {
          case "ready": {
            const ready = yield* system(teamId, {
              _tag: "RecordReady",
              ...launch,
              sessionId: signal.sessionId,
              tools: signal.tools,
              mcpVersion: connections.seen.get(launchId) ?? null,
            })
            // M6: what the CLI made in its worktree before any work is not part of the task.
            if (ready !== undefined) yield* git.startupFiles(teamId, agentId)
            return ready
          }
          case "started":
            return yield* system(teamId, {
              _tag: "TurnStarted",
              ...launch,
              turnId: signal.turnId,
              providerTurnId: signal.providerTurnId,
            })
          case "ended": {
            const agent = own((yield* Effect.orDie(store.load(teamId))).agents, agentId)
            const saved = agent === undefined ? null : launchOf(agent)
            if (saved?.launchId === launchId) yield* Effect.promise(() => observeLaunch(saved))
            return yield* system(teamId, {
              _tag: "TurnEnded",
              ...launch,
              turnId: signal.turnId,
              providerTurnId: signal.providerTurnId,
              outcome: signal.outcome,
            })
          }
          case "approval":
            // Save the denial first. If saving fails, the agent gets no reply, and nothing is approved.
            yield* system(teamId, { _tag: "RecordDenial", ...launch })
            return yield* writeTo(launchId, signal.reply)
          case "ask": {
            const target = running.get(launchId)
            if (target === undefined) return
            // The request is saved and shown to the user, so it must never hold a secret.
            const request = redact(signal.request, target.secrets)
            const saved = yield* system(teamId, { _tag: "RequestApproval", ...launch, key: signal.key, request })
            // Not allowed now (for example, outside a turn): it is declined at once and nothing runs.
            if (saved === undefined) return yield* writeTo(launchId, target.adapter.answer(signal.key, false, null))
            const agent = own((yield* Effect.orDie(store.load(teamId))).agents, agentId)
            if (agent !== undefined) yield* crash("after-ask", agent)
            return
          }
          case "done":
            return yield* system(teamId, { _tag: "RecordActionDone", ...launch, key: signal.key })
          case "unapproved": {
            const secrets = running.get(launchId)?.secrets ?? []
            const detail = signal.detail === null ? null : hide(signal.detail, secrets).slice(0, 1000)
            return yield* system(teamId, { _tag: "RecordUnapproved", ...launch, tool: signal.tool, detail })
          }
          case "fault":
            return yield* system(teamId, { _tag: "RecordFault", ...launch, reason: signal.reason })
        }
      })

      const handle = Effect.fnUntraced(function* (item: Work) {
        if (item.type === "changed") return yield* runOutbox(item.teamId)
        if (item.type === "line") {
          const target = running.get(item.launchId)
          const { teamId, agentId, launchId, text, at } = item
          yield* Effect.orDie(
            store.saveRaw([{ teamId, agentId, launchId, direction: "from-agent", at, text }], target?.secrets ?? []),
          )
          // A launch that has ended has no adapter any more; its last lines are kept, not acted on.
          if (target === undefined) return
          const signals = target.adapter.decode(text)
          return yield* Effect.forEach(signals, (signal) => onSignal(item, signal), { discard: true })
        }
        if (item.type === "late") {
          const { teamId, agentId, launchId } = item
          const team = yield* Effect.orDie(store.load(teamId))
          const agent = own(team.agents, agentId)
          if (agent?.process !== "running" || agent.ready) return
          return yield* Effect.asVoid(
            system(teamId, { _tag: "RecordFault", agentId, launchId, reason: "not-ready-in-time" }),
          )
        }
        // The main process has exited, but its child processes may still be running.
        if (stopping.has(item.launch.launchId)) return
        const check = yield* Effect.promise(() => checkLaunch(item.launch))
        yield* recordEnd(item.teamId, item.agentId, item.launch, check)
      })

      // First, mark everything the previous server left uncertain. Nothing restarts by itself.
      for (const teamId of yield* Effect.orDie(store.teamIds)) {
        // An intent begun before the restart may or may not have happened: never repeated.
        // M6 decision 9: a Git step reads the repository again before it writes anything, and
        // writes only what is missing, so it is carried out again. Saving a branch is not:
        // it becomes uncertain, and the user saves again.
        for (const entry of yield* Effect.orDie(store.outbox(teamId))) {
          if (entry.status !== "started") continue
          const redo = REDONE_AFTER_CRASH.includes(entry.intent._tag)
          yield* Effect.orDie(store.markIntent(entry.id, "started", redo ? "pending" : "uncertain"))
          if (entry.intent._tag === "SaveBranch") {
            yield* system(teamId, {
              _tag: "RecordSaveFailed",
              request: entry.intent.request,
              reason: "the server stopped while saving; look at your branches, then save again",
              uncertain: true,
            })
          }
        }
        yield* system(teamId, { _tag: "Recover" })
        const team = yield* Effect.orDie(store.load(teamId))
        for (const agent of Object.values(team.agents)) {
          const launch = launchOf(agent)
          // Without a saved PID, the process may have been starting when the server
          // ended. Leave it unknown until the user asks for a check.
          if (agent.process !== "unknown" || launch === null || launch.pid === null) continue
          yield* recordEnd(teamId, agent.id, launch, yield* Effect.promise(() => checkLaunch(launch)))
        }
      }

      // Intents saved but never begun are carried out now; each checks the state again first.
      for (const teamId of yield* Effect.orDie(store.teamIds)) Queue.offerUnsafe(work, { type: "changed", teamId })
      yield* Queue.take(store.changes).pipe(
        Effect.tap((teamId) => Queue.offer(work, { type: "changed", teamId })),
        Effect.forever,
        Effect.forkScoped,
      )
      yield* Queue.take(work).pipe(Effect.flatMap(handle), Effect.forever, Effect.forkScoped)

      const recheck = Effect.fn("Supervisor.recheck")(function* (teamId: string, agentId: string) {
        const agent = own((yield* Effect.orDie(store.load(teamId))).agents, agentId)
        const launch = agent === undefined ? null : launchOf(agent)
        if (agent?.process !== "unknown" || launch === null) {
          return yield* new Rejected({ reason: "only an agent marked unknown needs checking" })
        }
        const team = yield* Effect.orDie(store.load(teamId))
        // While the team is stopping, checking again also means trying to stop it again.
        const check = yield* Effect.promise(() =>
          team.status === "stopping" ? stopLaunch(launch) : checkLaunch(launch),
        )
        yield* recordEnd(teamId, agentId, launch, check)
        return { check }
      })

      return Context.make(Supervisor, { started: true as const }).pipe(
        Context.add(Recheck, { agent: recheck }),
        Context.add(Changes, { get: git.changes }),
      )
    }),
  )
