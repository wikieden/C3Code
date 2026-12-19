/**
 * O2 tests: a real ptyd for a World's server, with a terminal named after an agent's launch.
 * Agents run in chat until O3, so the tests open the terminal themselves.
 */
import { join } from "node:path"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import { ensurePtyd, findPtyd, type PtydClient } from "@c3code/ptyd/client"
import { Rejected } from "@c3code/contracts"
import { AgentHooks, RunningAgents, Terminals } from "../src/app/services.ts"
import * as TerminalWatch from "../src/app/terminalWatch.ts"
import type { World } from "./harness.ts"

/** For tests that assemble the server without terminals. No launch is watched, so no hook token is known. */
export const noTerminals = Layer.mergeAll(
  TerminalWatch.layer,
  Layer.succeed(Terminals, {
    watch: () => Stream.succeed({ _tag: "Absent" as const, reason: "no-terminal" as const }),
    write: () => Effect.fail(new Rejected({ reason: "no terminal" })),
    resize: () => Effect.fail(new Rejected({ reason: "no terminal" })),
  }),
  Layer.succeed(RunningAgents, { count: Effect.succeed({ chat: 0, terminal: 0 }) }),
  Layer.succeed(AgentHooks, {
    list: Effect.succeed([]),
    plan: () => Effect.fail(new Rejected({ reason: "no terminal" })),
    apply: () => Effect.fail(new Rejected({ reason: "no terminal" })),
  }),
)

export interface TestPtyd {
  readonly client: PtydClient
  readonly pid: number
  readonly stop: () => Promise<void>
}

/** Starts the ptyd this World's server looks for. Stop it before `world.cleanup()`. */
export const startTestPtyd = async (world: World, args: ReadonlyArray<string> = []): Promise<TestPtyd> => {
  const { client } = await ensurePtyd({ socket: join(world.dataDir, "ptyd", "ptyd.sock"), args })
  const pid = client.daemonPid
  const stop = async () => {
    const closed = new Promise<void>((done) => client.onClose(done))
    try {
      await client.shutdown(false)
    } catch {
      return
    }
    await closed
  }
  return { client, pid, stop }
}

/** The socket of the ptyd this World's server uses. */
export const ptydSocket = (world: World) => join(world.dataDir, "ptyd", "ptyd.sock")

/**
 * O3: stops the ptyd this World's server started for its terminal agents, and every program
 * in it. Call before `world.cleanup()`.
 */
export const stopWorldPtyd = async (world: World) => {
  const client = await findPtyd(ptydSocket(world)).catch(() => null)
  if (client === null) return
  const closed = new Promise<void>((done) => client.onClose(done))
  await client.shutdown(false).catch(() => {})
  await closed
}

/** Opens a terminal as this agent's, running `file`. */
export const openTerminal = async (
  world: World,
  ptyd: TestPtyd,
  agentId: string,
  file: string,
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string>> = {},
) => {
  const launchId = (await world.team()).agents[agentId]?.launchId
  if (launchId == null) throw new Error(`${agentId} has no launch`)
  return ptyd.client.open({
    terminalId: launchId,
    file,
    args,
    cwd: world.dir,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", TERM: "xterm-256color", LANG: "en_US.UTF-8", PS1: "$ ", ...env },
    cols: 80,
    rows: 24,
  })
}
