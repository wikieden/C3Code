/**
 * Starting a launch, sending it a turn, and stopping it.
 */
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import { spawn } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { createInterface } from "node:readline"
import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { PROCESS_DETAIL } from "@c3code/contracts"
import { type Access, ADAPTERS, makeAdapter } from "./chat/adapters.ts"
import { type Agent, own, type Team } from "../domain/index.ts"
import { moveRef, teamRef } from "../infra/git/merge.ts"
import { makeGit } from "../infra/git/runner.ts"
import { checkLaunch, type Launch, MARKER, startTimeOf, stopLaunch } from "../infra/processes.ts"
import { proxyEnv } from "../infra/proxy.ts"
import { agentBaseEnv } from "../infra/shellEnv.ts"
import { hashToken } from "../app/store/TeamStore.ts"
import type { Runtime } from "./runtime.ts"

/** The launch steps, built on the shared runtime. */
export const makeLaunches = (rt: Runtime) => {
  const { options, store, work, scope, running, stopping, answered, crash, writeTo, system, recordEnd } = rt

  const git = makeGit({ workRoot: options.workRoot, home: options.gitHome, log: options.gitLog })

  /**
   * A detached worktree of the repository (M6 decision 7). A relaunch reuses it, with the
   * work so far. With the Git layer, every worktree starts from the team's start commit,
   * recorded once when the plan was approved; C3Code's ref keeps that commit.
   */
  const makeWorktree = async (teamId: string, team: Team, agent: Agent, path: string) => {
    const repo = options.repo!
    const base = team.git === null ? (await git.out(repo, ["rev-parse", "HEAD"]))?.trim() : team.git.base
    if (base == null || base === "") return null
    const branch = team.git === null || agent.taskId === null ? "" : teamRef(teamId, `tasks/${agent.taskId}`)
    if (team.git !== null && !(await moveRef(git, repo, teamRef(teamId, "base"), base, null))) return null
    if (existsSync(path)) {
      return (await git.out(path, ["rev-parse", "--is-inside-work-tree"]))?.trim() === "true"
        ? { path, branch, base }
        : null
    }
    mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 })
    const added = await git.out(repo, ["worktree", "add", "--detach", path, base])
    return added === null ? null : { path, branch, base }
  }
  const baseEnv = agentBaseEnv(options.baseEnv ?? process.env).env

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
      provider === undefined ? PROCESS_DETAIL.noProgram : (ADAPTERS[agent.provider].preflight?.(provider) ?? null)
    if (provider === undefined || refused !== null) {
      // Nothing was started, so nothing can be running.
      yield* system(teamId, { _tag: "RecordEnd", agentId: agent.id, launchId, confirmed: true, detail: refused! })
      return
    }
    options.onLaunch?.({ teamId, agentId: agent.id, launchId, token })
    const team = yield* Effect.orDie(store.load(teamId))
    // M6 plan 2.6: with the Git layer, the reviewer reads the merged result too. `decide`
    // refuses every approval it asks for, so it can only read.
    const roles = options.accessRoles ?? (team.git === null ? ["worker"] : ["worker", "reviewer"])
    const access: Access = options.access === "worker-tools" && roles.includes(agent.role) ? "worker-tools" : "none"
    // Its own folder: a worktree for an M3 worker, the merged result for an M6 reviewer,
    // otherwise an empty folder.
    const review = agent.role === "reviewer" ? (team.git?.review ?? null) : null
    const cwd = review?.path ?? join(options.workRoot, teamId, agent.id)
    const worktree = review === null && access === "worker-tools" && options.repo !== undefined
    if (worktree) {
      const made = yield* Effect.promise(() => makeWorktree(teamId, team, agent, cwd))
      if (made === null) {
        yield* system(teamId, {
          _tag: "RecordEnd",
          agentId: agent.id,
          launchId,
          confirmed: true,
          detail: PROCESS_DETAIL.noWorktree,
        })
        return
      }
      yield* system(teamId, { _tag: "RecordWorktree", agentId: agent.id, ...made })
    } else if (review === null) mkdirSync(cwd, { recursive: true, mode: 0o700 })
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

  return { start, send, stop }
}
