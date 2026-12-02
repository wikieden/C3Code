/**
 * Makes running agents match the saved state. There is no polling: each commit,
 * agent message and process exit adds work to one queue, handled in order.
 *
 * Every outside action is saved BEFORE it happens. After a crash:
 *   "requested"          nothing was started
 *   "starting"/"sending" it may have happened, so it is never repeated automatically
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import { type ChildProcess, spawn } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { createInterface } from "node:readline"
import { ADAPTERS, type AgentSignal } from "./adapters.ts"
import { type Command, type Provider, Rejected } from "./contracts.ts"
import { type Agent, hasEnded, own, type Team } from "./domain.ts"
import { Recheck } from "./http.ts"
import { type Check, checkLaunch, type Launch, MARKER, observeLaunch, startTimeOf, stopLaunch } from "./processes.ts"
import { hashToken, TeamStore } from "./TeamStore.ts"

export interface SupervisorOptions {
  readonly mcpUrl: string
  readonly providers: Readonly<Record<Provider, { readonly command: string; readonly args: ReadonlyArray<string> }>>
  /** Test only: forces the server to crash here, for this role. */
  readonly crashAt?: string | undefined
}

type Work =
  | { readonly type: "changed"; readonly teamId: string }
  | {
      readonly type: "signal"
      readonly teamId: string
      readonly agentId: string
      readonly launchId: string
      readonly signal: AgentSignal
    }
  | { readonly type: "ended"; readonly teamId: string; readonly agentId: string; readonly launch: Launch }

export class Supervisor extends Context.Service<Supervisor, { readonly started: true }>()("m1/Supervisor") {}

const launchOf = (agent: Agent): Launch | null =>
  agent.launchId === null ? null : { launchId: agent.launchId, pid: agent.pid, startTime: agent.startTime }

const DETAIL: Readonly<Record<Check, string>> = {
  exited: "no processes from this launch were found",
  alive: "processes from this launch are still running",
  unknown: "could not check this launch's processes",
}

/** Test only: kills this server at the named point. */
const crashPoint = (crashAt: string | undefined) => (point: string, agent: Agent) =>
  Effect.sync(() => {
    if (crashAt !== `${point}:${agent.role}`) return
    process.kill(process.pid, "SIGKILL")
    // Never continue past the crash point while the signal arrives.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  })

export const layer = (options: SupervisorOptions) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const store = yield* TeamStore
      const work = yield* Queue.unbounded<Work>()
      const children = new Map<string, ChildProcess>()
      const stopping = new Set<string>()

      const crash = crashPoint(options.crashAt)

      /** Returns undefined if the state has changed and the rules no longer allow it. */
      const system = (teamId: string, command: Command) =>
        store.execute(teamId, { _tag: "System" }, null, command).pipe(
          Effect.catchTag("Rejected", (error) =>
            Effect.as(Effect.logDebug(`${command._tag} skipped: ${error.reason}`), undefined),
          ),
          Effect.orDie,
        )

      const recordEnd = (teamId: string, agentId: string, launch: Launch, check: Check) =>
        system(teamId, {
          _tag: "RecordEnd",
          agentId,
          launchId: launch.launchId,
          confirmed: check === "exited",
          detail: DETAIL[check],
        })

      const start = Effect.fnUntraced(function* (teamId: string, agent: Agent) {
        yield* crash("requested", agent)
        const launchId = randomUUID()
        const token = randomBytes(32).toString("base64url")
        yield* system(teamId, { _tag: "BeginLaunch", agentId: agent.id, launchId, tokenHash: hashToken(token) })
        const saved = own((yield* Effect.orDie(store.load(teamId))).agents, agent.id)
        if (saved?.launchId !== launchId) return
        yield* crash("before-spawn", agent)

        const provider = options.providers[agent.provider]
        // Its own process group, and only the environment it needs. The token goes
        // through stdin, because other programs of this user can read the environment.
        const child = spawn(provider.command, [...provider.args], {
          detached: true,
          stdio: ["pipe", "pipe", "ignore"],
          env: { PATH: process.env.PATH ?? "", [MARKER]: launchId },
        })
        const unrecorded: Launch = { launchId, pid: child.pid ?? null, startTime: null }
        child.stdin.on("error", () => {})
        const exited = new Promise<void>((resolve) => {
          child.once("exit", () => resolve())
          child.once("error", () => resolve())
        })
        const { pid } = child
        const startTime = pid === undefined ? null : yield* Effect.promise(() => startTimeOf(pid))
        yield* crash("after-spawn", agent)
        if (pid === undefined || startTime === null) {
          // Without a start time it can't be identified later, so it can't be trusted to run.
          child.kill("SIGKILL")
          yield* Effect.promise(() => exited)
          yield* recordEnd(teamId, agent.id, unrecorded, yield* Effect.promise(() => checkLaunch(unrecorded)))
          return
        }
        const launch: Launch = { launchId, pid, startTime }
        children.set(launchId, child)
        createInterface({ input: child.stdout }).on("line", (text) => {
          const signal = ADAPTERS[agent.provider].decode(text)
          if (signal !== null) {
            Queue.offerUnsafe(work, { type: "signal", teamId, agentId: agent.id, launchId, signal })
          }
        })
        void exited.then(() => {
          children.delete(launchId)
          Queue.offerUnsafe(work, { type: "ended", teamId, agentId: agent.id, launch })
        })
        // Saved before the agent gets its token, so its first call is already allowed.
        yield* system(teamId, { _tag: "RecordProcess", agentId: agent.id, launchId, pid, startTime })
        child.stdin.write(ADAPTERS[agent.provider].hello({ mcpUrl: options.mcpUrl, token, role: agent.role }))
      })

      const send = Effect.fnUntraced(function* (teamId: string, agent: Agent, launchId: string, child: ChildProcess) {
        const turnId = randomUUID()
        const input = yield* system(teamId, { _tag: "BeginTurn", agentId: agent.id, launchId, turnId })
        if (input === undefined) return
        yield* crash("before-send", agent)
        const text = ADAPTERS[agent.provider].turn(turnId, input)
        // If writing fails, the agent has exited, and its exit is handled separately.
        yield* Effect.promise(() => new Promise<void>((resolve) => child.stdin?.write(text, () => resolve())))
        yield* crash("after-send", agent)
      })

      const stop = Effect.fnUntraced(function* (teamId: string, agent: Agent, launch: Launch) {
        if (stopping.has(launch.launchId)) return
        stopping.add(launch.launchId)
        yield* Effect.promise(() => stopLaunch(launch)).pipe(
          Effect.flatMap((check) => recordEnd(teamId, agent.id, launch, check)),
          Effect.ensuring(Effect.sync(() => stopping.delete(launch.launchId))),
          Effect.forkScoped,
        )
      })

      const reconcile = Effect.fnUntraced(function* (teamId: string) {
        const ids = Object.keys((yield* Effect.orDie(store.load(teamId))).agents)
        for (const id of ids) {
          // Load again each time: an earlier step or the user may have changed the team.
          const team: Team = yield* Effect.orDie(store.load(teamId))
          const agent = own(team.agents, id)
          if (agent === undefined) continue
          const launch = launchOf(agent)
          if (team.status === "stopping") {
            // Includes "unknown", because the user asked to stop everything. An unchanged
            // result saves nothing, so this cannot repeat forever.
            const alive = !hasEnded(agent.process) && agent.process !== "requested"
            if (alive && launch !== null) yield* stop(teamId, agent, launch)
          } else if (team.status === "active") {
            if (agent.process === "requested") {
              yield* start(teamId, agent)
            } else if (agent.process === "running" && agent.turn === null && launch !== null) {
              const child = children.get(launch.launchId)
              const waiting = team.messages.some((m) => m.to === id && m.delivery === "queued")
              if (child !== undefined && waiting) yield* send(teamId, agent, launch.launchId, child)
            }
          }
        }
      })

      const handle = Effect.fnUntraced(function* (item: Work) {
        if (item.type === "changed") return yield* reconcile(item.teamId)
        if (item.type === "signal") {
          const _tag = item.signal.type === "started" ? "TurnStarted" : "TurnCompleted"
          const { agentId, launchId } = item
          if (item.signal.type === "completed") {
            const agent = own((yield* Effect.orDie(store.load(item.teamId))).agents, agentId)
            const launch = agent === undefined ? null : launchOf(agent)
            if (launch?.launchId === launchId) yield* Effect.promise(() => observeLaunch(launch))
          }
          return yield* Effect.asVoid(system(item.teamId, { _tag, agentId, launchId, turnId: item.signal.turnId }))
        }
        // The main process has exited, but its child processes may still be running.
        if (stopping.has(item.launch.launchId)) return
        const check = yield* Effect.promise(() => checkLaunch(item.launch))
        yield* recordEnd(item.teamId, item.agentId, item.launch, check)
      })

      // First, mark everything the previous server left uncertain. Nothing restarts by itself.
      for (const teamId of yield* Effect.orDie(store.teamIds)) {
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

      return Context.make(Supervisor, { started: true as const }).pipe(Context.add(Recheck, { agent: recheck }))
    }),
  )
