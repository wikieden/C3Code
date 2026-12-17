/**
 * The chat runtime (step A5): each launch is a bridge process that C3Code talks to one JSON
 * message per line, through the provider's adapter (runtime/chat/adapters.ts). It keeps the
 * running launches; the executor reaches it only through the AgentRuntime port.
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { ChildProcess } from "node:child_process"
import type { Provider } from "@c3code/contracts"
import type { Agent } from "@c3code/core"
import type { RuntimeHost } from "../../app/executor/executor.ts"
import { type AgentRuntime, AgentRuntimes } from "../../app/ports.ts"
import { TeamStore } from "../../app/store/TeamStore.ts"
import type { Env } from "../../infra/shellEnv.ts"
import type { Access, Adapter } from "./adapters.ts"
import { makeLaunches } from "./launches.ts"

export interface ChatRuntimeOptions {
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

/** Builds the chat runtime for one executor. Runs inside the supervisor's layer. */
export const makeChatRuntime = (host: RuntimeHost, options: ChatRuntimeOptions) =>
  Effect.gen(function* () {
    const store = yield* TeamStore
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

    const { start, send, stop } = makeLaunches({ host, options, store, running, stopping, writeTo })

    const runtime: AgentRuntime = {
      start,
      send,
      stop,
      secretsOf: (launchId) => running.get(launchId)?.secrets ?? null,
      stopping: (launchId) => stopping.has(launchId),
      decoderOf: (launchId) => {
        const target = running.get(launchId)
        return target === undefined ? null : (line) => target.adapter.decode(line)
      },
      write: writeTo,
      answer: (launchId, key, approve, note) =>
        Effect.suspend(() => {
          const target = running.get(launchId)
          return target === undefined ? Effect.void : writeTo(launchId, target.adapter.answer(key, approve, note))
        }),
      // A bridge never outlives the server that started it.
      adopt: () => Effect.succeed([]),
      recovered: Effect.void,
    }
    return runtime
  })

/** What the launch steps share (runtime/chat/launches.ts). */
export interface ChatState {
  readonly host: RuntimeHost
  readonly options: ChatRuntimeOptions
  readonly store: TeamStore["Service"]
  readonly running: Map<
    string,
    {
      readonly child: ChildProcess
      readonly adapter: Adapter
      readonly token: string
      readonly secrets: ReadonlyArray<string>
      readonly teamId: string
      readonly agentId: string
    }
  >
  readonly stopping: Set<string>
  readonly writeTo: (launchId: string, text: string) => Effect.Effect<void>
}

/** The chat runtime alone, for servers and tests without terminals (runtime/runtimes.ts has both). */
export const chatRuntimes = (options: ChatRuntimeOptions) =>
  Layer.succeed(AgentRuntimes, { make: (host) => makeChatRuntime(host, options) })
