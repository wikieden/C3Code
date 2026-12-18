/**
 * O5-1: the `c3code` command. A real server, a real ptyd, a simulated lead and reviewer in
 * chat, and the fake CLI as a worker in a terminal, running `c3code` as an agent's own shell
 * tool would, with C3Code's hooks installed in its settings so its turns end.
 */
import { execFileSync, spawnSync } from "node:child_process"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Plan, Team } from "@c3code/contracts"
import { applyInstall, installChanges } from "../src/infra/hooks/install.ts"
import { COMMAND_SCRIPT } from "../src/infra/calls/script.ts"
import { CLAUDE_HOOKS, CLAUDE_TERMINAL } from "../src/runtime/providers/claude.ts"
import { CODEX_TERMINAL } from "../src/runtime/providers/codex.ts"
import { plan, World } from "./harness.ts"
import { untilTeam } from "./m6World.ts"
import { stopWorldPtyd } from "./terminalWorld.ts"

vi.setConfig({ testTimeout: 120_000 })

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

const makeRepo = () => {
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

const task = {
  taskId: "api",
  goal: "goal of api",
  scope: ["src/api"],
  doneWhen: "api works",
  provider: "claude" as const,
}

interface Ran {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

const setup = async (
  options: { readonly repo?: string; readonly reviewer?: Plan["reviewer"]; readonly wait?: number } = {},
) => {
  const w = new World({ plan: plan([task], options.reviewer ?? null), lifetimeMs: 120_000 })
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
type T = Awaited<ReturnType<typeof setup>>

const working = async (t: T) => {
  await t.w.begin()
  await t.w.untilTeam("the worker to run", (team) => team.agents["w-api"]?.process === "running")
  await t.w.until("the program to start", () => t.cli().some((e) => e.event === "start"))
}
const worker = (team: Team) => team.agents["w-api"]!
const toLead = (team: Team, kind: string) => team.messages.filter((m) => m.to === "lead" && m.kind === kind)

describe("O5: a worker in a terminal works with the c3code command", () => {
  it("does its task through plan, work, merge, review and save", async () => {
    const repo = makeRepo()
    const t = await setup({ repo, reviewer: "sim-a" })
    await working(t)
    const team = await t.w.team()
    const { env, argv } = t.start()
    // Its folder, and the command first on its PATH, by name.
    expect(env.C3CODE_CALLS).toBe(join(t.w.dataDir, "calls", worker(team).launchId!))
    expect((env.PATH as string).split(":")[0]).toBe(join(t.w.dataDir, "bin"))
    // Its first turn explains the command.
    expect(argv.at(-1)).toContain('c3code submit "<summary>"')
    expect(argv.at(-1)).toContain("c3code check")

    const guide = await t.run("c3code guide")
    expect(guide.status).toBe(0)
    expect(guide.stdout).toContain('c3code ask "<question>"')
    const check = await t.run("c3code check")
    expect(check).toMatchObject({ status: 0, stderr: "" })
    expect(check.stdout).toContain("Your task (api): goal of api")
    expect(check.stdout).toContain("Result: not submitted yet.")

    expect((await t.run("mkdir -p src/api && printf 'by the worker\\n' > src/api/a.txt")).status).toBe(0)
    const submitted = await t.run(`c3code submit "Wrote src/api/a.txt; checked it with cat."`)
    expect(submitted).toMatchObject({ status: 0, stdout: "Your result was submitted. End your turn now.\n" })
    await t.hook("Stop")

    const done = await t.w.untilTeam("the result", (x) => x.results.api !== undefined)
    expect(done.results.api).toBe("Wrote src/api/a.txt; checked it with cat.")
    expect(toLead(done, "result").map((m) => m.body)).toEqual([
      { taskId: "api", summary: "Wrote src/api/a.txt; checked it with cat." },
    ])
    // A terminal's changes were not approved by C3Code, so the user confirms them before merging.
    const record = await untilTeam(t.w, "the record", (x) => x.git?.tasks.api?.record ?? null)
    if ((record.unapproved?.files.length ?? 0) > 0) {
      expect((await t.w.user({ _tag: "ConfirmUnapproved", taskId: "api" })).status).toBe(200)
    }
    const reviewed = await untilTeam(t.w, "the review", (x) => (x.git?.review?.status === "current" ? x : null))
    expect(reviewed.review?.verdict).toBeDefined()
    const saved = await t.w.user({ _tag: "SaveResult", branch: "o5/result", newFiles: reviewed.git!.merge.newFiles })
    expect(saved.status).toBe(200)
    await untilTeam(t.w, "the saved branch", (x) => x.git?.save?.status === "saved")
    expect(execFileSync("git", ["show", "o5/result:src/api/a.txt"], { cwd: repo }).toString()).toBe("by the worker\n")
    // No reminder: it submitted before it ended its turn.
    expect(reviewed.messages.some((m) => m.kind === "reminder" || m.kind === "no-result")).toBe(false)
  })

  it("asks the lead, and the same rules as the MCP tools hold", async () => {
    const t = await setup()
    await working(t)
    const asked = await t.run(`c3code ask "Which file holds the routes?"`)
    expect(asked.status).toBe(0)
    expect(asked.stdout).toMatch(/^Your question \(\S+\) was sent to the lead\. End your turn now/)
    const team = await t.w.untilTeam("the question", (x) => x.questions.length === 1)
    expect(team.questions[0]).toMatchObject({ agentId: "w-api", text: "Which file holds the routes?" })
    expect(toLead(team, "question")).toHaveLength(1)
    // While it waits for the answer it cannot submit, as with the MCP tool.
    const early = await t.run(`c3code submit "done"`)
    expect(early.status).toBe(1)
    expect(early.stdout).toBe("C3Code refused this: your question has not been answered.\n")
    // Ending the launch deletes its folder.
    const calls = t.start().env.C3CODE_CALLS as string
    expect((await t.w.user({ _tag: "StopAgent", agentId: "w-api" })).status).toBe(200)
    await t.w.untilTeam("the worker to stop", (x) => worker(x).process === "stopped")
    await t.w.until("the folder to go", () => !existsSync(calls))
  })

  it("takes long text from standard input, and refuses what no rule allows", async () => {
    const t = await setup()
    await working(t)
    // Text a shell would misread stays as it was.
    const text = `line one\n"quoted" 'single' $HOME \`cmd\`; \\ end`
    expect((await t.run("c3code submit -", text)).status).toBe(0)
    expect((await t.w.untilTeam("the result", (x) => x.results.api !== undefined)).results.api).toBe(text)
    // The same text again is the same request; another is refused.
    expect((await t.run("c3code submit -", text)).status).toBe(0)
    const other = await t.run(`c3code submit "something else"`)
    expect(other).toMatchObject({ status: 1, stdout: "C3Code refused this: this task already has a result.\n" })
    // Wrong use is caught before anything is sent.
    expect((await t.run("c3code submit")).status).toBe(2)
    expect((await t.run(`c3code submit ""`)).status).toBe(2)
    expect((await t.run("c3code review issues x")).status).toBe(2)
    expect((await t.run("c3code check extra")).status).toBe(2)
    // Too long for a message.
    const long = await t.run("c3code ask -", "x".repeat(4001))
    expect(long).toMatchObject({ status: 1, stdout: "C3Code refused this: the text must be 1 to 4000 characters.\n" })
    // Its credential is never put in a message.
    const leak = await t.run(`c3code ask "my key is $(cat "$C3CODE_CALLS/token")"`)
    expect(leak).toMatchObject({
      status: 1,
      stdout: "C3Code refused this: a message must not contain your credential.\n",
    })
    expect((await t.w.team()).questions).toHaveLength(0)
    // Every request was answered and taken away.
    const calls = t.start().env.C3CODE_CALLS as string
    expect(readdirSync(join(calls, "requests"))).toEqual([])
    expect(readdirSync(join(calls, "responses"))).toEqual([])
  })

  it("only its own launch's credential, in its own folder, is taken", async () => {
    const t = await setup()
    await working(t)
    const calls = t.start().env.C3CODE_CALLS as string
    const put = (id: string, token: string) => {
      const dir = join(calls, "requests", id)
      mkdirSync(dir)
      writeFileSync(join(dir, "token"), token)
      writeFileSync(join(dir, "op"), "submit")
      writeFileSync(join(dir, "text"), "not mine")
    }
    put("1-1-0", "not-a-credential")
    // A real credential, but not this folder's launch: the user's own.
    put("1-1-1", t.w.userToken)
    for (const id of ["1-1-0", "1-1-1"]) {
      await t.w.until(`the answer to ${id}`, () => existsSync(join(calls, "responses", id)))
      expect(readFileSync(join(calls, "responses", id), "utf8")).toBe(
        "refused\nC3Code refused this: this launch is not running, so its requests are not taken.\n",
      )
    }
    expect((await t.w.team()).results).toEqual({})
    // Outside a C3Code terminal the command does nothing.
    const outside = spawnSync("/bin/sh", ["-c", COMMAND_SCRIPT, "c3code", "check"], {
      env: { PATH: "/usr/bin:/bin" },
      encoding: "utf8",
    })
    expect(outside.status).toBe(3)
  })

  it("a request made while no server runs waits for the next one", async () => {
    const t = await setup({ wait: 1 })
    await working(t)
    const calls = t.start().env.C3CODE_CALLS as string
    await t.w.killServer()
    const late = await t.run(`c3code ask "Is anyone there?"`)
    expect(late.status).toBe(4)
    expect(late.stderr).toContain("Your request is kept")
    expect(readdirSync(join(calls, "requests"))).toHaveLength(1)
    await t.w.start(t.server)
    await t.w.until("the kept request to be answered", () => readdirSync(join(calls, "requests")).length === 0)
    expect(readdirSync(join(calls, "responses"))).toHaveLength(1)
  })
})

describe("O5: a worker that ends its turn without a result", () => {
  it("is reminded once; the next time the lead and the user are told, and nothing more is sent", async () => {
    const t = await setup()
    await working(t)
    await t.hook("Stop")
    const reminded = await t.w.untilTeam("the reminder to be typed", (x) =>
      x.messages.some((m) => m.to === "w-api" && m.kind === "reminder" && m.delivery === "sending"),
    )
    expect(toLead(reminded, "no-result")).toHaveLength(0)
    await t.w.until("the reminder to be typed", () => t.input().includes("c3code submit"))
    // The fake CLI submits what was typed when Enter comes; then it stops again without a result.
    await t.w.untilTeam("the reminder turn", (x) => worker(x).turn?.phase === "active")
    await t.hook("Stop")
    const told = await t.w.untilTeam("the lead to be told", (x) => toLead(x, "no-result").length === 1)
    expect(toLead(told, "no-result")[0]!.body).toMatchObject({ agentId: "w-api", taskId: "api" })
    expect(told.messages.filter((m) => m.kind === "reminder")).toHaveLength(1)
    // Between turns it cannot act, as with the MCP tools.
    const between = await t.run(`c3code submit "done after all"`)
    expect(between.stdout).toBe("C3Code refused this: C3Code has not started a turn for this agent.\n")
    // The user's own message starts another turn; ending it again sends nothing more.
    expect((await t.w.user({ _tag: "SendToAgent", agentId: "w-api", text: "Please finish." })).status).toBe(200)
    await t.w.untilTeam("the user's turn", (x) => worker(x).turn?.phase === "active")
    await t.hook("Stop")
    await t.w.untilTeam("the turn to end", (x) => worker(x).turn === null)
    await new Promise((done) => setTimeout(done, 500))
    const after = await t.w.team()
    expect(after.messages.filter((m) => m.kind === "reminder" || m.kind === "no-result")).toHaveLength(2)
    // In a turn, submitting is still possible.
    expect((await t.w.user({ _tag: "SendToAgent", agentId: "w-api", text: "Submit now." })).status).toBe(200)
    await t.w.untilTeam("the next turn", (x) => worker(x).turn?.phase === "active")
    const late = await t.run(`c3code submit "done after all"`)
    expect(late.stdout).toBe("Your result was submitted. End your turn now.\n")
  })

  it("a turn that ends with a question waiting is not reminded", async () => {
    const t = await setup()
    await working(t)
    expect((await t.run(`c3code ask "Which file?"`)).status).toBe(0)
    await t.hook("Stop")
    await t.w.untilTeam("the turn to end", (x) => worker(x).turn === null)
    await new Promise((done) => setTimeout(done, 500))
    expect((await t.w.team()).messages.some((m) => m.kind === "reminder")).toBe(false)
  })
})

describe("O5: what each CLI is told in its asking mode", () => {
  const calls = "/tmp/c3code-calls-example"
  it("Claude allows only the c3code command without asking; Codex may write only its launch's folder more", () => {
    const claude = CLAUDE_TERMINAL.args({ access: "ask", cwd: "/w", calls, text: "task" })
    expect(claude).toEqual([
      "--permission-mode",
      "manual",
      "--allowedTools",
      "Bash(c3code)",
      "Bash(c3code *)",
      "--",
      "task",
    ])
    const codex = CODEX_TERMINAL.args({ access: "ask", cwd: "/w", calls, text: "task" })
    expect(codex.slice(-4)).toEqual(["--add-dir", calls, "--", "task"])
    // Full access changes nothing for them: it asks nothing anyway.
    expect(CLAUDE_TERMINAL.args({ access: "full", cwd: "/w", calls, text: "task" })).not.toContain("--allowedTools")
    expect(CODEX_TERMINAL.args({ access: "full", cwd: "/w", calls, text: "task" })).not.toContain("--add-dir")
  })
})
