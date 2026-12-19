/**
 * O3: the agent runtimes this server offers, as one AgentRuntime for the executor. An agent
 * runs in a terminal when the user chose that for it (O5-3), otherwise in chat, the default
 * (ORCA-ROUTE-PLAN decision D). Its saved `runtime` says which, for starting, sending,
 * stopping and after a restart.
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { Agent } from "@c3code/core"
import { type AgentRuntime, AgentRuntimes, TerminalHost } from "../app/ports.ts"
import { TerminalWatch } from "../app/terminalWatch.ts"
import { type ChatRuntimeOptions, makeChatRuntime } from "./chat/runtime.ts"
import { ADAPTERS } from "./providers/index.ts"
import { makeTerminalRuntime, runsInTerminal, type TerminalRuntimeOptions } from "./terminal/runtime.ts"

export type TerminalConfig = Omit<TerminalRuntimeOptions, "definitions">

/** One runtime for the executor, sending each call to the runtime its launch runs in. */
export const routed = (chat: AgentRuntime, terminal: AgentRuntime) => {
  const of = (agent: Agent) => (runsInTerminal(agent) ? terminal : chat)
  const runtime: AgentRuntime = {
    start: (teamId, agent) => of(agent).start(teamId, agent),
    send: (teamId, agent, launchId) => of(agent).send(teamId, agent, launchId),
    stop: (teamId, agent, launch) => of(agent).stop(teamId, agent, launch),
    secretsOf: (launchId) => terminal.secretsOf(launchId) ?? chat.secretsOf(launchId),
    stopping: (launchId) => terminal.stopping(launchId) || chat.stopping(launchId),
    // Only a chat launch sends lines, writes or answers.
    decoderOf: (launchId) => chat.decoderOf(launchId),
    write: (launchId, text) => chat.write(launchId, text),
    answer: (launchId, key, approve, note) => chat.answer(launchId, key, approve, note),
    adopt: (saved) => terminal.adopt(saved.filter(({ agent }) => agent.runtime === "terminal")),
    recovered: Effect.andThen(chat.recovered, terminal.recovered),
  }
  return runtime
}

/** The chat runtime, and the terminal runtime for the agents the user chose to run in one (O5-3). */
export const agentRuntimes = (chat: ChatRuntimeOptions, terminal: TerminalConfig) =>
  Layer.effect(
    AgentRuntimes,
    Effect.gen(function* () {
      const terminals = yield* TerminalHost
      const watch = yield* TerminalWatch
      const options: TerminalRuntimeOptions = {
        ...terminal,
        // A hook call names its CLI itself (O6), so the name may be any text.
        definitions: (provider) => (Object.hasOwn(ADAPTERS, provider) ? ADAPTERS[provider].terminal : undefined),
      }
      return {
        make: (host) =>
          Effect.gen(function* () {
            const chatRuntime = yield* makeChatRuntime(host, chat)
            const terminalRuntime = yield* makeTerminalRuntime(host, options).pipe(
              Effect.provideService(TerminalHost, terminals),
              Effect.provideService(TerminalWatch, watch),
            )
            return routed(chatRuntime, terminalRuntime)
          }),
      }
    }),
  )
