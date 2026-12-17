/**
 * O3: the agent runtimes this server offers, as one AgentRuntime for the executor. A launch
 * runs in a terminal when the terminal runtime takes its agent (a worker whose provider has a
 * terminal program configured), otherwise in chat. Chat stays the default (ORCA-ROUTE-PLAN
 * decision D). Once started, a launch stays with its runtime: the agent's saved `runtime`
 * says which, for sending, stopping and after a restart.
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
export const routed = (chat: AgentRuntime, terminal: AgentRuntime, inTerminal: (agent: Agent) => boolean) => {
  const of = (agent: Agent) => (agent.runtime === "terminal" ? terminal : chat)
  const runtime: AgentRuntime = {
    start: (teamId, agent) => (inTerminal(agent) ? terminal : chat).start(teamId, agent),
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

/** The chat runtime, and the terminal runtime for the workers `terminal` names. */
export const agentRuntimes = (chat: ChatRuntimeOptions, terminal: TerminalConfig) =>
  Layer.effect(
    AgentRuntimes,
    Effect.gen(function* () {
      const terminals = yield* TerminalHost
      const watch = yield* TerminalWatch
      const options: TerminalRuntimeOptions = { ...terminal, definitions: (provider) => ADAPTERS[provider].terminal }
      return {
        make: (host) =>
          Effect.gen(function* () {
            const chatRuntime = yield* makeChatRuntime(host, chat)
            const terminalRuntime = yield* makeTerminalRuntime(host, options).pipe(
              Effect.provideService(TerminalHost, terminals),
              Effect.provideService(TerminalWatch, watch),
            )
            return routed(chatRuntime, terminalRuntime, (agent) => runsInTerminal(options, agent))
          }),
      }
    }),
  )
