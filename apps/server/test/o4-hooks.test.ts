/**
 * O4: the whole way of a hook call. A real server, a real ptyd, and the fake CLI running the
 * hooks found in its own settings file, put there by C3Code's installer: the hook script, the
 * server's /hook route, the team rules, and C3Code's typing into the terminal.
 */
import { spawnSync } from "node:child_process"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Team } from "@c3code/contracts"
import { StatusScanner } from "../src/app/programStatus.ts"
import { applyInstall, installChanges } from "../src/infra/hooks/install.ts"
import { HOOK_SCRIPT, hookCommand } from "../src/infra/hooks/script.ts"
import { CLAUDE_HOOKS } from "../src/runtime/providers/claude.ts"
import { CODEX_HOOKS } from "../src/runtime/providers/codex.ts"
import { elsewhere } from "../src/runtime/terminal/hooks.ts"
import { plan, World } from "./harness.ts"
import { rpcClient } from "./rpcClient.ts"
import { stopWorldPtyd } from "./terminalWorld.ts"

vi.setConfig({ testTimeout: 60_000 })

const FAKE = join(import.meta.dirname, "fixtures", "fake-terminal-cli.mjs")
const worlds: Array<World> = []
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await stopWorldPtyd(w)
    await w.cleanup()
  }
})

type Cli = "claude" | "codex"
/** Words a hook call carries that C3Code must not keep. */
const SECRET = "only-in-the-hook-call-73"

const worker = (team: Team) => team.agents["w-api"]!

const setup = async (
  provider: Cli,
  options: {
    readonly install?: boolean
    readonly access?: "ask"
    /** Hook calls the program makes before its own first ones. */
    readonly before?: ReadonlyArray<Readonly<Record<string, unknown>>>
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
  }
  const server = {
    extraProviders: { claude: fake, codex: fake },
    terminal: { workers: { claude: fake, codex: fake }, access: options.access },
    providerEnv: { claude: fakeEnv, codex: fakeEnv },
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
  let calls = 0
  /** Makes the program call its hook, and waits until it has. */
  const call = async (fields: Readonly<Record<string, unknown>>) => {
    appendFileSync(control, `${JSON.stringify(fields)}\n`)
    const line = calls++
    await w.until(`call ${line}`, () => cli().some((e) => e.event === "control" && e.line === line))
  }
  const hook = (hook_event_name: string, fields: Readonly<Record<string, unknown>> = {}) =>
    call({ hook_event_name, ...fields })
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
  return { w, server, cli, call, hook, input, type, say, worker, submit }
}
type T = Awaited<ReturnType<typeof setup>>

const activity = (t: T, state: string) =>
  t.w.untilTeam(`the worker to be ${state}`, (team) => t.worker(team)?.activity?.state === state)
const pauseFor = (ms: number) => new Promise((done) => setTimeout(done, ms))
/** Long enough for a message that may be typed to be typed. */
const typedByNow = () => pauseFor(700)
const delivery = (team: Team, text: string) =>
  team.messages.find((m) => m.to === "w-api" && JSON.stringify(m.body).includes(text))?.delivery

describe.each(["claude", "codex"] as const)("O4: %s's hooks", (provider) => {
  it("end its turn, and a message then typed is delivered when the program takes it", async () => {
    const t = await setup(provider)
    await t.w.begin()
    const working = await activity(t, "working")
    expect(t.worker(working)).toMatchObject({
      hooks: "installed",
      activity: { source: "hook" },
      turn: { phase: "active" },
    })
    await t.say("second message")
    await typedByNow()
    expect(t.input()).toBe("")

    await t.hook("Stop", { last_assistant_message: SECRET })
    const team = await t.w.untilTeam("the second turn", (x) => delivery(x, "second message") === "delivered")
    // O5-2: one line points to it; the text is read with c3code check.
    expect(t.input()).toContain("You have 1 new message from C3Code (user). Run c3code check")
    expect(t.input()).not.toContain("second message")
    expect(t.worker(team)).toMatchObject({ activity: { state: "working" }, turn: { phase: "active" }, draft: false })
    await t.submit()
    await t.hook("Stop")
    await t.w.untilTeam("the second turn to end", (x) => t.worker(x).turn === null)
    // Nobody pressed an Enter the program did not need.
    if (provider === "codex") await pauseFor(1500)
    expect(t.input().match(/\r$/g)).toHaveLength(1)
    expect(t.input().endsWith("\x1b[201~\r")).toBe(true)

    // The hook printed nothing and succeeded each time; the program cannot have been told anything.
    const calls = t.cli().filter((e) => e.event === "hook")
    expect(calls.length).toBeGreaterThanOrEqual(5)
    expect(calls.filter((c) => c.status !== 0 || c.stdout !== "" || c.stderr !== "")).toEqual([])
  })

  it("an interrupted turn waits for the user", async () => {
    const t = await setup(provider)
    await t.w.begin()
    await activity(t, "working")
    await t.hook("Interrupt", { source: "user", reason: "stop" })
    const team = await t.w.untilTeam("the turn to end", (x) => t.worker(x).turn === null)
    expect(t.worker(team)).toMatchObject({ paused: "interrupted", activity: { state: "idle" } })
    await t.say("after the interruption")
    await typedByNow()
    expect(t.input()).toBe("")
    // The user goes on with it in the terminal, so C3Code may too.
    await t.type("go on\r")
    expect(t.worker(await activity(t, "working")).paused).toBe(null)
    await t.hook("Stop")
    await t.w.untilTeam("the message", (x) => delivery(x, "after the interruption") === "delivered")
  })

  it("an agent it runs itself cannot end its turn", async () => {
    const t = await setup(provider)
    await t.w.begin()
    await activity(t, "working")
    await t.hook("SessionStart", { session_id: "nested", source: "startup" })
    await t.hook("UserPromptSubmit", { session_id: "nested" })
    await t.hook("Stop", { session_id: "nested" })
    await t.hook("SessionEnd", { session_id: "nested", reason: "other" })
    expect(t.worker(await t.w.team())).toMatchObject({ turn: { phase: "active" }, activity: { state: "working" } })
  })
})

describe("O4: Codex's own background agent", () => {
  // Real run 2 (codex-cli 0.174.0): Codex started its memory agent in the same process, in
  // ~/.codex/memories, and its hooks reported before the agent's own session did.
  const memories = join(tmpdir(), "c3code-test-not-the-worktree", "memories")
  const other = (hook_event_name: string, fields: Readonly<Record<string, unknown>> = {}) => ({
    hook_event_name,
    session_id: "memory-agent",
    cwd: memories,
    ...fields,
  })

  it("works in another folder, so its calls do not take the launch, even when they come first", async () => {
    const t = await setup("codex", {
      before: [other("SessionStart", { source: "startup" }), other("UserPromptSubmit", { turn_id: "memory-turn" })],
    })
    await t.w.begin()
    const working = await activity(t, "working")
    expect(t.worker(working).activity).toMatchObject({ session: "session-1", source: "hook" })
    await t.say("second message")
    // Its end is not the end of this agent's turn.
    await t.call(other("Stop", { turn_id: "memory-turn" }))
    await typedByNow()
    expect(t.input()).toBe("")
    expect(t.worker(await t.w.team())).toMatchObject({ turn: { phase: "active" }, activity: { state: "working" } })

    await t.hook("Stop")
    await t.w.untilTeam("the second message", (x) => delivery(x, "second message") === "delivered")
    // O5-2: one line points to it; the text is read with c3code check.
    expect(t.input()).toContain("You have 1 new message from C3Code (user). Run c3code check")
    expect(t.input()).not.toContain("second message")
  })
})

describe("O4: which folder a call comes from", () => {
  it("counts calls from the launch's folder, a folder below it, the same folder by a link, or none", () => {
    const real = realpathSync(mkdtempSync(join(tmpdir(), "c3code-folder-")))
    mkdirSync(join(real, "notes"))
    const launch = { folder: real }
    expect(elsewhere({ cwd: real }, launch)).toBe(false)
    expect(elsewhere({ cwd: join(real, "notes") }, launch)).toBe(false)
    expect(elsewhere({}, launch)).toBe(false)
    expect(elsewhere({ cwd: 3 }, launch)).toBe(false)
    // macOS: the temporary folder is /var/..., which is a link to /private/var/...
    if (real.startsWith("/private/")) expect(elsewhere({ cwd: real.slice("/private".length) }, launch)).toBe(false)
    expect(elsewhere({ cwd: `${real}-other` }, launch)).toBe(true)
    expect(elsewhere({ cwd: join(tmpdir(), "c3code-test-not-the-worktree", "memories") }, launch)).toBe(true)
  })
})

describe("O4: what must be solved before C3Code types by itself", () => {
  it("nothing is typed while a permission question is open, whoever answers it", async () => {
    const t = await setup("claude", { access: "ask" })
    await t.w.begin()
    await activity(t, "working")
    await t.say("wait for the answer")
    await t.hook("PermissionRequest", { tool_name: "Bash", tool_input: { command: SECRET } })
    const open = await activity(t, "waiting")
    expect(t.worker(open).activity).toMatchObject({ waitingFor: "permission", tool: "Bash" })
    await typedByNow()
    expect(t.input()).toBe("")
    // The user answers in the terminal. That key is an answer, not text left in the box.
    await t.type("1")
    await t.hook("PostToolUse", { tool_name: "Bash", tool_response: { stdout: SECRET } })
    expect(t.worker(await activity(t, "working")).draft).toBe(false)
    await t.hook("Stop")
    await t.w.untilTeam("the message", (x) => delivery(x, "wait for the answer") === "delivered")
    // What the calls carried besides the change of state was kept nowhere.
    for (const file of readdirSync(t.w.dataDir, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue
      const path = join(file.parentPath, file.name)
      expect(readFileSync(path, "latin1").includes(SECRET), path).toBe(false)
    }
  })

  it("nothing is typed while the input box holds the user's text; submitting it lets the next go", async () => {
    const t = await setup("claude")
    await t.w.begin()
    await activity(t, "working")
    // Focus reports and Esc are no text; a letter is, also while it works.
    await t.type("\x1b[I")
    await t.type("\x1b")
    expect(t.worker(await t.w.team()).draft).toBe(false)
    await t.type("my own ")
    expect(t.worker(await t.w.team()).draft).toBe(true)
    await t.say("from C3Code")
    await t.hook("Stop")
    await activity(t, "idle")
    await typedByNow()
    expect(t.input()).not.toContain("from C3Code")
    await t.type("text\r")
    const own = await activity(t, "working")
    expect(t.worker(own)).toMatchObject({ draft: false, turn: null })
    await t.hook("Stop")
    await t.w.untilTeam("the message", (x) => delivery(x, "from C3Code") === "delivered")
    expect(t.input()).toContain("my own text\r")
  })

  it("the user can say the box is empty", async () => {
    const t = await setup("claude")
    await t.w.begin()
    await activity(t, "working")
    await t.submit()
    await t.hook("Stop")
    await activity(t, "idle")
    await t.type("x")
    await t.say("held back")
    await typedByNow()
    expect(t.input()).toBe("x")
    const { launchId } = t.worker(await t.w.team())
    expect((await t.w.user({ _tag: "MarkIdle", agentId: "w-api", launchId: launchId! })).status).toBe(200)
    await t.w.untilTeam("the message", (x) => delivery(x, "held back") === "delivered")
  })
})

describe("O4: the hook's files", () => {
  it("a turn that ends while no server runs is known to the next one", async () => {
    const t = await setup("claude")
    await t.w.begin()
    const { launchId } = t.worker(await activity(t, "working"))
    const hooks = join(t.w.dataDir, "hooks")
    const config = join(hooks, `${launchId}.curl`)
    expect(statSync(hooks).mode & 0o777).toBe(0o700)
    expect(statSync(config).mode & 0o777).toBe(0o600)
    const first = readFileSync(config, "utf8")
    // The program is told where the file is, and gets no token itself.
    const start = t.cli().find((e) => e.event === "start")!
    expect(start.env.C3_HOOK_CONFIG).toBe(config)

    await t.w.killServer()
    await t.hook("Stop")
    expect(readdirSync(join(hooks, `${launchId}.spool`))).toHaveLength(1)
    await t.w.start(t.server)
    const team = await t.w.untilTeam("the turn to end", (x) => t.worker(x)?.turn === null)
    expect(t.worker(team)).toMatchObject({ process: "running", activity: { state: "idle" } })
    expect(readdirSync(join(hooks, `${launchId}.spool`))).toEqual([])
    // A new token, which the running program's hooks use from now on.
    expect(readFileSync(config, "utf8")).not.toBe(first)
    await t.hook("UserPromptSubmit", { prompt_id: "later" })
    await activity(t, "working")
    // When the program ends, nothing is left.
    await t.type("EXIT")
    await t.w.untilTeam("the worker to end", (x) => t.worker(x).process !== "running")
    await t.w.until("the files to go", () => readdirSync(hooks).length === 0)
  })

  it("the hook token opens no other route, and no other credential opens the hook", async () => {
    const t = await setup("claude")
    await t.w.begin()
    const { launchId } = t.worker(await activity(t, "working"))
    const config = readFileSync(join(t.w.dataDir, "hooks", `${launchId}.curl`), "utf8")
    const token = /Bearer (\S+)"/.exec(config)![1]!
    const post = async (path: string, credential: string, headers: Record<string, string> = {}) =>
      (
        await fetch(t.w.url(path), {
          method: "POST",
          headers: { authorization: `Bearer ${credential}`, "content-type": "application/json", ...headers },
          body: "{}",
        })
      ).status
    const call = { "x-c3code-provider": "claude", "x-c3code-hook-id": "1-1" }
    expect(await post("/hook", token, call)).toBe(204)
    expect(await post("/hook", token)).toBe(400)
    expect(await post("/hook", t.w.userToken, call)).toBe(401)
    expect(await post("/mcp", token)).toBe(401)
    expect(await post("/user/command", token)).toBe(401)
    expect(await post("/auth/session", token)).toBe(401)
    // A call that says it is another kind of agent changes nothing.
    const stop = JSON.stringify({ hook_event_name: "Stop", session_id: "session-1" })
    const sent = await fetch(t.w.url("/hook"), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-c3code-provider": "codex", "x-c3code-hook-id": "2-2" },
      body: stop,
    })
    expect(sent.status).toBe(204)
    expect(t.worker(await t.w.team()).turn?.phase).toBe("active")
  })

  it("outside a C3Code terminal the hook reads its input and does nothing", () => {
    const w = new World({ plan: plan([]), lifetimeMs: 1 })
    worlds.push(w)
    const script = join(w.dir, "agent-hooks", "hook.sh")
    mkdirSync(join(w.dir, "agent-hooks"))
    const run = (env: Record<string, string>, command = hookCommand(script, "claude")) => {
      // More than a pipe holds: a hook that did not read it would break the program's write, and
      // pipefail reports that. The system writes it, not spawnSync's `input`: Node 24.22.3 once
      // stopped in the middle of that and waited for ever, with the hook waiting for the rest.
      const feed = 'set -o pipefail; head -c 300000 /dev/zero | /bin/sh -c "$1"'
      const ran = spawnSync("/bin/bash", ["-c", feed, "feed", command], {
        env: { PATH: "/usr/bin:/bin", ...env },
        encoding: "utf8",
        timeout: 20_000,
      })
      return [ran.status, ran.stdout, ran.stderr, ran.error]
    }
    const nothing = [0, "", "", undefined]
    // This test does notice a hook that leaves its input unread.
    expect(run({}, "exit 0")).not.toEqual(nothing)
    // The script is gone: for example C3Code's folder was deleted.
    expect(run({})).toEqual(nothing)
    expect(run({ C3_HOOK_CONFIG: join(w.dir, "x.curl") })).toEqual(nothing)
    writeFileSync(script, HOOK_SCRIPT)
    const before = readdirSync(w.dir, { recursive: true })
    expect(run({})).toEqual(nothing)
    expect(run({ C3_HOOK_CONFIG: join(w.dir, "gone.curl") })).toEqual(nothing)
    expect(readdirSync(w.dir, { recursive: true })).toEqual(before)
  })
})

describe("O4: without hooks", () => {
  it("says they are not installed, shows the terminal's own report, and types nothing by itself", async () => {
    const t = await setup("claude", { install: false })
    await t.w.begin()
    const team = await t.w.untilTeam(
      "the turn and the program's report",
      (x) => t.worker(x)?.programStatus != null && t.worker(x).turn?.phase === "active",
    )
    expect(t.worker(team)).toMatchObject({
      hooks: "not-installed",
      activity: null,
      programStatus: { state: "working", kind: null },
      turn: { phase: "active" },
    })
    await t.call({ write: "\x1b]7501;state=blocked:kind=permission:msg=c2VjcmV0\x1b\\" })
    await t.w.untilTeam("the next report", (x) => t.worker(x).programStatus?.kind === "permission")
    await t.call({ write: "\x1b]7501;state=idle\x07" })
    await t.w.untilTeam("the last report", (x) => t.worker(x).programStatus?.state === "idle")
    await t.say("not by itself")
    await typedByNow()
    const open = t.worker(await t.w.team())
    expect(open.turn?.phase).toBe("active")
    expect(t.input()).toBe("")
    // The user's word is enough for one message, and only one.
    const markIdle = { _tag: "MarkIdle", agentId: "w-api", launchId: open.launchId! } as const
    expect((await t.w.user(markIdle)).status).toBe(200)
    await t.w.untilTeam("the message", (x) => delivery(x, "not by itself") === "delivered")
    // O5-2: one line points to it; the text is read with c3code check.
    expect(t.input()).toContain("You have 1 new message from C3Code (user). Run c3code check")
    expect(t.input()).not.toContain("not by itself")
    await t.say("another one")
    await typedByNow()
    expect(delivery(await t.w.team(), "another one")).toBe("queued")
  })
})

const none = (text: string) => expect(new StatusScanner().read(text), JSON.stringify(text)).toBeNull()

describe("O4: reading status reports", () => {
  it("reads whole and split reports, and leaves out everything else", () => {
    const report = "\x1b]7501;state=blocked:kind=question:title=eA==\x1b\\"
    expect(new StatusScanner().read(`text${report}more`)).toEqual({ state: "blocked", kind: "question" })
    for (let cut = 1; cut < report.length; cut++) {
      const scanner = new StatusScanner()
      const read = [scanner.read(report.slice(0, cut)), scanner.read(`${report.slice(cut)}x`)]
      expect(
        read.filter((r) => r !== null),
        `cut at ${cut}`,
      ).toEqual([{ state: "blocked", kind: "question" }])
    }
    none("\x1b]7501;?\x07")
    none("\x1b]7501;state=busy\x07")
    // About a part of the program, such as a subagent.
    none("\x1b]7501;state=done:id=sub-1\x07")
    none(`\x1b]7501;state=idle:msg=${"a".repeat(5000)}\x07`)
    none("\x1b]7501;state=idle\x1b[0m")
    // The last one counts, and one that never ends does not hold back the next.
    expect(new StatusScanner().read("\x1b]7501;state=working\x07\x1b]7501;state=idle\x07")?.state).toBe("idle")
    const scanner = new StatusScanner()
    scanner.read(`\x1b]7501;${"a".repeat(5000)}`)
    expect(scanner.read("\x1b]7501;state=idle\x07")?.state).toBe("idle")
  })
})
