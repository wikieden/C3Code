/**
 * One short real start of a worker's own CLI in a terminal (O3), to learn what fake CLIs
 * cannot show. Run it in your own terminal, from the project:
 *
 *   node apps/server/real/o3-start.ts --program claude|codex --access ask|full [--minutes 5]
 *     [--hooks] [--check-only] [--stand-in]
 *
 * A real C3Code server with the simulated lead (no model runs for it) and one worker whose
 * provider runs in a terminal, with exactly O3's start arguments, in a worktree of a made-up
 * repository. The worker's task: create notes/hello.txt with one line. Once that line is there,
 * the runner types a second message into the program the way O3 does (lead line, bracketed
 * paste, Enter; a second Enter for Codex) and waits for a second line. Without hooks C3Code
 * keeps that message queued; the runner sends it directly to see what the real program does.
 *
 * The page opens in your browser. Answer the program's questions yourself, in the worker's
 * Terminal tab. The program uses your own login; no API key is passed. Ctrl+C here ends the
 * run early. It ends by itself after --minutes (at most 30).
 *
 *   --hooks       the O4 check: C3Code's hooks are installed in your own Claude and Codex settings,
 *                 and C3Code itself sends the second message, queued while the program works or
 *                 asks, once the hook says the first turn is done. The runner types nothing. The
 *                 record then also says what the hooks reported, in order, and what was checked
 *   --check-only  checks everything that needs no program run, and starts nothing
 *   --stand-in    runs the fake CLI (test/fixtures/fake-terminal-cli.mjs) instead of the real
 *                 one, to try the runner without a model
 *   --stand-in-replay <file>  the fake CLI prints that file (a real program's output, such as
 *                 a run's terminal.raw) and only records what it is sent
 *
 * The record goes to work/o3-real/runs/<time>/ (ignored by Git): record.json, record.md, the
 * terminal as text, and the worktree's notes/. The runner never reads your login files; it only
 * notes whether files in ~/.claude, ~/.codex and ~/.claude.json changed (names and times).
 */
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { findPtyd, type PtydClient } from "@c3code/ptyd/client"
import type { Event } from "@c3code/contracts"
import { hookSetup } from "../src/infra/hooks/install.ts"
import { turnText } from "../src/runtime/prompts.ts"
import { CLAUDE_HOOKS, CLAUDE_TERMINAL } from "../src/runtime/providers/claude.ts"
import { CODEX_HOOKS, CODEX_TERMINAL } from "../src/runtime/providers/codex.ts"
import { CLI_PLACES, DEV_NODE, MIN_NODE, TESTED_CLIS } from "../src/runtime/providers/tested.ts"
import { pasteReady, pasteSteps, typePaste } from "../src/runtime/terminal/paste.ts"
import { plan, World } from "../test/harness.ts"
import { ptydSocket, stopWorldPtyd } from "../test/terminalWorld.ts"

const ROOT = resolve(import.meta.dirname, "../../..")
const RUNS = join(ROOT, "work/o3-real/runs")
const DIST = join(ROOT, "apps/web/dist")
const FAKE = resolve(import.meta.dirname, "../test/fixtures/fake-terminal-cli.mjs")
const HOME = homedir()
const PROGRAMS = { claude: CLAUDE_TERMINAL, codex: CODEX_TERMINAL } as const
const HOOKS = { claude: CLAUDE_HOOKS, codex: CODEX_HOOKS } as const
/** Where `pnpm c3code hooks install` puts the script. */
const C3_HOME = join(HOME, ".c3code")

/** The part of @xterm/headless used here (a dependency of ptyd, not of the server). */
type HeadlessTerminal = new (options: {
  cols: number
  rows: number
  scrollback: number
  allowProposedApi: boolean
  logLevel: "off"
}) => {
  write(data: string, done: () => void): void
  dispose(): void
  readonly buffer: {
    readonly active: {
      readonly length: number
      getLine(i: number): { translateToString(trimRight: boolean): string } | undefined
    }
  }
}

const FIRST_LINE = "hello from the worker"
const SECOND_LINE = "the second message arrived"
const GOAL = `Create the file notes/hello.txt containing exactly one line: ${FIRST_LINE}. Do nothing else.`
const SECOND = `Append a second line to notes/hello.txt: ${SECOND_LINE}. Do nothing else.`

const argv = process.argv.slice(2)
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`)
  return at === -1 ? undefined : argv[at + 1]
}
const fail = (message: string): never => {
  process.stderr.write(`The O3 start did not run: ${message}\n`)
  process.exit(2)
}
const say = (line: string) => process.stdout.write(`${line}\n`)

const program = option("program")
if (program !== "claude" && program !== "codex") fail("use --program claude | codex")
const name = program as "claude" | "codex"
const accessOption = option("access")
if (accessOption !== "ask" && accessOption !== "full")
  fail("use --access ask | full (full skips the program's approvals)")
const access = accessOption as "ask" | "full"
const minutes = Number(option("minutes") ?? "5")
if (!Number.isFinite(minutes) || minutes < 1 || minutes > 30) fail("--minutes must be 1 to 30")
const checkOnly = argv.includes("--check-only")
const replay = option("stand-in-replay")
const hooked = argv.includes("--hooks")
const standIn = argv.includes("--stand-in") || replay !== undefined
if (replay !== undefined && !existsSync(replay)) fail(`${replay} not found`)

// Checks that need no program run.
if (process.platform !== "darwin") fail("C3Code checks processes on macOS only")
if (process.version !== DEV_NODE && process.version !== MIN_NODE) {
  fail(`run it with Node ${DEV_NODE} or ${MIN_NODE}, not ${process.version}`)
}
const cli = CLI_PLACES(HOME)[name]
let version = "(stand-in)"
if (!standIn) {
  if (!existsSync(cli)) fail(`${cli} not found`)
  try {
    version = execFileSync(realpathSync(cli), ["--version"], {
      encoding: "utf8",
      timeout: 20_000,
      env: { PATH: "/usr/bin:/bin" },
    }).trim()
  } catch {
    fail(`could not run ${cli} --version`)
  }
}
if (!existsSync(join(DIST, "index.html"))) fail("the interface is not built: run pnpm build first")
const ignored = spawnSync("git", ["check-ignore", "-q", "work/o3-real/runs/x"], { cwd: ROOT }).status === 0
if (!ignored) fail("work/o3-real/runs/ is not ignored by Git")

const hookPlan = HOOKS[name].plan(process.env)
if (hooked) {
  const setup = hookSetup(hookPlan, C3_HOME)
  if (setup !== "installed") fail(`the hooks are ${setup} in ${hookPlan.file}: run pnpm c3code hooks install`)
  if (replay !== undefined) fail("--hooks cannot be used with --stand-in-replay")
}

say(`Program:  ${standIn ? `stand-in for ${name} (${FAKE})` : `${cli}, ${version}`}`)
if (!standIn && version !== TESTED_CLIS[name]) say(`  note: O3 was built against ${TESTED_CLIS[name]}`)
say(`Access:   ${access}${access === "full" ? " (the program will not ask before writing or running commands)" : ""}`)
say(`Hooks:    ${hooked ? `installed in ${hookPlan.file}; C3Code sends the second message itself` : "not checked"}`)
say(`Time:     at most ${minutes} minute(s)`)
say(`Node:     ${process.version}`)
if (checkOnly) {
  say("Checks passed. Nothing was started (--check-only).")
  process.exit(0)
}

// What changed in the CLIs' own folders, by name and time only. Nothing is read.
const WATCHED = [join(HOME, ".claude"), join(HOME, ".codex")]
const WATCHED_FILES = [join(HOME, ".claude.json"), join(HOME, ".claude", "settings.json")]
const snapshot = () => {
  const times = new Map<string, number>()
  for (const dir of WATCHED) {
    for (const entry of existsSync(dir) ? readdirSync(dir) : []) {
      const at = statSync(join(dir, entry), { throwIfNoEntry: false })
      if (at !== undefined) times.set(join(dir, entry), at.mtimeMs)
    }
  }
  for (const file of WATCHED_FILES) {
    const at = statSync(file, { throwIfNoEntry: false })
    if (at !== undefined) times.set(file, at.mtimeMs)
  }
  return times
}
const before = snapshot()
/** The user's settings the hooks are in, by hash only. */
const settingsHash = () =>
  existsSync(hookPlan.file) ? createHash("sha256").update(readFileSync(hookPlan.file)).digest("hex") : null
const settingsBefore = settingsHash()

const runDir = join(
  RUNS,
  `${hooked ? "hooks-" : ""}${name}-${access}${standIn ? "-stand-in" : ""}-${new Date().toISOString().replace(/[:.]/g, "-")}`,
)
mkdirSync(runDir, { recursive: true, mode: 0o700 })
const repo = join(runDir, "repo")
mkdirSync(join(repo, "notes"), { recursive: true })
writeFileSync(join(repo, "README.md"), "A made-up repository for one O3 start.\n")
writeFileSync(join(repo, "notes", ".keep"), "")
const git = (...args: Array<string>) =>
  execFileSync("git", ["-c", "user.name=o3", "-c", "user.email=o3@example.invalid", ...args], { cwd: repo })
git("init", "-q", "-b", "main")
git("add", ".")
git("commit", "-q", "-m", "start")

const record: Record<string, unknown> = {
  program: name,
  version,
  standIn,
  access,
  hooks: hooked,
  node: process.version,
  startedAt: new Date().toISOString(),
}
const events: Array<{ readonly at: string; readonly what: string }> = []
const note = (what: string) => {
  events.push({ at: new Date().toISOString(), what })
  say(`  ${what}`)
}

const world = new World({
  plan: plan([
    { taskId: "hello", goal: GOAL, scope: ["notes"], doneWhen: `notes/hello.txt says: ${FIRST_LINE}`, provider: name },
  ]),
  lifetimeMs: (minutes + 2) * 60_000,
})
// The chat side of this provider must be configured for the plan to name it; it is never used.
// If it ever starts, it says so in the record.
const unused = join(runDir, "chat-was-started")
const chatStandIn = {
  command: process.execPath,
  args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(unused)}, "yes"); process.exit(1)`],
}
const worker = standIn ? { command: process.execPath, args: [FAKE] } : { command: cli, args: [] }
const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined))

/** What the stand-in is told to report. */
const control = join(runDir, "stand-in-control.jsonl")
const standInReports = (...calls: ReadonlyArray<Readonly<Record<string, unknown>>>) => {
  if (standIn) appendFileSync(control, calls.map((c) => `${JSON.stringify(c)}\n`).join(""))
}

let ptyd: PtydClient | null = null
let output = ""
let launchId: string | null = null
let finished = false

const worktreeFile = (path: string | undefined) =>
  path === undefined || !existsSync(join(path, "notes", "hello.txt"))
    ? ""
    : readFileSync(join(path, "notes", "hello.txt"), "utf8")

/** The terminal as text, drawn by the same terminal emulator ptyd uses. */
const screenText = () => {
  const require = createRequire(join(ROOT, "apps/ptyd/package.json"))
  const { Terminal } = require("@xterm/headless") as { Terminal: HeadlessTerminal }
  const terminal = new Terminal({ cols: 120, rows: 32, scrollback: 10_000, allowProposedApi: true, logLevel: "off" })
  return new Promise<string>((done) =>
    terminal.write(output, () => {
      const buffer = terminal.buffer.active
      const lines: Array<string> = []
      for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? "")
      terminal.dispose()
      done(lines.join("\n").replace(/\n+$/, "\n"))
    }),
  )
}

// O4: what the hooks reported and what C3Code did with it, from the saved team events.
let shown = 0
const describe = (event: Event): string | null => {
  switch (event._tag) {
    case "LaunchStarting":
      return event.agentId === "w-hello" ? `launch starting (hooks: ${event.hooks ?? "unknown"})` : null
    case "ActivityObserved": {
      const { state, waitingFor, tool, source } = event.activity
      return `${source}: ${state}${waitingFor === null ? "" : ` for a ${waitingFor}`}${tool === null ? "" : ` (${tool})`}`
    }
    case "ProgramStatusObserved":
      return `terminal's own report: ${event.status.state}${event.status.kind === null ? "" : ` (${event.status.kind})`}`
    case "DraftObserved":
      return event.draft ? "the user typed into the input box" : "the input box is empty again"
    case "TurnSending":
      return event.agentId === "w-hello" ? "C3Code hands over a turn" : null
    case "TurnStarted":
      return event.agentId === "w-hello" ? "the turn started" : null
    case "TurnEnded":
      return event.agentId === "w-hello" ? `the turn ended: ${event.outcome}` : null
    default:
      return null
  }
}
const shortWait = () => new Promise((done) => setTimeout(done, 300))
const noteEvents = async () => {
  const { team, events: all } = await world.read()
  for (const event of all.slice(shown)) {
    const what = describe(event)
    if (what !== null) note(what)
  }
  shown = all.length
  return { worker: team.agents["w-hello"], messages: team.messages, all }
}

/** Every file below a folder, as one text: to look for words that must not be kept. */
const filesText = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), "latin1"))
    .join("\n")

/** The O4 checks, after the worker has stopped. Each is a sentence and whether it held. */
const hookChecks = (all: ReadonlyArray<Event>): ReadonlyArray<readonly [string, boolean]> => {
  const own = all.filter((e) => "agentId" in e && e.agentId === "w-hello")
  const queued = all.find((e) => e._tag === "MessageQueued" && JSON.stringify(e).includes(SECOND_LINE))
  const id = queued?._tag === "MessageQueued" ? queued.messageId : null
  const at = own.findIndex((e) => e._tag === "TurnSending" && id !== null && e.messageIds.includes(id))
  const earlier = at === -1 ? [] : own.slice(0, at)
  const states = own.flatMap((e) => (e._tag === "ActivityObserved" ? [e.activity] : []))
  const stateBefore = earlier.flatMap((e) => (e._tag === "ActivityObserved" ? [e.activity] : [])).at(-1)
  const ended = own.filter((e) => e._tag === "TurnEnded")
  const queuedAt = all.indexOf(queued!)
  const firstEnd = all.findIndex((e) => e._tag === "TurnEnded" && e.agentId === "w-hello")
  const hooksDir = join(world.dataDir, "hooks")
  return [
    [
      "the hooks were installed when it started",
      own.some((e) => e._tag === "LaunchStarting" && e.hooks === "installed"),
    ],
    ["the hook reported that it works", states.some((s) => s.source === "hook" && s.state === "working")],
    ...(access === "ask"
      ? [["the hook reported a permission question", states.some((s) => s.waitingFor === "permission")] as const]
      : []),
    ["the second message was queued before the first turn ended", queued !== undefined && queuedAt < firstEnd],
    [
      "C3Code handed it over only after the hook said the first turn was done",
      earlier.some((e) => e._tag === "TurnEnded" && e.outcome === "completed") &&
        stateBefore?.source === "hook" &&
        stateBefore.state === "idle",
    ],
    ["it started a turn", at !== -1 && own.slice(at).some((e) => e._tag === "TurnStarted")],
    [
      "both turns ended as completed",
      ended.filter((e) => e._tag === "TurnEnded" && e.outcome === "completed").length >= 2,
    ],
    ["the user never had to say it was waiting", !states.some((s) => s.source === "user")],
    ["both lines are in notes/hello.txt", record.firstLine === true && record.secondLine === true],
    ["no hook file is left after the agent ended", !existsSync(hooksDir) || readdirSync(hooksDir).length === 0],
    [
      "what the hook was given is not in C3Code's data",
      !/tool_input|last_assistant_message|transcript_path/.test(filesText(world.dataDir)),
    ],
    [`your settings file ${hookPlan.file} is unchanged`, settingsHash() === settingsBefore],
  ]
}

const finish = async (why: string) => {
  if (finished) return
  finished = true
  note(`ending: ${why}`)
  const team = await world.team().catch(() => null)
  const path = team?.worktrees["w-hello"]?.path
  record.worktree = path ?? null
  record.helloTxt = worktreeFile(path)
  record.firstLine = (record.helloTxt as string).includes(FIRST_LINE)
  record.secondLine = (record.helloTxt as string).includes(SECOND_LINE)
  if (path !== undefined && existsSync(join(path, "notes")))
    cpSync(join(path, "notes"), join(runDir, "notes"), { recursive: true })
  await world.user({ _tag: "StopTeam" }).catch(() => null)
  await world.untilTeam("the team to stop", (t) => t.status === "stopped").catch(() => null)
  const after = await world.team().catch(() => null)
  if (hooked) {
    // The launch's hook files are deleted when its end is saved.
    await new Promise((done) => setTimeout(done, 1000))
    try {
      const { all } = await noteEvents()
      record.checks = Object.fromEntries(hookChecks(all))
    } catch (error) {
      record.checks = { [`the checks could run (${error instanceof Error ? error.message : String(error)})`]: false }
    }
  }
  record.workerEnd =
    after?.agents["w-hello"] === undefined
      ? null
      : {
          process: after.agents["w-hello"].process,
          detail: after.agents["w-hello"].detail,
        }
  const text = await screenText()
  writeFileSync(join(runDir, "terminal.txt"), text)
  writeFileSync(join(runDir, "terminal.raw"), output)
  record.trustQuestionSeen = /trust/i.test(text)
  record.bypassWarningSeen = /bypass/i.test(text)
  record.chatStandInStarted = existsSync(unused)
  const now = snapshot()
  record.changedInHome = [...now.keys()]
    .filter((key) => before.get(key) !== now.get(key))
    .map((key) => `${key}${before.has(key) ? " (changed)" : " (new)"}`)
  record.events = events
  record.endedAt = new Date().toISOString()
  writeFileSync(join(runDir, "record.json"), `${JSON.stringify(record, null, 2)}\n`)
  writeFileSync(
    join(runDir, "record.md"),
    [
      `# O3 start: ${name}, access ${access}${standIn ? " (stand-in)" : ""}`,
      "",
      `- Program: ${version}; Node ${process.version}`,
      `- First line written (first task survived the start): ${record.firstLine ? "yes" : "no"}`,
      `- Second line written (typed message worked): ${record.secondLine ? "yes" : "no"}`,
      `- "trust" on the screen: ${record.trustQuestionSeen ? "yes" : "no"}; "bypass" on the screen: ${record.bypassWarningSeen ? "yes" : "no"}`,
      `- Worker at the end: ${JSON.stringify(record.workerEnd)}`,
      `- Chat stand-in started (should be no): ${record.chatStandInStarted ? "YES" : "no"}`,
      `- Changed in your home folder: ${(record.changedInHome as Array<string>).join(", ") || "nothing"}`,
      "",
      ...(hooked
        ? [
            "## O4 checks",
            "",
            ...Object.entries(record.checks as Record<string, boolean>).map(
              ([what, ok]) => `- ${ok ? "yes" : "NO "} ${what}`,
            ),
            "",
          ]
        : []),
      "## Events",
      "",
      ...events.map((e) => `- ${e.at} ${e.what}`),
      "",
      "The screen as text is in terminal.txt.",
      "",
    ].join("\n"),
  )
  ptyd?.close()
  await stopWorldPtyd(world).catch(() => null)
  await world.cleanup().catch(() => null)
  say(`\nRecord: ${join(runDir, "record.md")}`)
  say(`First line: ${record.firstLine ? "yes" : "no"}; second line: ${record.secondLine ? "yes" : "no"}`)
  if (hooked) {
    const checks = Object.entries(record.checks as Record<string, boolean>)
    for (const [what, ok] of checks) say(`  ${ok ? "yes" : "NO "} ${what}`)
    const failed = checks.filter(([, ok]) => !ok).length
    say(failed === 0 ? `All ${checks.length} checks passed.` : `${failed} of ${checks.length} checks failed.`)
    process.exit(failed === 0 ? 0 : 1)
  }
  process.exit(0)
}
process.on("SIGINT", () => void finish("Ctrl+C"))

try {
  await world.start({
    // Ctrl+C here must not stop the server before the record is written.
    ownGroup: true,
    webDir: DIST,
    repo,
    env,
    extraProviders: { [name]: chatStandIn },
    terminal: { workers: { [name]: worker }, access },
    ...(hooked ? { home: C3_HOME } : {}),
    ...(standIn
      ? {
          providerEnv: {
            [name]: {
              FAKE_CLI_LOG: join(runDir, "stand-in.jsonl"),
              // It runs the hooks really installed on this Mac, as the real program would.
              ...(hooked
                ? {
                    FAKE_CLI_HOOKS: name,
                    FAKE_CLI_CONTROL: control,
                    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? join(HOME, ".claude"),
                    CODEX_HOME: process.env.CODEX_HOME ?? join(HOME, ".codex"),
                  }
                : {}),
              ...(replay === undefined ? { FAKE_CLI_HELLO: "1" } : { FAKE_CLI_REPLAY: resolve(replay) }),
            },
          },
        }
      : {}),
  })
  writeFileSync(join(runDir, "server.txt"), `config: ${join(world.dir, "config.json")}\n`)
  say(`\nC3Code: http://127.0.0.1:${world.port}/ (run folder ${runDir})`)
  spawnSync(process.execPath, [join(ROOT, "apps/server/src/cli.ts"), "open", join(world.dir, "config.json")], {
    stdio: "inherit",
  })
  say('In the page: open the worker "Create the file notes/hello.txt ...", then its Terminal tab.')
  say("Answer the program's questions there yourself. Ctrl+C here ends the run.\n")

  await world.begin()
  note("plan approved; the worker starts")
  const team = await world.untilTeam("the worker's launch", (t) => t.agents["w-hello"]?.launchId != null)
  launchId = team.agents["w-hello"]!.launchId!
  ptyd = await (async () => {
    for (let i = 0; i < 100; i++) {
      const found = await findPtyd(ptydSocket(world)).catch(() => null)
      if (found !== null && (await found.list()).some((t) => t.terminalId === launchId)) return found
      found?.close()
      await new Promise((done) => setTimeout(done, 200))
    }
    return null
  })()
  if (ptyd === null) {
    const now = await world.team()
    note(`no terminal opened; the worker is ${now.agents["w-hello"]?.process} (${now.agents["w-hello"]?.detail ?? ""})`)
    await finish("no terminal")
  }
  const client = ptyd!
  const id = launchId
  client.onOutput((terminalId, _offset, data) => {
    if (terminalId === id) output += data
  })
  client.onExit((terminalId, exitCode, signal) => {
    if (terminalId === id) {
      note(`the program exited (code ${exitCode}, signal ${signal})`)
      void finish("the program exited")
    }
  })
  output = (await client.attach(id, 0)).data
  note("terminal opened")

  const deadline = Date.now() + minutes * 60_000
  setTimeout(() => void finish(`${minutes} minute(s) passed`), minutes * 60_000).unref()
  const path = (await world.team()).worktrees["w-hello"]?.path
  let trustNoted = false
  if (hooked) {
    const over = () => finished || Date.now() > deadline
    let now = await noteEvents()
    if (access === "ask") {
      standInReports({ hook_event_name: "PermissionRequest", tool_name: "Write", tool_input: { content: "x" } })
      say("  When it asks to write the file, wait until the runner says the message was queued, then answer yes.")
    }
    // The moment a message must wait: a question is open (ask), or it works (full). If the first
    // turn is already done, the checks say that the message did not have to wait.
    const moment = () => {
      const state = now.worker?.activity?.state
      return state === "idle" || state === (access === "ask" ? "waiting" : "working")
    }
    while (!moment() && !over()) {
      if (!trustNoted && /trust/i.test(await screenText())) {
        trustNoted = true
        note("the screen mentions trust (the trust question?)")
      }
      await shortWait()
      now = await noteEvents()
    }
    if (over()) await new Promise(() => {})
    const sent = await world.user({ _tag: "SendToAgent", agentId: "w-hello", text: SECOND })
    note(`second message given to C3Code while the program is ${now.worker?.activity?.state} (${sent.status})`)
    await new Promise((done) => setTimeout(done, 5000))
    now = await noteEvents()
    const second = now.messages.find((m) => JSON.stringify(m.body).includes(SECOND_LINE))
    note(`5 seconds later: the program is ${now.worker?.activity?.state}, the message is ${second?.delivery}`)
    if (access === "ask") say("  Now answer the program's question with yes.")
    standInReports({ hook_event_name: "PostToolUse", tool_name: "Write" }, { hook_event_name: "Stop" })
    const done = () =>
      worktreeFile(path).includes(SECOND_LINE) && now.worker?.turn === null && now.worker.activity?.state === "idle"
    let standInEnded = false
    while (!done() && !over()) {
      await shortWait()
      now = await noteEvents()
      if (standIn && !standInEnded && worktreeFile(path).includes(SECOND_LINE)) {
        standInEnded = true
        standInReports({ hook_event_name: "Stop" })
      }
    }
    if (over()) await new Promise(() => {})
    await finish("done")
  }
  while (!worktreeFile(path).includes(FIRST_LINE)) {
    if (!trustNoted && /trust/i.test(await screenText())) {
      trustNoted = true
      note("the screen mentions trust (the trust question?)")
    }
    if (finished || Date.now() > deadline) break
    await new Promise((done) => setTimeout(done, 1000))
  }
  // Out of time (or ended by Ctrl+C): `finish` is already writing the record.
  if (finished || !worktreeFile(path).includes(FIRST_LINE)) await new Promise(() => {})
  note("notes/hello.txt has the first line")
  // Give the program time to finish its turn and show its input box again.
  await new Promise((done) => setTimeout(done, 15_000))
  if (!(await pasteReady(client, id, 30_000))) {
    note("the program never turned bracketed paste on; no second message typed")
    await finish("not ready for a paste")
  }
  const text = turnText([{ kind: "message", body: { from: "lead", text: SECOND } }])
  const { extraEnterMs } = PROGRAMS[name]
  const typed = await typePaste(client, id, [
    ...pasteSteps(PROGRAMS[name], text),
    ...(extraEnterMs === null ? [] : [{ afterMs: extraEnterMs, data: "\r" }]),
  ])
  const how = [
    PROGRAMS[name].typedLead === null ? null : "lead line",
    "paste",
    "Enter",
    PROGRAMS[name].extraEnterMs === null ? null : `second Enter after ${PROGRAMS[name].extraEnterMs} ms`,
  ]
  note(
    typed ? `second message typed (${how.filter((s) => s !== null).join(", ")})` : "typing the second message failed",
  )
  while (!worktreeFile(path).includes(SECOND_LINE) && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 1000))
  }
  if (worktreeFile(path).includes(SECOND_LINE)) note("notes/hello.txt has the second line")
  await new Promise((done) => setTimeout(done, 5000))
  await finish("done")
} catch (error) {
  note(`error: ${error instanceof Error ? error.message : String(error)}`)
  await finish("error")
}
