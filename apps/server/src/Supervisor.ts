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
import { type ChildProcess, spawn } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { createInterface } from "node:readline"
import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { type Access, ADAPTERS, type Adapter, type AgentSignal, makeAdapter } from "./adapters.ts"
import { type ApprovalRequest, type Command, type Intent, type Provider, Rejected } from "@c3code/contracts"
import { changedFiles, git, outsideScope } from "./git.ts"
import { type Agent, hasEnded, own, type Team } from "./domain.ts"
import { McpConnections, Recheck } from "./http.ts"
import { type Check, checkLaunch, type Launch, MARKER, observeLaunch, startTimeOf, stopLaunch } from "./processes.ts"
import { proxyEnv } from "./proxy.ts"
import { agentBaseEnv, type Env } from "./shellEnv.ts"
import { hide } from "./store/raw.ts"
import { hashToken, type OutboxEntry, TeamStore } from "./TeamStore.ts"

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
   * How long a stop waits, after closing the bridge's input, for the bridge to end by itself
   * before its processes are signalled. Defaults to what each adapter declares: an ACP bridge
   * closes its session, and Codex closes its MCP session, which needs its credential until
   * then (M1 report 10.4).
   */
  readonly closeGraceMs?: Readonly<Partial<Record<Provider, number>>> | undefined
}

type Work =
  | { readonly type: "changed"; readonly teamId: string }
  | {
      readonly type: "line"
      readonly teamId: string
      readonly agentId: string
      readonly launchId: string
      readonly text: string
      readonly at: string
    }
  | { readonly type: "late"; readonly teamId: string; readonly agentId: string; readonly launchId: string }
  | { readonly type: "ended"; readonly teamId: string; readonly agentId: string; readonly launch: Launch }

export class Supervisor extends Context.Service<Supervisor, { readonly started: true }>()("c3code/Supervisor") {}

const launchOf = (agent: Agent): Launch | null =>
  agent.launchId === null ? null : { launchId: agent.launchId, pid: agent.pid, startTime: agent.startTime }

const DETAIL: Readonly<Record<Check, string>> = {
  exited: "no processes from this launch were found",
  alive: "processes from this launch are still running",
  unknown: "could not check this launch's processes",
}

/** Test only: kills this server at the named point, such as `after-spawn:worker` or `intent:SendTurn:lead`. */
const crashPoint = (crashAt: string | undefined) => (point: string, agent: Agent | undefined) =>
  Effect.sync(() => {
    if (agent === undefined || crashAt !== `${point}:${agent.role}`) return
    process.kill(process.pid, "SIGKILL")
    // Never continue past the crash point while the signal arrives.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  })

/** The agent an intent is about, for crash points. */
const agentOfIntent = (team: Team, intent: Intent): Agent | undefined => {
  switch (intent._tag) {
    case "AnswerApproval": {
      const approval = team.approvals.find((a) => a.id === intent.approvalId)
      return approval === undefined ? undefined : own(team.agents, approval.agentId)
    }
    case "CheckScope":
      return Object.values(team.agents).find((a) => a.taskId === intent.taskId)
    default:
      return own(team.agents, intent.agentId)
  }
}

export const layer = (options: SupervisorOptions) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const store = yield* TeamStore
      const work = yield* Queue.unbounded<Work>()
      const scope = yield* Effect.scope
      const connections = yield* McpConnections
      const running = new Map<
        string,
        {
          readonly child: ChildProcess
          readonly adapter: Adapter
          readonly token: string
          readonly secrets: ReadonlyArray<string>
          readonly teamId: string
          readonly agentId: string
        }
      >()
      /** Launches being stopped now. */
      const stopping = new Set<string>()
      /** Approvals whose answer was written to the agent. A restart ends every launch, so memory is enough. */
      const answered = new Set<string>()

      const crash = crashPoint(options.crashAt)

      /** Saves what C3Code sends an agent, then sends it. Nothing is sent that was not saved. */
      const writeTo = (launchId: string, text: string) =>
        Effect.gen(function* () {
          const target = running.get(launchId)
          if (target === undefined) return
          yield* Effect.orDie(
            store.saveRaw(
              [
                {
                  teamId: target.teamId,
                  agentId: target.agentId,
                  launchId,
                  direction: "to-agent",
                  at: new Date().toISOString(),
                  text: text.replace(/\n$/, ""),
                },
              ],
              target.secrets,
            ),
          )
          // If writing fails, the agent has exited, and its exit is handled separately.
          yield* Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                const stdin = target.child.stdin
                if (stdin === null || !stdin.writable) return resolve()
                stdin.write(text, () => resolve())
              }),
          )
        })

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
        // An adapter may refuse a program that lacks its safeguards (dsh without C3Code's plugin).
        const refused =
          provider === undefined
            ? "no program is configured for this provider"
            : (ADAPTERS[agent.provider].preflight?.(provider) ?? null)
        if (provider === undefined || refused !== null) {
          // Nothing was started, so nothing can be running.
          yield* system(teamId, { _tag: "RecordEnd", agentId: agent.id, launchId, confirmed: true, detail: refused! })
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
        const secret = options.secrets?.[agent.provider] ?? null
        running.set(launchId, {
          child,
          adapter,
          token,
          secrets: secret === null ? [token] : [token, secret],
          teamId,
          agentId: agent.id,
        })
        // Each line is saved raw, then decoded, in the order it came (decoding rule 2).
        createInterface({ input: child.stdout }).on("line", (text) => {
          Queue.offerUnsafe(work, {
            type: "line",
            teamId,
            agentId: agent.id,
            launchId,
            text,
            at: new Date().toISOString(),
          })
        })
        void exited.then(() => {
          running.delete(launchId)
          Queue.offerUnsafe(work, { type: "ended", teamId, agentId: agent.id, launch })
        })
        // Saved before the agent gets its token, so its first call is already allowed.
        yield* system(teamId, { _tag: "RecordProcess", agentId: agent.id, launchId, pid, startTime })
        yield* writeTo(
          launchId,
          adapter.hello({ mcpUrl: options.mcpUrl, token, role: agent.role, resume: saved.sessionId, secret, access }),
        )
        yield* Effect.sleep(options.readyTimeoutMs ?? 30_000).pipe(
          Effect.andThen(Queue.offer(work, { type: "late", teamId, agentId: agent.id, launchId })),
          Effect.forkIn(scope),
        )
      })

      const send = Effect.fnUntraced(function* (teamId: string, agent: Agent, launchId: string) {
        const target = running.get(launchId)
        if (target === undefined) return false
        const turnId = randomUUID()
        const input = yield* system(teamId, { _tag: "BeginTurn", agentId: agent.id, launchId, turnId })
        if (input === undefined) return false
        yield* crash("before-send", agent)
        // If writing fails, the agent has exited, and its exit is handled separately.
        yield* writeTo(launchId, target.adapter.turn(turnId, input))
        yield* crash("after-send", agent)
        return true
      })

      const stop = Effect.fnUntraced(function* (teamId: string, agent: Agent, launch: Launch) {
        if (stopping.has(launch.launchId)) return false
        stopping.add(launch.launchId)
        // Withdraw what nobody answered before closing (M3 plan 3.5). The user can no longer
        // answer them: the team is not active, and they are voided when the launch ends.
        const target = running.get(launch.launchId)
        const team = yield* Effect.orDie(store.load(teamId))
        for (const a of team.approvals) {
          if (a.launchId !== launch.launchId || a.state !== "pending" || answered.has(a.id)) continue
          answered.add(a.id)
          if (target !== undefined) yield* writeTo(launch.launchId, target.adapter.cancel(a.key))
        }
        // Close the program, not just its turn. Interrupting alone could let it act on
        // messages it already has. Closing its input means it cannot get any more.
        const child = running.get(launch.launchId)?.child
        child?.stdin?.end()
        const grace = options.closeGraceMs?.[agent.provider] ?? ADAPTERS[agent.provider].closeGraceMs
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
        return true
      })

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

      /** Lists a task's changes once its worker has submitted and finished the turn (M3 plan 3.6). */
      const checkScope = Effect.fnUntraced(function* (teamId: string, taskId: string) {
        const team = yield* Effect.orDie(store.load(teamId))
        const agent = Object.values(team.agents).find((a) => a.taskId === taskId)
        const worktree = agent === undefined ? undefined : own(team.worktrees, agent.id)
        const contract = team.approved?.plan.tasks.find((t) => t.taskId === taskId)
        if (agent === undefined || worktree === undefined || contract === undefined) return false
        if (own(team.results, taskId) === undefined || own(team.scopes, taskId) !== undefined || agent.turn !== null) {
          return false
        }
        const changed = yield* Effect.promise(() => changedFiles(worktree.path, worktree.base))
        if (changed === null) return false
        const saved = yield* system(teamId, {
          _tag: "RecordScope",
          taskId,
          changed,
          outside: outsideScope(changed, contract.scope),
        })
        return saved !== undefined
      })

      /** Carries out one intent. The state is checked again first: its moment may have passed. */
      const carryOut = Effect.fnUntraced(function* (teamId: string, intent: Intent) {
        const team: Team = yield* Effect.orDie(store.load(teamId))
        switch (intent._tag) {
          case "AnswerApproval":
            return yield* answer(teamId, intent.approvalId)
          case "CheckScope":
            return yield* checkScope(teamId, intent.taskId)
          case "StartLaunch": {
            const agent = own(team.agents, intent.agentId)
            if (team.status !== "active" || agent?.process !== "requested") return false
            yield* start(teamId, agent)
            return true
          }
          case "SendTurn": {
            const agent = own(team.agents, intent.agentId)
            if (team.status !== "active" || agent?.launchId !== intent.launchId || agent.process !== "running") {
              return false
            }
            return yield* send(teamId, agent, intent.launchId)
          }
          case "StopLaunch": {
            const agent = own(team.agents, intent.agentId)
            const launch = agent === undefined ? null : launchOf(agent)
            if (team.status !== "stopping" || agent === undefined || launch?.launchId !== intent.launchId) return false
            if (hasEnded(agent.process) || agent.process === "requested") return false
            return yield* stop(teamId, agent, launch)
          }
        }
      })

      /**
       * Carries out the team's pending intents in order. Each is marked started before it
       * begins and done (or skipped) after, so none can run twice, even across a crash.
       */
      const runOutbox = Effect.fnUntraced(function* (teamId: string) {
        const pending: ReadonlyArray<OutboxEntry> = yield* Effect.orDie(store.pendingIntents(teamId))
        for (const entry of pending) {
          if (!(yield* Effect.orDie(store.markIntent(entry.id, "pending", "started")))) continue
          const team = yield* Effect.orDie(store.load(teamId))
          yield* crash(`intent:${entry.intent._tag}`, agentOfIntent(team, entry.intent))
          const acted = yield* carryOut(teamId, entry.intent)
          yield* Effect.orDie(store.markIntent(entry.id, "started", acted ? "done" : "skipped"))
        }
      })

      const onSignal = Effect.fnUntraced(function* (
        item: Extract<Work, { readonly type: "line" }>,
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
        for (const entry of yield* Effect.orDie(store.outbox(teamId))) {
          if (entry.status === "started") yield* Effect.orDie(store.markIntent(entry.id, "started", "uncertain"))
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

      return Context.make(Supervisor, { started: true as const }).pipe(Context.add(Recheck, { agent: recheck }))
    }),
  )

/** Removes the launch's secrets from everything it asked, before the request is saved. */
const redact = (request: ApprovalRequest, secrets: ReadonlyArray<string>): ApprovalRequest => {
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
