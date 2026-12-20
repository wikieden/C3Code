// O3 test program standing in for `claude` or `codex` in a terminal. It records what it was
// given (arguments, folder, some environment variables, every byte typed into it) as JSON
// lines in $FAKE_CLI_LOG, prints output in no particular format, and turns bracketed paste on.
//   FAKE_CLI_EXIT=<n>   exit with code n soon after starting
//   typing "EXIT"       exit with code 0
//   FAKE_CLI_HELLO=1    act like a worker doing O3's real-start task (real/o3-start.ts): write
//                       notes/hello.txt at start, and add a second line after a whole paste
//   FAKE_CLI_HOOKS=<claude|codex>  O4: run the hooks in that CLI's settings file, as the real one
//                       does: at start, when a typed message is submitted (Enter), and for each
//                       JSON line added to $FAKE_CLI_CONTROL (a hook call's own fields; "write"
//                       prints text to the terminal instead; "run" runs a shell command in its
//                       folder, as the agent's own tool would, such as O5's `c3code`; "act", O6:
//                       use a tool as the real one does, see `act` below)
//   FAKE_CLI_BEFORE=<JSON array>  O4: hook calls made before the program's own first ones, as a
//                       CLI's background agent (another session, another folder) can
//   FAKE_CLI_FULL_SCREEN=1  O8: use the full screen, and clear it at the end
//   FAKE_CLI_M8=1       O8: act out the real runs' task by itself (fake-role.ts "fake-m8"), with
//                       `c3code` and its own tools, as a well-behaved agent would. Needs
//                       FAKE_CLI_HOOKS. In ask mode the Claude stand-in asks about each command and
//                       file; the Codex one does not, since its sandbox allows its folder
//   FAKE_CLI_REPLAY=<file>  print that file (output a real program printed) instead of the usual
import { spawn, spawnSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync, writeFileSync, writeSync } from "node:fs"
import { join } from "node:path"

// O7: asked before C3Code installs its hook. FAKE_CLI_VERSION=<text> answers something else.
if (process.argv.includes("--version")) {
  console.log(process.env.FAKE_CLI_VERSION ?? "99.0.0")
  process.exit(0)
}

const log = (event, data = {}) =>
  appendFileSync(process.env.FAKE_CLI_LOG, `${JSON.stringify({ event, pid: process.pid, ...data })}\n`)

const ENV = [
  "C3_LAUNCH_ID",
  "C3_HOOK_CONFIG",
  "C3CODE_CALLS",
  "PATH",
  "TERM",
  "COLORTERM",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "HOME",
]
log("start", {
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  env: Object.fromEntries(ENV.map((name) => [name, process.env[name] ?? null])),
  tty: process.stdin.isTTY === true && process.stdout.isTTY === true,
})
process.on("SIGHUP", () => {
  log("hup")
  if (process.env.FAKE_CLI_FULL_SCREEN === "1") writeSync(1, "\x1b[?1049l\r\nResume this session\r\n")
  process.exit(129)
})
if (process.env.FAKE_CLI_HELLO === "1")
  setTimeout(() => writeFileSync("notes/hello.txt", "hello from the worker\n"), 500)
if (process.env.FAKE_CLI_EXIT !== undefined) setTimeout(() => process.exit(Number(process.env.FAKE_CLI_EXIT)), 300)

// O4: hooks. They run one after another and hold the program up, as in the real ones.
const kind = process.env.FAKE_CLI_HOOKS
const session = process.env.FAKE_CLI_SESSION ?? "session-1"
let prompts = 0
const hooksFor = (call) => {
  const file =
    kind === "claude"
      ? join(process.env.CLAUDE_CONFIG_DIR, "settings.json")
      : join(process.env.CODEX_HOME, "hooks.json")
  if (!existsSync(file)) return []
  const event = call.hook_event_name
  const payload = {
    session_id: session,
    transcript_path: null,
    cwd: process.cwd(),
    ...(event === "SessionStart" || event === "SessionEnd"
      ? {}
      : { [kind === "claude" ? "prompt_id" : "turn_id"]: `prompt-${prompts}` }),
    ...call,
  }
  const groups = JSON.parse(readFileSync(file, "utf8")).hooks?.[event] ?? []
  return groups.flatMap((g) => g.hooks).map((h) => ({ ...h, event, input: JSON.stringify(payload) }))
}
const hook = (call) => {
  for (const { command, event, input } of hooksFor(call)) {
    const ran = spawnSync("/bin/sh", ["-c", command], { input, encoding: "utf8" })
    log("hook", { name: event, status: ran.status, stdout: ran.stdout, stderr: ran.stderr })
  }
}

// O6: what Claude Code 2.1.352 and Codex 0.174.0 were seen to do with a hook's decision:
//   PreToolUse         "deny" stops the tool; "allow" (Claude only) runs it without a question
//   PermissionRequest  Claude shows its own question at once, and the first answer counts; a hook
//                      still waiting is left alone. Codex shows it only after the hook ended
//                      without a decision.
//   auto mode          its own reviewer decides. Claude then calls PermissionRequest only when it is
//                      about to ask the user; Codex always calls it first, and the reviewer decides
//                      if the hook does not.
//   no decision, or a hook that ran past its time: as if there were no hook
//   Esc                stops the hook, and the tool does not run
const auto = process.argv.includes("auto") || process.argv.includes('approvals_reviewer="auto_review"')
const running = new Set()
let onKey = null
let stopped = false
const hookDecision = (call) =>
  new Promise((done) => {
    const [found] = hooksFor(call)
    if (found === undefined) return done({})
    const child = spawn("/bin/sh", ["-c", found.command], { stdio: ["pipe", "pipe", "ignore"], detached: true })
    running.add(child)
    if (found.event === "PreToolUse" || found.event === "PermissionRequest") log("asking", { child: child.pid })
    const timer = setTimeout(() => process.kill(-child.pid, "SIGTERM"), Math.min(found.timeout * 1000, 2 ** 31 - 1))
    let out = ""
    child.stdout.on("data", (chunk) => (out += chunk))
    child.on("close", (status) => {
      clearTimeout(timer)
      running.delete(child)
      log("hook", { name: found.event, status, stdout: out, stderr: "" })
      const said = out === "" ? {} : JSON.parse(out).hookSpecificOutput
      done({
        behavior: said.permissionDecision ?? said.decision?.behavior,
        message: said.permissionDecisionReason ?? said.decision?.message,
      })
    })
    child.stdin.end(found.input)
  })
/**
 * {tool_name, tool_input, ask: whether it asks before using it, review: what its own reviewer says
 * instead of the user ("allow" or "deny"), run: what the tool really does (a
 * shell command, or a function), response}. Returns "ran", "refused" or "interrupted".
 */
const act = async ({ ask, review, run, response, ...tool }) => {
  stopped = false
  const base = { ...tool, permission_mode: !ask ? "bypassPermissions" : kind === "claude" && auto ? "auto" : "default" }
  const end = (result, message) => {
    log("act", { tool_input: tool.tool_input, result, message })
    return result
  }
  const before = await hookDecision({ hook_event_name: "PreToolUse", tool_use_id: "use-1", ...base })
  if (stopped) return end("interrupted")
  if (before.behavior === "deny") return end("refused", before.message)
  const allowed = kind === "claude" && before.behavior === "allow"
  if (ask && !allowed && kind === "claude" && review !== undefined) {
    log("reviewed", { tool_input: tool.tool_input, review })
    if (review === "deny") return end("refused", "denied by the reviewer")
  } else if (ask && !allowed) {
    const inTerminal = () => {
      log("question", { tool_input: tool.tool_input })
      return new Promise((done) => (onKey = (key) => done({ behavior: key === "1" ? "allow" : "deny" })))
    }
    const byHook = hookDecision({ hook_event_name: "PermissionRequest", ...base })
    const decided = byHook.then((d) => (d.behavior === undefined ? new Promise(() => {}) : d))
    let answer
    if (kind === "claude") answer = await Promise.race([inTerminal(), decided])
    else {
      answer = await byHook
      if (!stopped && answer.behavior === undefined && review !== undefined) {
        log("reviewed", { tool_input: tool.tool_input, review })
        answer = { behavior: review, message: "denied by the reviewer" }
      } else if (!stopped && answer.behavior === undefined) answer = await inTerminal()
    }
    onKey = null
    if (stopped) return end("interrupted")
    if (answer.behavior === "deny") return end("refused", answer.message)
  }
  if (typeof run === "function") await run()
  else if (run !== undefined) spawnSync("/bin/sh", ["-c", run])
  await hookDecision({ hook_event_name: "PostToolUse", tool_use_id: "use-1", ...base, tool_response: response ?? "" })
  return end("ran")
}

// O8: the real runs' task. The role comes from the first turn's text; later turns are read with
// `c3code check`, as C3Code's one line asks.
const m8Turn = process.env.FAKE_CLI_M8 === "1" ? (await import("./fake-role.ts")).m8Turn : null
const C3CODE = {
  propose_plan: ({ plan }) => ["plan", JSON.stringify(plan)],
  assign_task: ({ taskId }) => ["assign", taskId],
  ask_user: ({ questionId, text }) => ["ask-user", questionId, text],
  propose_resolution: ({ text }) => ["resolve", text],
  start_review: () => ["start-review"],
  ask_lead: ({ text }) => ["ask", text],
  submit_result: ({ summary }) => ["submit", summary],
  submit_review: (review) => ["submit-review", JSON.stringify(review)],
}
const shell = (command) =>
  new Promise((done) => {
    const child = spawn("/bin/sh", ["-c", command], { stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    child.stdout.on("data", (chunk) => (out += chunk))
    child.stderr.on("data", (chunk) => (out += chunk))
    child.on("close", () => done(out))
  })
const asks = kind === "claude" && !process.argv.includes("bypassPermissions")
const bash = async (command, ask) => {
  let out = ""
  const run = async () => (out = await shell(command))
  const result = await act({ tool_name: "Bash", tool_input: { command }, ask, review: auto ? "allow" : undefined, run })
  process.stdout.write(`\r\n$ ${command.slice(0, 80)}: ${result}\r\n`)
  return out
}
const c3code = (...words) => bash(`c3code ${words.map((w) => `'${w.replaceAll("'", "'\\''")}'`).join(" ")}`, false)
const write = (path, content) =>
  act({
    ...(kind === "claude"
      ? { tool_name: "Write", tool_input: { file_path: join(process.cwd(), path), content } }
      : {
          tool_name: "apply_patch",
          tool_input: { command: `*** Begin Patch\n*** Update File: ${path}\n*** End Patch` },
        }),
    ask: asks,
    review: auto ? "allow" : undefined,
    run: () => writeFileSync(path, content),
  })
const ROLES = { "the lead": "lead", "a worker": "worker", "the reviewer": "reviewer" }
let role = null
const play = async (prompt) => {
  let text = prompt
  if (role === null) role = ROLES[/^You are (the lead|a worker|the reviewer)/.exec(prompt)?.[1]]
  else text = await c3code("check")
  const { steps, calls } = m8Turn(role, text)
  for (const step of steps) {
    await new Promise((done) => setTimeout(done, Number(process.env.FAKE_CLI_M8_PAUSE ?? 200)))
    if (step.kind === "command") await bash(step.command, asks)
    else if (step.kind === "file") await write(step.path, step.content)
    else {
      await act({ tool_name: "Read", tool_input: { file_path: step.path }, ask: false })
      process.stdout.write(`\r\nRead ${step.path}\r\n`)
    }
  }
  for (const { tool, args } of calls) await c3code(...C3CODE[tool](args))
  hook({ hook_event_name: "Stop" })
}

const submit = (prompt) => {
  prompts++
  hook({ hook_event_name: "UserPromptSubmit", prompt })
  if (m8Turn !== null) void play(prompt)
}
if (kind !== undefined) {
  for (const call of JSON.parse(process.env.FAKE_CLI_BEFORE ?? "[]")) hook(call)
  hook({ hook_event_name: "SessionStart", source: "startup" })
  submit(process.argv.at(-1))
  const control = process.env.FAKE_CLI_CONTROL
  let done = 0
  setInterval(() => {
    const lines =
      control !== undefined && existsSync(control) ? readFileSync(control, "utf8").split("\n").slice(0, -1) : []
    for (; done < lines.length; done++) {
      const call = JSON.parse(lines[done])
      if (call.write !== undefined) process.stdout.write(call.write)
      else if (call.run !== undefined) {
        const ran = spawnSync("/bin/sh", ["-c", call.run], { input: call.input ?? "", encoding: "utf8" })
        log("run", { line: done, status: ran.status, stdout: ran.stdout, stderr: ran.stderr })
      } else if (call.act !== undefined) void act(call.act)
      else hook(call)
      log("control", { line: done })
    }
  }, 30)
}

// O8: as Claude 2.1.352: it fills the screen, and clears it when it ends.
if (process.env.FAKE_CLI_FULL_SCREEN === "1") process.stdout.write("\x1b[?1049h\x1b[H")
process.stdin.setRawMode(true)
let typed = ""
process.stdin.on("data", (chunk) => {
  const data = chunk.toString()
  log("input", { data, at: Date.now() })
  typed += data
  if (typed.includes("EXIT")) process.exit(0)
  if (data === "\x1b" && (running.size > 0 || onKey !== null)) {
    stopped = true
    typed = ""
    for (const child of running) process.kill(-child.pid, "SIGTERM")
    onKey?.(data)
    return hook({ hook_event_name: "Interrupt" })
  }
  if (onKey !== null) {
    typed = ""
    return onKey(data)
  }
  const pasted = typed.includes("\x1b[201~\r")
  if (kind !== undefined && typed.endsWith("\r")) {
    const text = typed
    typed = ""
    // A question takes the keys; only an input box submits them.
    if (process.env.FAKE_CLI_NO_SUBMIT !== "1" && text !== "\r") submit(text)
  }
  if (process.env.FAKE_CLI_HELLO === "1" && pasted) {
    typed = ""
    appendFileSync("notes/hello.txt", "the second message arrived\n")
  }
})
// Output in no format C3Code knows: colours, a title, a status report, JSON, stray bytes.
if (process.env.FAKE_CLI_REPLAY !== undefined) process.stdout.write(readFileSync(process.env.FAKE_CLI_REPLAY, "utf8"))
else process.stdout.write('\x1b]0;fake agent\x07\x1b[1;31mthinking\x1b[0m {"type":"result","ok":false}\r\n')
if (process.env.FAKE_CLI_REPLAY === undefined)
  process.stdout.write("\x1b]7501;state=working\x07 ✓ done? \x1b[?25l\x00\x7f\r\n\x1b[?2004h> ")
setInterval(() => {}, 60_000)
