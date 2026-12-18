/**
 * O5: a real server and ptyd, a simulated lead (and reviewer) in chat, and the fake CLI as a
 * worker in a terminal, with C3Code's hooks installed in its settings so its turns end. The
 * worker runs `c3code` as an agent's own shell tool would.
 */
import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach } from "vitest"
import type { Plan } from "@c3code/contracts"
import type { Behavior } from "../sim/script.ts"
import { applyInstall, installChanges } from "../src/infra/hooks/install.ts"
import { CLAUDE_HOOKS } from "../src/runtime/providers/claude.ts"
import { plan, World } from "./harness.ts"
import { stopWorldPtyd } from "./terminalWorld.ts"

const FAKE = join(import.meta.dirname, "fixtures", "fake-terminal-cli.mjs")
const worlds: Array<World> = []
const folders: Array<string> = []
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await stopWorldPtyd(w)
    await w.cleanup()
  }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true })
})

export const makeRepo = () => {
  const repo = mkdtempSync(join(tmpdir(), "o5-repo-"))
  folders.push(repo)
  mkdirSync(join(repo, "src"))
  writeFileSync(join(repo, "src", "a.txt"), "a\n")
  const git = (...args: Array<string>) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo })
  git("init", "-q", "-b", "main")
  git("add", ".")
  git("commit", "-q", "-m", "start")
  return repo
}

export const task = {
  taskId: "api",
  goal: "goal of api",
  scope: ["src/api"],
  doneWhen: "api works",
  provider: "claude" as const,
}

export interface Ran {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export const setup = async (
  options: {
    readonly repo?: string
    readonly tasks?: Plan["tasks"]
    readonly reviewer?: Plan["reviewer"]
    readonly wait?: number
    readonly behavior?: Readonly<Record<string, Behavior>>
  } = {},
) => {
  const w = new World({
    plan: plan(options.tasks ?? [task], options.reviewer ?? null),
    lifetimeMs: 120_000,
    ...(options.behavior === undefined ? {} : { behavior: options.behavior }),
  })
  worlds.push(w)
  const cliLog = join(w.dir, "cli.jsonl")
  const control = join(w.dir, "control.jsonl")
  const env = { CLAUDE_CONFIG_DIR: join(w.dir, "claude-config"), CODEX_HOME: join(w.dir, "codex-home"), HOME: w.dir }
  for (const dir of [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME]) mkdirSync(dir)
  const home = join(w.dir, "c3code")
  applyInstall(installChanges(CLAUDE_HOOKS.plan(env), home), home)
  const fake = { command: process.execPath, args: [FAKE] }
  const fakeEnv = {
    FAKE_CLI_LOG: cliLog,
    FAKE_CLI_CONTROL: control,
    FAKE_CLI_HOOKS: "claude",
    ...(options.wait === undefined ? {} : { C3CODE_WAIT: String(options.wait) }),
  }
  const server = {
    ...(options.repo === undefined ? {} : { repo: options.repo, access: "worker-tools" as const }),
    extraProviders: { claude: fake },
    terminal: { workers: { claude: fake } },
    providerEnv: { claude: fakeEnv },
    env,
  }
  await w.start(server)
  const cli = () =>
    existsSync(cliLog)
      ? readFileSync(cliLog, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, any>)
      : []
  let lines = 0
  const send = async (fields: Readonly<Record<string, unknown>>) => {
    appendFileSync(control, `${JSON.stringify(fields)}\n`)
    const line = lines++
    await w.until(`control line ${line}`, () => cli().some((e) => e.event === "control" && e.line === line), 60_000)
    return line
  }
  /** Runs a command in the worker's terminal, as its own shell tool would. */
  const run = async (command: string, input?: string): Promise<Ran> => {
    const line = await send({ run: command, ...(input === undefined ? {} : { input }) })
    const ran = cli().find((e) => e.event === "run" && e.line === line)!
    return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr }
  }
  const hook = (hook_event_name: string, fields: Readonly<Record<string, unknown>> = {}) =>
    send({ hook_event_name, ...fields })
  const input = () =>
    cli()
      .filter((e) => e.event === "input")
      .map((e) => e.data as string)
      .join("")
  const start = () => cli().find((e) => e.event === "start")!
  return { w, server, cli, run, hook, input, start }
}
export type T = Awaited<ReturnType<typeof setup>>
