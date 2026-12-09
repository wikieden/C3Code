/**
 * What the supervisor's parts share: the options, the store, the work queue, the running
 * launches, and the few steps every part uses (saving and sending a line, running a system
 * command, recording a launch's end).
 */
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import type { ChildProcess } from "node:child_process"
import type { Access, Adapter } from "./chat/adapters.ts"
import { type Capabilities, type Command, PROCESS_DETAIL, type Provider } from "@c3code/contracts"
import type { Agent } from "../domain/index.ts"
import { McpConnections } from "../transport/http.ts"
import type { Check, Launch } from "../infra/processes.ts"
import type { Env } from "../infra/shellEnv.ts"
import { TeamStore } from "../app/store/TeamStore.ts"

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
  /** Tests only (M6): the HOME C3Code's git sees, with its own global config. */
  readonly gitHome?: string | undefined
  /** Tests only (M6): one JSON line per git call C3Code makes. */
  readonly gitLog?: string | undefined
  /** The capabilities `decide` uses (tests may override a provider's). Defaults to the adapters'. */
  readonly capabilities?: ((provider: Provider) => Capabilities) | undefined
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

export type Work =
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

export const launchOf = (agent: Agent): Launch | null =>
  agent.launchId === null ? null : { launchId: agent.launchId, pid: agent.pid, startTime: agent.startTime }

const DETAIL: Readonly<Record<Check, string>> = {
  exited: PROCESS_DETAIL.noneFound,
  alive: PROCESS_DETAIL.stillRunning,
  unknown: PROCESS_DETAIL.notChecked,
}

/** Test only: kills this server at the named point, such as `after-spawn:worker` or `intent:SendTurn:lead`. */
const crashPoint = (crashAt: string | undefined) => (point: string, agent: Agent | undefined) =>
  Effect.sync(() => {
    if (agent === undefined || crashAt !== `${point}:${agent.role}`) return
    process.kill(process.pid, "SIGKILL")
    // Never continue past the crash point while the signal arrives.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  })

/** Builds the state the supervisor's parts share. Runs inside the supervisor's layer. */
export const makeRuntime = (options: SupervisorOptions) =>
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

    return { options, store, work, scope, connections, running, stopping, answered, crash, writeTo, system, recordEnd }
  })

export type Runtime = Effect.Success<ReturnType<typeof makeRuntime>>
