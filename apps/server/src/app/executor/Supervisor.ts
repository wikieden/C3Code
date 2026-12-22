/**
 * Carries out the outbox: each commit's intents (start an agent, send a turn, write an
 * answer, stop a launch, check a scope), in order. There is no polling: each commit, agent
 * message and process exit adds work to one queue, handled in order.
 *
 * Every outside action is saved BEFORE it happens: the intent is marked started, and the
 * state says what may have happened. After a crash (R3, ARCHITECTURE-PLAN 2.1 rule 3; since
 * O3, a terminal launch whose program still runs in ptyd is taken back and goes on):
 *   bound to a launch    retired, never replayed: the restart ended every launch, and the
 *                        state it left ("starting" -> unknown, "sending" -> unknown) is what
 *                        the user acts on
 *   pending              never begun, so it is carried out after the restart (the state is
 *                        checked again first)
 *   started, Git step    read the repository again and done again (M6 decision 9)
 *   started, other       it may or may not have happened, so it is never repeated by itself:
 *                        it is "uncertain" and waits for the user's decision (redo, treat as
 *                        done, give up); meanwhile the result cannot be reviewed or saved
 *
 * Every line to and from an agent is saved raw, after its secrets are removed, before it is
 * decoded (decoding rule 2).
 */
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import { Rejected } from "@c3code/contracts"
import { makeAnswer, redact, saidText } from "../approvals/answer.ts"
import { own } from "@c3code/core"
import { makeCheckScope } from "../git-flow/checkScope.ts"
import { makeGitSteps } from "../git-flow/gitSteps.ts"
import { type AgentSignal, AgentRuntimes, GitPort, ProcessPort } from "../ports.ts"
import { AgentChannel, Changes, Recheck } from "../services.ts"
import { hide } from "../store/raw.ts"
import {
  type ExecutorOptions,
  hostOf,
  goesOnWith,
  LAUNCH_BOUND,
  LAUNCH_BOUND_ONCE_BEGUN,
  launchOf,
  makeExecutor,
  REDOABLE,
  type Work,
} from "./executor.ts"
import { makeOutbox } from "./runOutbox.ts"
export type { ExecutorOptions } from "./executor.ts"

export class Supervisor extends Context.Service<Supervisor, { readonly started: true }>()("c3code/Supervisor") {}

/**
 * The executor. It needs the ports it acts through (app/ports.ts, app/services.ts), which
 * main.ts provides: git and processes from infra, the agent runtimes, the agent channel.
 */
export const layer = (options: ExecutorOptions) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const ex = yield* makeExecutor(options)
      const { store, work, crash, system, recordEnd } = ex
      const channel = yield* AgentChannel
      const gitPort = yield* GitPort
      const processes = yield* ProcessPort
      const runtime = yield* (yield* AgentRuntimes).make(hostOf(ex))
      const { start, send, stop } = runtime
      const answer = makeAnswer(ex, runtime)
      const checkScope = makeCheckScope(ex, gitPort)
      const git = makeGitSteps(ex, { git: gitPort, processes, stop })
      const runOutbox = makeOutbox(ex, { start, send, stop, answer, checkScope, git })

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
              mcpVersion: channel.versionOf(launchId),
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
            if (saved?.launchId === launchId) yield* Effect.promise(() => processes.observe(saved))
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
            return yield* runtime.write(launchId, signal.reply)
          case "ask": {
            const secrets = runtime.secretsOf(launchId)
            if (secrets === null) return
            // The request is saved and shown to the user, so it must never hold a secret.
            const request = redact(signal.request, secrets)
            const saved = yield* system(teamId, { _tag: "RequestApproval", ...launch, key: signal.key, request })
            // Not allowed now (for example, outside a turn): it is declined at once and nothing runs.
            if (saved === undefined) return yield* runtime.answer(launchId, signal.key, false, null)
            const agent = own((yield* Effect.orDie(store.load(teamId))).agents, agentId)
            if (agent !== undefined) yield* crash("after-ask", agent)
            return
          }
          case "done":
            return yield* system(teamId, { _tag: "RecordActionDone", ...launch, key: signal.key })
          case "said": {
            const secrets = runtime.secretsOf(launchId)
            if (secrets === null) return
            return yield* system(teamId, { _tag: "RecordSaid", ...launch, text: saidText(signal.text, secrets) })
          }
          case "unapproved": {
            const secrets = runtime.secretsOf(launchId) ?? []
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
          const { teamId, agentId, launchId, text, at } = item
          const secrets = runtime.secretsOf(launchId)
          const decode = runtime.decoderOf(launchId)
          yield* Effect.orDie(
            store.saveRaw([{ teamId, agentId, launchId, direction: "from-agent", at, text }], secrets ?? []),
          )
          // A launch that has ended has no adapter any more; its last lines are kept, not acted on.
          if (decode === null) return
          const signals = decode(text)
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
        if (runtime.stopping(item.launch.launchId)) return
        const check = yield* Effect.promise(() => processes.check(item.launch))
        yield* recordEnd(item.teamId, item.agentId, item.launch, check)
      })

      // First, sort out what the previous server left (R3). Nothing restarts by itself.
      for (const teamId of yield* Effect.orDie(store.teamIds)) {
        const left = yield* Effect.orDie(store.outbox(teamId))
        for (const entry of left) {
          const tag = entry.intent._tag
          // Settled below, once it is known which launches outlived the restart.
          if (LAUNCH_BOUND.has(tag)) continue
          if (entry.status !== "started") continue
          if (LAUNCH_BOUND_ONCE_BEGUN.has(tag)) {
            yield* Effect.orDie(store.markIntent(entry.id, "started", "retired"))
            continue
          }
          // M6 decision 9: a Git step reads the repository again before it writes anything,
          // and writes only what is missing, so it is carried out again.
          if (REDOABLE.has(tag)) {
            yield* Effect.orDie(store.markIntent(entry.id, "started", "pending"))
            continue
          }
          // Anything else (saving a branch) may or may not have happened. It is not repeated
          // by itself: it waits for the user, and its result does not count meanwhile.
          yield* Effect.orDie(store.markIntent(entry.id, "started", "uncertain"))
          if (entry.intent._tag === "SaveBranch") {
            yield* system(teamId, {
              _tag: "RecordSaveFailed",
              request: entry.intent.request,
              reason: "the server stopped while saving; look at your branches, then save again",
              uncertain: true,
            })
          }
          yield* system(teamId, {
            _tag: "RecordEffect",
            effectId: entry.id,
            intent: entry.intent,
            state: "uncertain",
            detail: "the server stopped while this was being done",
            attempts: entry.attempts,
          })
        }
        // O3: a launch whose program still runs in ptyd goes on. Only in an active team, and
        // only for an agent nobody asked to stop: a stop cut short by the restart is not
        // carried out again (R3), so such a launch is left for the user, as any other.
        const before = yield* Effect.orDie(store.load(teamId))
        const kept =
          before.status !== "active"
            ? []
            : yield* runtime.adopt(
                Object.values(before.agents)
                  .filter((agent) => agent.process === "running" && !agent.stopRequested)
                  .map((agent) => ({ teamId, agent })),
              )
        yield* system(teamId, { _tag: "Recover", kept })
        const team = yield* Effect.orDie(store.load(teamId))
        // Bound to a launch: retired, never replayed, unless that launch goes on in an active
        // team. (In an interrupted one, the rules ask for the step again when the user continues.)
        const alive = new Set(team.status === "active" ? kept : [])
        for (const { id, intent, status } of left) {
          if (!LAUNCH_BOUND.has(intent._tag) || (status !== "pending" && status !== "started")) continue
          const to = goesOnWith(intent, alive) ? "pending" : "retired"
          if (to !== status) yield* Effect.orDie(store.markIntent(id, status, to))
        }
        for (const agent of Object.values(team.agents)) {
          const launch = launchOf(agent)
          // Without a saved PID, the process may have been starting when the server
          // ended. Leave it unknown until the user asks for a check.
          if (agent.process !== "unknown" || launch === null || launch.pid === null) continue
          yield* recordEnd(teamId, agent.id, launch, yield* Effect.promise(() => processes.check(launch)))
        }
      }

      yield* runtime.recovered

      // Intents saved but never begun are carried out now; each checks the state again first.
      for (const teamId of yield* Effect.orDie(store.teamIds)) Queue.offerUnsafe(work, { type: "changed", teamId })
      yield* Queue.take(store.changes).pipe(
        Effect.tap((teamId) => Queue.offer(work, { type: "changed", teamId })),
        Effect.forever,
        Effect.forkScoped,
      )
      // One item that fails (for example, the database cannot be written) is logged, and
      // nothing more of it is done; the next item is handled as usual.
      const handleOrLog = (item: Work) =>
        handle(item).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logError(`could not handle ${item.type} for team ${item.teamId}; nothing more was done`, cause),
          ),
        )
      yield* Queue.take(work).pipe(Effect.flatMap(handleOrLog), Effect.forever, Effect.forkScoped)

      const recheck = Effect.fn("Supervisor.recheck")(function* (teamId: string, agentId: string) {
        const agent = own((yield* Effect.orDie(store.load(teamId))).agents, agentId)
        const launch = agent === undefined ? null : launchOf(agent)
        if (agent?.process !== "unknown" || launch === null) {
          return yield* new Rejected({ reason: "only an agent marked unknown needs checking" })
        }
        const team = yield* Effect.orDie(store.load(teamId))
        // While the team is stopping, checking again also means trying to stop it again.
        const check = yield* Effect.promise(() =>
          team.status === "stopping" ? processes.stop(launch) : processes.check(launch),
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
