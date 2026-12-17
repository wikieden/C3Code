/**
 * One short real start of a worker's own CLI in a terminal (O3), to learn what fake CLIs
 * cannot show. Run it in your own terminal, from the project:
 *
 *   node apps/server/real/o3-start.ts --program claude|codex --access ask|full [--minutes 5]
 *     [--check-only] [--stand-in]
 *
 * A real C3Code server with the simulated lead (no model runs for it) and one worker whose
 * provider runs in a terminal, with exactly O3's start arguments, in a worktree of a made-up
 * repository. The worker's task: create notes/hello.txt with one line. Once that line is there,
 * the runner types a second message into the program the way O3 does (lead line, bracketed
 * paste, Enter; a second Enter for Codex) and waits for a second line. C3Code would still keep
 * that message queued until O4; the runner sends it directly to see what the real program does.
 *
 * The page opens in your browser. Answer the program's questions yourself, in the worker's
 * Terminal tab. The program uses your own login; no API key is passed. Ctrl+C here ends the
 * run early. It ends by itself after --minutes (at most 30).
 *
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
import {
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
import { turnText } from "../src/runtime/prompts.ts"
import { CLAUDE_TERMINAL } from "../src/runtime/providers/claude.ts"
import { CODEX_TERMINAL } from "../src/runtime/providers/codex.ts"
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

say(`Program:  ${standIn ? `stand-in for ${name} (${FAKE})` : `${cli}, ${version}`}`)
if (!standIn && version !== TESTED_CLIS[name]) say(`  note: O3 was built against ${TESTED_CLIS[name]}`)
say(`Access:   ${access}${access === "full" ? " (the program will not ask before writing or running commands)" : ""}`)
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

const runDir = join(
  RUNS,
  `${name}-${access}${standIn ? "-stand-in" : ""}-${new Date().toISOString().replace(/[:.]/g, "-")}`,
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
  process.exit(0)
}
process.on("SIGINT", () => void finish("Ctrl+C"))

try {
  await world.start({
    webDir: DIST,
    repo,
    env,
    extraProviders: { [name]: chatStandIn },
    terminal: { workers: { [name]: worker }, access },
    ...(standIn
      ? {
          providerEnv: {
            [name]: {
              FAKE_CLI_LOG: join(runDir, "stand-in.jsonl"),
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
