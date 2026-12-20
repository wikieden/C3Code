/**
 * O4, O6: a real server and ptyd, and the fake CLI (fixtures/fake-terminal-cli.mjs) running the
 * hooks found in its own settings file, put there by C3Code's installer.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import * as Effect from "effect/Effect"
import { afterEach } from "vitest"
import type { Team } from "@c3code/contracts"
import { applyInstall, installChanges } from "../src/infra/hooks/install.ts"
import { CLAUDE_HOOKS } from "../src/runtime/providers/claude.ts"
import { CODEX_HOOKS } from "../src/runtime/providers/codex.ts"
import { plan, World } from "./harness.ts"
import { rpcClient } from "./rpcClient.ts"
import { stopWorldPtyd } from "./terminalWorld.ts"

const FAKE = join(import.meta.dirname, "fixtures", "fake-terminal-cli.mjs")
export const worlds: Array<World> = []
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await stopWorldPtyd(w)
    await w.cleanup()
  }
})

export type Cli = "claude" | "codex"
export const worker = (team: Team) => team.agents["w-api"]!

export const setup = async (
  provider: Cli,
  options: {
    readonly install?: boolean
    readonly access?: "ask" | "auto"
    /** O6: the config's list of guarded commands. */
    readonly guarded?: ReadonlyArray<string>
    /** Hook calls the program makes before its own first ones. */
    readonly before?: ReadonlyArray<Readonly<Record<string, unknown>>>
    /** Kills the server at this point. Starting it again with `server` does not. */
    readonly crashAt?: string
    /** The program's input box keeps a message when Enter is pressed. */
    readonly noSubmit?: boolean
    readonly workLimitMs?: number
  } = {},
) => {
  const task = { taskId: "api", goal: "goal of api", scope: ["src/api"], doneWhen: "it works", provider }
  const w = new World({ plan: plan([task]), lifetimeMs: 60_000 })
  worlds.push(w)
  const cliLog = join(w.dir, "cli.jsonl")
  const control = join(w.dir, "control.jsonl")
  const env = { CLAUDE_CONFIG_DIR: join(w.dir, "claude-config"), CODEX_HOME: join(w.dir, "codex-home"), HOME: w.dir }
  for (const dir of [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME]) mkdirSync(dir)
  if (options.install !== false) {
    for (const hooks of [CLAUDE_HOOKS, CODEX_HOOKS]) {
      const home = join(w.dir, "c3code")
      applyInstall(installChanges(hooks.plan(env), home), home)
    }
  }
  const fake = { command: process.execPath, args: [FAKE] }
  const fakeEnv = {
    FAKE_CLI_LOG: cliLog,
    FAKE_CLI_CONTROL: control,
    FAKE_CLI_HOOKS: provider,
    FAKE_CLI_BEFORE: JSON.stringify(options.before ?? []),
    ...(options.noSubmit === true ? { FAKE_CLI_NO_SUBMIT: "1" } : {}),
  }
  const server = {
    extraProviders: { claude: fake, codex: fake },
    terminal: { workers: { claude: fake, codex: fake }, access: options.access, guarded: options.guarded },
    providerEnv: { claude: fakeEnv, codex: fakeEnv },
    env,
    ...(options.workLimitMs === undefined ? {} : { workLimitMs: options.workLimitMs }),
  }
  await w.start(options.crashAt === undefined ? server : { ...server, crashAt: options.crashAt })
  const cli = () =>
    existsSync(cliLog)
      ? readFileSync(cliLog, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, any>)
      : []
  let calls = 0
  /** Makes the program call its hook, and waits until it has. */
  const call = async (fields: Readonly<Record<string, unknown>>) => {
    appendFileSync(control, `${JSON.stringify(fields)}\n`)
    const line = calls++
    await w.until(`call ${line}`, () => cli().some((e) => e.event === "control" && e.line === line))
  }
  const hook = (hook_event_name: string, fields: Readonly<Record<string, unknown>> = {}) =>
    call({ hook_event_name, ...fields })
  /** O6: the program uses a tool as the real CLI would, with its hooks and questions, and does not wait for the end. */
  const act = (tool_input: Readonly<Record<string, unknown>>, more: Readonly<Record<string, unknown>> = {}) =>
    call({ act: { tool_name: "Bash", tool_input, ask: options.access !== undefined, ...more } })
  /** How each of those ended, in the order they did. */
  const acts = () => cli().filter((e) => e.event === "act")
  /** O5: the worker submits its result, so ending a turn brings no reminder. */
  const submit = () => call({ run: 'c3code submit "done"' })
  /** Everything typed into the program. */
  const input = () =>
    cli()
      .filter((e) => e.event === "input")
      .map((e) => e.data as string)
      .join("")
  const type = async (data: string) => {
    const { launchId } = (await w.team()).agents["w-api"]!
    await Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(rpcClient(w.port, w.userToken), (client) =>
          client.WriteTerminal({ teamId: "team", agentId: "w-api", launchId: launchId!, data }),
        ),
      ),
    )
  }
  const say = (text: string) => w.user({ _tag: "SendToAgent", agentId: "w-api", text })
  return { w, server, cli, call, hook, input, type, say, worker, submit, act, acts }
}
export type HookWorld = Awaited<ReturnType<typeof setup>>

export const pauseFor = (ms: number) => new Promise((done) => setTimeout(done, ms))
