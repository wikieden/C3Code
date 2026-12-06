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
import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { type Access, type Adapter, type AgentSignal, makeAdapter } from "./adapters.ts"
import { type ApprovalRequest, type Command, type Provider, Rejected } from "@c3code/contracts"
import { changedFiles, git, outsideScope } from "./git.ts"
import { type Agent, hasEnded, own, type Team } from "./domain.ts"
import { McpConnections, Recheck } from "./http.ts"
import { type Check, checkLaunch, type Launch, MARKER, observeLaunch, startTimeOf, stopLaunch } from "./processes.ts"
import { proxyEnv } from "./proxy.ts"
import { agentBaseEnv, type Env } from "./shellEnv.ts"
import { hashToken, TeamStore } from "./TeamStore.ts"

export interface SupervisorOptions {
  readonly mcpUrl: string
  /** A provider without a program here cannot start: its agent ends at once. */
  readonly providers: Readonly<
    Partial<Record<Provider, { readonly command: string; readonly args: ReadonlyArray<string> }>>
  >
  /**
   * API keys for the real CLIs, kept in memory only. Each goes on stdin to its own
   * bridge, never into an environment, argument, file or log.
   */
  readonly secrets?: Readonly<Partial<Record<Provider, string>>> | undefined
  /** R0 only: start agents and check them, but never send them a message. */
  readonly holdTurns?: boolean | undefined
  /** R0 and tests only: learns each launch's credential, to check it never leaks. */
  readonly onLaunch?:
    | ((launch: {
        readonly teamId: string
        readonly agentId: string
        readonly launchId: string
        readonly token: string
      }) => void)
    | undefined
  /** Each agent gets its own empty folder in here, never the server's folder. */
  readonly workRoot: string
  /** An agent that is not ready by then never gets a message, and the team stops. */
  readonly readyTimeoutMs?: number | undefined
  /**
   * The user's shell environment, which each bridge and its CLI start from (src/shellEnv.ts).
   * Defaults to this process's environment.
   */
  readonly baseEnv?: Env | undefined
  /** Test only: forces the server to crash here, for this role. */
  readonly crashAt?: string | undefined
  /**
   * M3: "worker-tools" lets workers read, edit and run commands in their own worktree,
   * with each request sent to the user. Defaults to "none", which is M1: no tools.
   */
  readonly access?: Access | undefined
  /**
   * T0 only: the roles that get `access`. Defaults to workers. T0 gives a lead tools so
   * the CLIs' tool settings can be checked without a turn (a worker needs a lead's turn).
   */
  readonly accessRoles?: ReadonlyArray<Agent["role"]> | undefined
  /** M3: the git repository each worker gets a worktree of. Without it, workers get empty folders. */
  readonly repo?: string | undefined
  /**
   * Per-provider changes to the environment, as T3 Code allows per provider instance
   * (decision 1): a string sets a variable, null removes it. Only names are ever reported.
   * `{launch}` in a value is replaced by the launch id.
   */
  readonly providerEnv?: Readonly<Partial<Record<Provider, Readonly<Record<string, string | null>>>>> | undefined
  /**
   * M4: how long a stop waits, after closing the bridge's input, for the bridge to end by
   * itself before its processes are signalled. An ACP bridge needs this to close the session
   * (`session/close`) and end its agent. Defaults to 0: signalled at once, as before.
   */
  readonly closeGraceMs?: Readonly<Partial<Record<Provider, number>>> | undefined
}

type Work =
  | { readonly type: "changed"; readonly teamId: string }
  | {
      readonly type: "signal"
      readonly teamId: string
      readonly agentId: string
      readonly launchId: string
      readonly signals: ReadonlyArray<AgentSignal>
    }
  | { readonly type: "late"; readonly teamId: string; readonly agentId: string; readonly launchId: string }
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
      const scope = yield* Effect.scope
      const connections = yield* McpConnections
      const running = new Map<
        string,
        { readonly child: ChildProcess; readonly adapter: Adapter; readonly token: string }
      >()
      const stopping = new Set<string>()
      /** Approvals whose answer was written to the agent. A restart ends every launch, so memory is enough. */
      const answered = new Set<string>()
      /** Tasks whose scope is being checked now. */
      const checking = new Set<string>()

      const crash = crashPoint(options.crashAt)

      /** A worktree of the repository, on its own branch. A relaunch reuses it, with the work so far. */
      const makeWorktree = async (teamId: string, agentId: string, path: string) => {
        const repo = options.repo!
        const branch = `c3code/${teamId}/${agentId}`
        const base = await git(repo, ["rev-parse", "HEAD"])
        if (base === null) return null
        if (existsSync(path))
          return (await git(path, ["rev-parse", "--is-inside-work-tree"])) === "true" ? { path, branch, base } : null
        mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 })
        const added = await git(repo, ["worktree", "add", "-b", branch, path, base])
        return added === null ? null : { path, branch, base }
      }
      const baseEnv = agentBaseEnv(options.baseEnv ?? process.env).env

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
        if (provider === undefined) {
          // Nothing was started, so nothing can be running.
          yield* system(teamId, {
            _tag: "RecordEnd",
            agentId: agent.id,
            launchId,
            confirmed: true,
            detail: "no program is configured for this provider",
          })
          return
        }
        options.onLaunch?.({ teamId, agentId: agent.id, launchId, token })
        const access: Access =
          options.access === "worker-tools" && (options.accessRoles ?? ["worker"]).includes(agent.role)
            ? "worker-tools"
            : "none"
        // Its own folder: a worktree for an M3 worker, otherwise an empty folder.
        const cwd = join(options.workRoot, teamId, agent.id)
        const worktree = access === "worker-tools" && options.repo !== undefined
        if (worktree) {
          const made = yield* Effect.promise(() => makeWorktree(teamId, agent.id, cwd))
          if (made === null) {
            yield* system(teamId, {
              _tag: "RecordEnd",
              agentId: agent.id,
              launchId,
              confirmed: true,
              detail: "could not create the worktree",
            })
            return
          }
          yield* system(teamId, { _tag: "RecordWorktree", agentId: agent.id, ...made })
        } else mkdirSync(cwd, { recursive: true, mode: 0o700 })
        // Its own process group. The user's environment, without the variables C3Code
        // keeps for itself (src/shellEnv.ts), with this provider's changes. The token goes
        // through stdin, because other programs of this user can read the environment.
        const env: Record<string, string> = { ...baseEnv, ...proxyEnv(baseEnv) }
        for (const [name, value] of Object.entries(options.providerEnv?.[agent.provider] ?? {})) {
          if (value === null) delete env[name]
          // M4: `{launch}` gives each launch a folder of its own, such as dsh's DSH_HOME.
          else env[name] = value.replaceAll("{launch}", launchId)
        }
        const child = spawn(provider.command, [...provider.args], {
          cwd,
          detached: true,
          stdio: ["pipe", "pipe", "ignore"],
          // Loopback is added to NO_PROXY, so C3Code's server is never proxied (src/proxy.ts).
          env: { ...env, [MARKER]: launchId },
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
        const adapter = makeAdapter(agent.provider, { access })
        running.set(launchId, { child, adapter, token })
        createInterface({ input: child.stdout }).on("line", (text) => {
          const signals = adapter.decode(text)
          if (signals.length > 0) {
            Queue.offerUnsafe(work, { type: "signal", teamId, agentId: agent.id, launchId, signals })
          }
        })
        void exited.then(() => {
          running.delete(launchId)
          Queue.offerUnsafe(work, { type: "ended", teamId, agentId: agent.id, launch })
        })
        // Saved before the agent gets its token, so its first call is already allowed.
        yield* system(teamId, { _tag: "RecordProcess", agentId: agent.id, launchId, pid, startTime })
        child.stdin.write(
          adapter.hello({
            mcpUrl: options.mcpUrl,
            token,
            role: agent.role,
            resume: saved.sessionId,
            secret: options.secrets?.[agent.provider] ?? null,
            access,
          }),
        )
        yield* Effect.sleep(options.readyTimeoutMs ?? 30_000).pipe(
          Effect.andThen(Queue.offer(work, { type: "late", teamId, agentId: agent.id, launchId })),
          Effect.forkIn(scope),
        )
      })

      const send = Effect.fnUntraced(function* (teamId: string, agent: Agent, launchId: string) {
        const target = running.get(launchId)
        if (target === undefined) return
        const turnId = randomUUID()
        const input = yield* system(teamId, { _tag: "BeginTurn", agentId: agent.id, launchId, turnId })
        if (input === undefined) return
        yield* crash("before-send", agent)
        const text = target.adapter.turn(turnId, input)
        // If writing fails, the agent has exited, and its exit is handled separately.
        yield* Effect.promise(() => new Promise<void>((resolve) => target.child.stdin?.write(text, () => resolve())))
        yield* crash("after-send", agent)
      })

      const stop = Effect.fnUntraced(function* (teamId: string, agent: Agent, launch: Launch) {
        if (stopping.has(launch.launchId)) return
        stopping.add(launch.launchId)
        // Withdraw what nobody answered before closing (M3 plan 3.5). The user can no longer
        // answer them: the team is not active, and they are voided when the launch ends.
        const target = running.get(launch.launchId)
        const team = yield* Effect.orDie(store.load(teamId))
        for (const a of team.approvals) {
          if (a.launchId !== launch.launchId || a.state !== "pending" || answered.has(a.id)) continue
          answered.add(a.id)
          target?.child.stdin?.write(target.adapter.cancel(a.key))
        }
        // Close the program, not just its turn. Interrupting alone could let it act on
        // messages it already has. Closing its input means it cannot get any more.
        const child = running.get(launch.launchId)?.child
        child?.stdin?.end()
        const grace = options.closeGraceMs?.[agent.provider] ?? 0
        const ended = () =>
          child === undefined || child.exitCode !== null || child.signalCode !== null
            ? Promise.resolve()
            : new Promise<void>((done) => {
                const timer = setTimeout(done, grace)
                child.once("exit", () => {
                  clearTimeout(timer)
                  done()
                })
              })
        yield* Effect.promise(async () => {
          if (grace > 0) await ended()
          return stopLaunch(launch)
        }).pipe(
          Effect.flatMap((check) => recordEnd(teamId, agent.id, launch, check)),
          Effect.ensuring(Effect.sync(() => stopping.delete(launch.launchId))),
          Effect.forkIn(scope),
        )
      })

      /** Writes each saved decision to the agent that asked, once. */
      const deliverDecisions = Effect.fnUntraced(function* (teamId: string) {
        const team = yield* Effect.orDie(store.load(teamId))
        for (const a of team.approvals) {
          if ((a.state !== "approved" && a.state !== "denied") || answered.has(a.id)) continue
          const target = running.get(a.launchId)
          if (target === undefined) continue
          answered.add(a.id)
          yield* crash("before-answer", own(team.agents, a.agentId)!)
          target.child.stdin?.write(target.adapter.answer(a.key, a.state === "approved", a.note))
          yield* crash("after-answer", own(team.agents, a.agentId)!)
        }
      })

      /** Lists each task's changes once its worker has submitted and finished the turn (M3 plan 3.6). */
      const checkScopes = Effect.fnUntraced(function* (teamId: string) {
        const team = yield* Effect.orDie(store.load(teamId))
        for (const agent of Object.values(team.agents)) {
          const worktree = own(team.worktrees, agent.id)
          const { taskId } = agent
          if (worktree === undefined || taskId === null || own(team.results, taskId) === undefined) continue
          if (own(team.scopes, taskId) !== undefined || agent.turn !== null || checking.has(taskId)) continue
          const contract = team.approved?.plan.tasks.find((t) => t.taskId === taskId)
          if (contract === undefined) continue
          checking.add(taskId)
          const changed = yield* Effect.promise(() => changedFiles(worktree.path, worktree.base))
          checking.delete(taskId)
          if (changed === null) continue
          yield* system(teamId, {
            _tag: "RecordScope",
            taskId,
            changed,
            outside: outsideScope(changed, contract.scope),
          })
        }
      })

      const reconcile = Effect.fnUntraced(function* (teamId: string) {
        yield* deliverDecisions(teamId)
        yield* checkScopes(teamId)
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
              // BeginTurn also checks that the agent is ready and not waiting for the user.
              if (agent.ready && agent.paused === null) {
                const waiting = team.messages.some((m) => m.to === id && m.delivery === "queued")
                if (waiting && options.holdTurns !== true) yield* send(teamId, agent, launch.launchId)
              }
            }
          }
        }
      })

      const onSignal = Effect.fnUntraced(function* (
        item: Extract<Work, { readonly type: "signal" }>,
        signal: AgentSignal,
      ) {
        const { teamId, agentId, launchId } = item
        const launch = { agentId, launchId }
        switch (signal.type) {
          case "ready":
            return yield* system(teamId, {
              _tag: "RecordReady",
              ...launch,
              sessionId: signal.sessionId,
              tools: signal.tools,
              mcpVersion: connections.seen.get(launchId) ?? null,
            })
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
            return running.get(launchId)?.child.stdin?.write(signal.reply)
          case "ask": {
            const target = running.get(launchId)
            if (target === undefined) return
            // The request is saved and shown to the user, so it must never hold the agent's credential.
            const request = redact(signal.request, target.token)
            const saved = yield* system(teamId, { _tag: "RequestApproval", ...launch, key: signal.key, request })
            // Not allowed now (for example, outside a turn): it is declined at once and nothing runs.
            if (saved === undefined) return target.child.stdin?.write(target.adapter.answer(signal.key, false, null))
            const agent = own((yield* Effect.orDie(store.load(teamId))).agents, agentId)
            if (agent !== undefined) yield* crash("after-ask", agent)
            return
          }
          case "done":
            return yield* system(teamId, { _tag: "RecordActionDone", ...launch, key: signal.key })
          case "unapproved": {
            const token = running.get(launchId)?.token ?? ""
            const detail = signal.detail === null ? null : hide(signal.detail, token).slice(0, 1000)
            return yield* system(teamId, { _tag: "RecordUnapproved", ...launch, tool: signal.tool, detail })
          }
          case "fault":
            return yield* system(teamId, { _tag: "RecordFault", ...launch, reason: signal.reason })
        }
      })

      const handle = Effect.fnUntraced(function* (item: Work) {
        if (item.type === "changed") return yield* reconcile(item.teamId)
        if (item.type === "signal") {
          return yield* Effect.forEach(item.signals, (signal) => onSignal(item, signal), { discard: true })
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

const hide = (text: string, token: string) => (token.length >= 8 ? text.split(token).join("[REDACTED]") : text)

/** Removes the agent's credential from everything it asked, before the request is saved. */
const redact = (request: ApprovalRequest, token: string): ApprovalRequest => {
  const clean = (value: string | null) => (value === null ? null : hide(value, token))
  return {
    kind: request.kind,
    tool: clean(request.tool),
    command: clean(request.command),
    cwd: clean(request.cwd),
    reason: clean(request.reason),
    files: request.files === null ? null : request.files.map((f) => hide(f, token)),
  }
}
