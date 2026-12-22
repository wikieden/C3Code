/**
 * The terminal runtime (O3, the Orca route): an agent is the user's own CLI in a terminal
 * that ptyd holds (apps/ptyd), in its own worktree, with the user's own login. C3Code hands
 * it its first turn on its command line and later ones by bracketed paste (paste.ts).
 *
 * What C3Code knows about it comes from ptyd (the program started, it exited), its processes,
 * git, and since O4 the CLI's own hooks, if the user installed C3Code's (app/terminalWatch.ts):
 * they say when a turn ends and when a message was taken. Without them its first turn stays
 * open until the user says it is done or its program exits, and later messages wait. Its output
 * is read only for its own status reports, which are shown and nothing more.
 *
 * Its terminals outlive the server. After a restart, `adopt` takes back the launches whose
 * program still runs in ptyd, and they go on (Recover's `kept`); every other launch ended.
 */
import * as Effect from "effect/Effect"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { PROCESS_DETAIL, type Provider, type TerminalAccess } from "@c3code/contracts"
import { type Agent, own } from "@c3code/core"
import type { RuntimeHost } from "../../app/executor/executor.ts"
import type { AgentRuntime, Launch, TerminalConnection } from "../../app/ports.ts"
import { TerminalHost } from "../../app/ports.ts"
import { hashToken, TeamStore } from "../../app/store/TeamStore.ts"
import { TerminalWatch } from "../../app/terminalWatch.ts"
import type { CallFiles } from "../../infra/calls/files.ts"
import { CALLS_ENV } from "../../infra/calls/script.ts"
import { makeGit } from "../../infra/git/runner.ts"
import { hookSetup } from "../../infra/hooks/install.ts"
import type { HookFiles } from "../../infra/hooks/launchFiles.ts"
import { HOOK_ANSWERS_ENV, HOOK_CONFIG_ENV } from "../../infra/hooks/script.ts"
import { MARKER, startTimeOf, stopLaunch } from "../../infra/processes.ts"
import { type Env, terminalBaseEnv } from "../../infra/shellEnv.ts"
import { commandGuide, pointerText, terminalFirstTurn } from "../prompts.ts"
import { makeWorktree } from "../worktree.ts"
import { realOrSame } from "./hooks.ts"
import { pasteReady, pasteSteps, typePaste } from "./paste.ts"
import type { TerminalProgram } from "./program.ts"
import { watchedOutput } from "./output.ts"

export interface TerminalRuntimeOptions {
  /** The CLI to start for each provider whose agents may run in a terminal. */
  readonly programs: Readonly<
    Partial<Record<Provider, { readonly command: string; readonly args?: ReadonlyArray<string> | undefined }>>
  >
  /** How each provider runs in a terminal (runtime/providers). */
  readonly definitions: (provider: Provider) => TerminalProgram | undefined
  /** Default "full" (ORCA-ROUTE-PLAN section 1). */
  readonly access?: TerminalAccess | undefined
  /** O6: the commands that wait for the user's approval in every mode (core's guard.ts). */
  readonly guarded: ReadonlyArray<string>
  /** O4: each launch's hook address and token (infra/hooks/launchFiles.ts). */
  readonly hookFiles: HookFiles
  /** O4: C3Code's own folder, where `hooks install` put the script. */
  readonly home: string
  /** O5: each launch's folder for the `c3code` command (infra/calls/files.ts). */
  readonly callFiles: CallFiles
  /** O5: the folder holding the `c3code` command, put first on each launch's PATH. */
  readonly commandDir: string
  readonly workRoot: string
  /** O5-3: the agents this server has, named in the lead's guide for a plan's "provider". */
  readonly planProviders?: ReadonlyArray<string> | undefined
  readonly repo?: string | undefined
  readonly gitHome?: string | undefined
  readonly gitLog?: string | undefined
  /** The user's shell environment (infra/shellEnv.ts); this process's by default. */
  readonly baseEnv?: Env | undefined
  /** Per-provider changes to the environment, as for the chat runtime. */
  readonly providerEnv?: Readonly<Partial<Record<Provider, Readonly<Record<string, string | null>>>>> | undefined
  /** How long a stop waits for the program to end after its terminal hangs up. Default 3 s. */
  readonly stopGraceMs?: number | undefined
  /** How long `send` waits for the program to take a paste. Default 10 s. */
  readonly pasteReadyMs?: number | undefined
  /** The longest first turn, in characters (default MAX_FIRST_TURN); tests set it lower. */
  readonly maxFirstTurn?: number | undefined
}

/** A terminal's size before any window shows it. */
const COLS = 120
const ROWS = 32

/** After a restart: how long a message that was being typed may stay untaken before C3Code acts. */
const UNTAKEN_MS = 5_000
const ENTER = { afterMs: 0, data: "\r" }

/** The longest first turn on a command line, in characters. macOS allows 1 MiB for everything. */
export const MAX_FIRST_TURN = 100_000

/** Who decides which agents run here: workers whose provider has a program and a definition. */
/**
 * O5-3: an agent runs in a terminal when the user chose that for it (or, for an agent started
 * before O5-3, when its last launch did). One whose program is missing then fails to start;
 * it never falls back to chat.
 */
export const runsInTerminal = (agent: Agent) => agent.runtime === "terminal"

interface Running {
  readonly teamId: string
  readonly agentId: string
  readonly launch: Launch
  readonly program: TerminalProgram
}

/** The environment a provider's CLI gets, before what belongs to one launch. */
export const cliEnv = (
  options: Pick<TerminalRuntimeOptions, "baseEnv" | "providerEnv">,
  provider: Provider,
  launchId: string,
) => {
  const env: Record<string, string> = { ...terminalBaseEnv(options.baseEnv ?? process.env).env }
  for (const [name, value] of Object.entries(options.providerEnv?.[provider] ?? {})) {
    if (value === null) delete env[name]
    else env[name] = value.replaceAll("{launch}", launchId)
  }
  return env
}

/** Builds the terminal runtime for one executor. Runs inside the supervisor's layer. */
export const makeTerminalRuntime = (host: RuntimeHost, options: TerminalRuntimeOptions) =>
  Effect.gen(function* () {
    const store = yield* TeamStore
    const terminals = yield* TerminalHost
    const watch = yield* TerminalWatch
    const { scope, crash, system, recordEnd } = host
    const git = makeGit({ workRoot: options.workRoot, home: options.gitHome, log: options.gitLog })
    const access = options.access ?? "full"
    /** The folder an agent's program runs in. */
    const folderOf = (teamId: string, agentId: string) => join(options.workRoot, teamId, agentId)
    const running = new Map<string, Running>()
    /** After a restart: messages that were being typed (finishTyping). */
    const untaken: Array<Effect.Effect<void>> = []
    const stopping = new Set<string>()
    /** Exits already reported, so each is reported once (exit event, or ptyd going away). */
    const ended = new Set<string>()

    /** Programs ptyd said exited, kept so an exit that comes before its launch is registered still counts. */
    const exits = new Set<string>()

    const hooksOf = (provider: string) => options.definitions(provider as Provider)?.hooks

    /** The mode a running program was started in: since then the config may name another one. */
    const startedWith = (agent: Agent) => agent.access ?? access

    /** Lets the launch's hooks reach this server, with a new token, and returns what they are told. */
    const hook = (
      teamId: string,
      agent: Agent,
      launchId: string,
      definition: TerminalProgram,
      mode: TerminalAccess,
    ) => {
      const token = randomBytes(32).toString("base64url")
      const launch = { folder: realOrSame(folderOf(teamId, agent.id)), access: mode }
      watch.watch({
        teamId,
        agentId: agent.id,
        launchId,
        token,
        provider: agent.provider,
        fact: (payload) => definition.hooks.fact(payload, launch),
        action: definition.hooks.action,
        // A guarded command is also held when an agent that this one runs is another CLI.
        ask: (provider, payload) => hooksOf(provider)?.ask(payload, launch) ?? null,
        reply: (provider, answer) => hooksOf(provider)?.reply(answer) ?? "",
        guarded: options.guarded,
        waiting: () => options.hookFiles.take(launchId),
      })
      return options.hookFiles.open(launchId, token, options.guarded)
    }
    const unhook = (launchId: string) => {
      watch.forget(launchId)
      options.hookFiles.close(launchId)
      options.callFiles.close(launchId)
    }

    const report = (launchId: string) => {
      const target = running.get(launchId)
      if (target === undefined || ended.has(launchId)) return
      ended.add(launchId)
      running.delete(launchId)
      unhook(launchId)
      host.ended({ type: "ended", teamId: target.teamId, agentId: target.agentId, launch: target.launch })
    }

    const output = watchedOutput(watch.output)
    // One connection, made when first needed. Every launch here is attached to it, so its exit
    // arrives here. If ptyd goes away, every launch is reported ended: the process check that
    // follows says whether its programs still run, and nothing is started again by itself.
    let current: TerminalConnection | null = null
    let pending: Promise<TerminalConnection | null> | null = null
    const connect = async (startIfNone: boolean): Promise<TerminalConnection | null> => {
      if (current !== null) return current
      pending ??= (startIfNone ? terminals.connect() : terminals.find())
        .then((c) => {
          if (c === null) return null
          c.onOutput((terminalId, _, data) => output.live(terminalId, data))
          c.onExit((terminalId) => {
            exits.add(terminalId)
            report(terminalId)
          })
          c.onClose(() => {
            current = null
            for (const launchId of running.keys()) report(launchId)
          })
          current = c
          return c
        })
        .finally(() => (pending = null))
      const found = await pending
      // A look that found no ptyd was under way; this caller needs one started.
      return found === null && startIfNone ? connect(true) : found
    }
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        // The programs go on without this server, so their hook files stay for the next one.
        running.clear()
        current?.close()
      }),
    )

    const end = (teamId: string, agentId: string, launchId: string, detail: string) =>
      Effect.andThen(
        Effect.sync(() => unhook(launchId)),
        system(teamId, { _tag: "RecordEnd", agentId, launchId, confirmed: true, detail }),
      )

    const envFor = (provider: Provider, launchId: string) => cliEnv(options, provider, launchId)

    const start = Effect.fnUntraced(function* (teamId: string, agent: Agent) {
      yield* crash("requested", agent)
      const launchId = randomUUID()
      // O5: its `c3code` command reads it from the launch's folder; the server keeps only its hash.
      const token = randomBytes(32).toString("base64url")
      const tokenHash = hashToken(token)
      const env = envFor(agent.provider, launchId)
      const found = options.definitions(agent.provider)
      yield* system(teamId, {
        _tag: "BeginLaunch",
        agentId: agent.id,
        launchId,
        tokenHash,
        runtime: "terminal",
        hooks: found === undefined ? undefined : hookSetup(found.hooks.plan(env), options.home),
        access,
      })
      const saved = own((yield* Effect.orDie(store.load(teamId))).agents, agent.id)
      if (saved?.launchId !== launchId) return

      const program = options.programs[agent.provider]
      const definition = options.definitions(agent.provider)
      if (program === undefined || definition === undefined) {
        return yield* end(teamId, agent.id, launchId, PROCESS_DETAIL.noProgram)
      }
      const team = yield* Effect.orDie(store.load(teamId))
      // O5-3: each role's folder, as in chat: a worker's own worktree, the merged result for a
      // reviewer with the Git layer, otherwise an empty folder of its own.
      const review = agent.role === "reviewer" ? (team.git?.review ?? null) : null
      const cwd = review?.path ?? folderOf(teamId, agent.id)
      if (agent.role === "worker" && options.repo !== undefined) {
        const made = yield* Effect.promise(() => makeWorktree(git, options.repo!, teamId, team, agent, cwd))
        if (made === null) return yield* end(teamId, agent.id, launchId, PROCESS_DETAIL.noWorktree)
        yield* system(teamId, { _tag: "RecordWorktree", agentId: agent.id, ...made })
      } else if (review === null) mkdirSync(cwd, { recursive: true, mode: 0o700 })

      // The first turn rides on the command line, so it is begun, and saved, before the
      // program starts. After a crash from here on, it may or may not have been handed over.
      const turnId = randomUUID()
      const input = yield* system(teamId, { _tag: "BeginTurn", agentId: agent.id, launchId, turnId })
      const text = input === undefined ? null : terminalFirstTurn(agent.role, input, options.planProviders)
      const refuse = (detail: string) =>
        Effect.gen(function* () {
          // Not started, so its messages certainly did not arrive.
          if (input !== undefined) {
            yield* system(teamId, {
              _tag: "TurnEnded",
              agentId: agent.id,
              launchId,
              turnId,
              providerTurnId: null,
              outcome: "failed",
            })
          }
          yield* end(teamId, agent.id, launchId, detail)
        })
      if (text !== null && text.length > (options.maxFirstTurn ?? MAX_FIRST_TURN))
        return yield* refuse(PROCESS_DETAIL.tooLong)
      yield* crash("before-spawn", agent)

      env[HOOK_CONFIG_ENV] = hook(teamId, agent, launchId, definition, access)
      // O6: only a complete installation of this version lets a hook wait for the user.
      if (saved.hooks === "installed") env[HOOK_ANSWERS_ENV] = "1"
      else delete env[HOOK_ANSWERS_ENV]
      const calls = options.callFiles.open(launchId, token, commandGuide(agent.role, options.planProviders))
      env[CALLS_ENV] = calls
      // By its name, so a CLI can allow this one command (claude.ts).
      env.PATH = `${options.commandDir}:${env.PATH ?? "/usr/bin:/bin"}`
      env.TERM = "xterm-256color"
      env.COLORTERM = "truecolor"
      // How C3Code finds this launch's processes, even ones that leave its process group.
      env[MARKER] = launchId
      const args = [...(program.args ?? []), ...definition.args({ access, cwd, calls, text })]
      const opened = yield* Effect.promise(async () => {
        try {
          const to = (await connect(true))!
          await to.open({
            terminalId: launchId,
            file: program.command,
            args,
            cwd,
            env,
            cols: COLS,
            rows: ROWS,
          })
          // Attached, so its exit and its status reports come here.
          // From the very start: it may have printed something before `open` answered.
          return await output.attach(to, launchId, 0)
        } catch {
          return null
        }
      })
      if (opened === null) return yield* refuse(PROCESS_DETAIL.noTerminal)
      const startTime = yield* Effect.promise(() => startTimeOf(opened.pid))
      const launch: Launch = { launchId, pid: opened.pid, startTime }
      running.set(launchId, { teamId, agentId: agent.id, launch, program: definition })
      if (opened.state === "exited" || exits.has(launchId)) report(launchId)
      yield* crash("after-spawn", agent)
      if (startTime === null) {
        // Without a start time it cannot be identified later, so it cannot be trusted to run.
        yield* Effect.promise(async () => (await connect(false).catch(() => null))?.signal(launchId, "SIGKILL"))
        return
      }
      yield* system(teamId, { _tag: "RecordProcess", agentId: agent.id, launchId, pid: opened.pid, startTime })
      if (input !== undefined) {
        // Handed over: the program started with the turn on its command line. The turn's
        // id serves as the provider's, which a terminal does not show.
        yield* system(teamId, { _tag: "TurnStarted", agentId: agent.id, launchId, turnId, providerTurnId: turnId })
      }
    })

    const send = Effect.fnUntraced(function* (teamId: string, agent: Agent, launchId: string) {
      const target = running.get(launchId)
      if (target === undefined || stopping.has(launchId)) return false
      const to = yield* Effect.promise(() => connect(false).catch(() => null))
      // Not ready for a paste: the messages stay queued, and nothing is typed.
      if (to === null || !(yield* Effect.promise(() => pasteReady(to, launchId, options.pasteReadyMs ?? 10_000)))) {
        return false
      }
      const turnId = randomUUID()
      const now = () => Effect.map(Effect.orDie(store.load(teamId)), (team) => own(team.agents, agent.id))
      // The user's keys wait until this is typed, so the check in BeginTurn (an empty prompt, no
      // open question) still holds when the first character is written.
      return yield* watch.typing(
        launchId,
        Effect.gen(function* () {
          const hooked = (yield* now())?.activity?.source === "hook"
          const input = yield* system(teamId, { _tag: "BeginTurn", agentId: agent.id, launchId, turnId })
          if (input === undefined) return false
          yield* crash("before-send", agent)
          const [paste, ...enter] = pasteSteps(target.program, pointerText(input))
          const pasted = yield* Effect.promise(() => typePaste(to, launchId, [paste!]))
          if (pasted) yield* crash("pasted", agent)
          const typed = pasted && (yield* Effect.promise(() => typePaste(to, launchId, enter)))
          // If writing fails, the program has exited, and its exit is handled separately.
          if (!typed) return true
          yield* crash("after-send", agent)
          // With hooks, the CLI says when it took the message. Without, writing it is all there is.
          if (!hooked) {
            const started = { agentId: agent.id, launchId, turnId, providerTurnId: turnId }
            yield* system(teamId, { _tag: "TurnStarted", ...started })
          }
          const { extraEnterMs } = target.program
          if (extraEnterMs === null) return true
          yield* Effect.sleep(extraEnterMs)
          // Only if the message was not taken yet: this Enter could otherwise answer a question
          // that opened since. Without hooks that cannot be known, so only where none is asked.
          const later = yield* now()
          const wanted = hooked
            ? later?.turn?.id === turnId && later.turn.phase === "sending" && later.activity?.state === "idle"
            : startedWith(agent) === "full"
          if (wanted) yield* Effect.promise(() => typePaste(to, launchId, [ENTER]))
          return true
          // A server that stops finishes typing first: text left without its Enter would wait in the
          // program's input box, and the agent with it (found by O8's runner).
        }).pipe(Effect.uninterruptible),
      )
    })

    const stop = Effect.fnUntraced(function* (teamId: string, agent: Agent, launch: Launch) {
      if (stopping.has(launch.launchId)) return false
      stopping.add(launch.launchId)
      const grace = options.stopGraceMs ?? 3_000
      yield* Effect.promise(async () => {
        // As closing its terminal window would: the program and its group get SIGHUP.
        const to = await connect(false).catch(() => null)
        if (to !== null && !exits.has(launch.launchId)) {
          const offs: Array<() => void> = []
          const exited = new Promise<void>((done) => {
            const timer = setTimeout(done, grace)
            const finish = () => {
              clearTimeout(timer)
              done()
            }
            offs.push(
              to.onExit((id) => id === launch.launchId && finish()),
              to.onClose(finish),
            )
          })
          await to.signal(launch.launchId, "SIGHUP").catch(() => {})
          await exited
          for (const off of offs) off()
        }
        return stopLaunch(launch)
      }).pipe(
        Effect.flatMap((check) => recordEnd(teamId, agent.id, launch, check)),
        Effect.ensuring(
          Effect.sync(() => {
            stopping.delete(launch.launchId)
            running.delete(launch.launchId)
            ended.add(launch.launchId)
            unhook(launch.launchId)
          }),
        ),
        Effect.forkIn(scope),
      )
      return true
    })

    /**
     * After a restart: an agent whose message was being typed when the server was killed. Hook calls
     * made meanwhile are read first, and say so if the program took it. If it did not, its text may
     * wait in the input box, so Enter is pressed, under the same conditions as a CLI's extra Enter.
     * If that does not help either, the turn ends as failed, and the user decides about the message.
     */
    const finishTyping = Effect.fnUntraced(function* (teamId: string, agent: Agent, launchId: string, turnId: string) {
      const waits = Effect.map(Effect.orDie(store.load(teamId)), (team) => {
        const now = own(team.agents, agent.id)
        const still = now?.launchId === launchId && now.turn?.id === turnId && now.turn.phase === "sending"
        return still && now.activity?.source === "hook" && now.activity.state === "idle" && !now.draft
      })
      const pause = Effect.sleep(UNTAKEN_MS)
      yield* pause
      const pressed = yield* watch.typing(
        launchId,
        Effect.gen(function* () {
          if (!(yield* waits)) return false
          return yield* Effect.promise(async () => {
            const to = await connect(false).catch(() => null)
            return to !== null && (await typePaste(to, launchId, [ENTER]))
          })
        }),
      )
      if (!pressed) return
      yield* pause
      if (!(yield* waits)) return
      const untakenTurn = { agentId: agent.id, launchId, turnId, providerTurnId: null }
      yield* system(teamId, { _tag: "TurnEnded", ...untakenTurn, outcome: "failed" })
    })

    /**
     * After a restart: the saved launches whose program still runs in ptyd, the same process
     * (pid and start time), are watched again and returned. ptyd is never started for this.
     */
    const adopt = (saved: ReadonlyArray<{ readonly teamId: string; readonly agent: Agent }>) =>
      Effect.promise(async () => {
        const wanted = saved.filter(
          ({ agent }) => agent.launchId !== null && agent.pid !== null && definitionOf(agent) !== undefined,
        )
        if (wanted.length === 0) return []
        const to = await connect(false).catch(() => null)
        const listed = (await to?.list().catch(() => null)) ?? []
        const kept: Array<string> = []
        for (const { teamId, agent } of wanted) {
          const info = listed.find((t) => t.terminalId === agent.launchId)
          if (to === null || info?.state !== "running" || info.pid !== agent.pid) continue
          if ((await startTimeOf(info.pid)) !== agent.startTime) continue
          const launch: Launch = { launchId: agent.launchId!, pid: agent.pid, startTime: agent.startTime }
          running.set(launch.launchId, { teamId, agentId: agent.id, launch, program: definitionOf(agent)! })
          try {
            await output.attach(to, launch.launchId, info.end)
            kept.push(launch.launchId)
            // Its hooks read this file on every call, so they find this server from now on.
            hook(teamId, agent, launch.launchId, definitionOf(agent)!, startedWith(agent))
            if (agent.turn?.phase === "sending")
              untaken.push(finishTyping(teamId, agent, launch.launchId, agent.turn.id))
          } catch {
            running.delete(launch.launchId)
          }
        }
        return kept
      })
    const definitionOf = (agent: Agent) => options.definitions(agent.provider)

    const runtime: AgentRuntime = {
      start,
      send,
      stop,
      // Its hook token and credential are only in its own files, and nothing it prints is saved.
      secretsOf: (launchId) => (running.has(launchId) ? [] : null),
      stopping: (launchId) => stopping.has(launchId),
      decoderOf: () => null,
      write: () => Effect.void,
      // O6: the agent's hook waits for the saved decision itself (app/terminalWatch.ts).
      answer: () => Effect.void,
      adopt,
      recovered: Effect.gen(function* () {
        options.hookFiles.keepOnly([...running.keys()])
        options.callFiles.keepOnly([...running.keys()])
        for (const finish of untaken.splice(0)) yield* Effect.forkIn(finish, scope)
      }),
    }
    return runtime
  })
