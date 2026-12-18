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
//                       folder, as the agent's own tool would, such as O5's `c3code`)
//   FAKE_CLI_BEFORE=<JSON array>  O4: hook calls made before the program's own first ones, as a
//                       CLI's background agent (another session, another folder) can
//   FAKE_CLI_REPLAY=<file>  print that file (output a real program printed) instead of the usual
import { spawnSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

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
  process.exit(129)
})
if (process.env.FAKE_CLI_HELLO === "1")
  setTimeout(() => writeFileSync("notes/hello.txt", "hello from the worker\n"), 500)
if (process.env.FAKE_CLI_EXIT !== undefined) setTimeout(() => process.exit(Number(process.env.FAKE_CLI_EXIT)), 300)

// O4: hooks. They run one after another and hold the program up, as in the real ones.
const kind = process.env.FAKE_CLI_HOOKS
const session = process.env.FAKE_CLI_SESSION ?? "session-1"
let prompts = 0
const hook = (call) => {
  const file =
    kind === "claude"
      ? join(process.env.CLAUDE_CONFIG_DIR, "settings.json")
      : join(process.env.CODEX_HOME, "hooks.json")
  if (!existsSync(file)) return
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
  for (const group of JSON.parse(readFileSync(file, "utf8")).hooks?.[event] ?? []) {
    for (const { command } of group.hooks) {
      const ran = spawnSync("/bin/sh", ["-c", command], { input: JSON.stringify(payload), encoding: "utf8" })
      log("hook", { name: event, status: ran.status, stdout: ran.stdout, stderr: ran.stderr })
    }
  }
}
const submit = (prompt) => {
  prompts++
  hook({ hook_event_name: "UserPromptSubmit", prompt })
}
if (kind !== undefined) {
  for (const call of JSON.parse(process.env.FAKE_CLI_BEFORE ?? "[]")) hook(call)
  hook({ hook_event_name: "SessionStart", source: "startup" })
  submit(process.argv.at(-1))
  const control = process.env.FAKE_CLI_CONTROL
  let done = 0
  setInterval(() => {
    const lines = existsSync(control) ? readFileSync(control, "utf8").split("\n").slice(0, -1) : []
    for (; done < lines.length; done++) {
      const call = JSON.parse(lines[done])
      if (call.write !== undefined) process.stdout.write(call.write)
      else if (call.run !== undefined) {
        const ran = spawnSync("/bin/sh", ["-c", call.run], { input: call.input ?? "", encoding: "utf8" })
        log("run", { line: done, status: ran.status, stdout: ran.stdout, stderr: ran.stderr })
      } else hook(call)
      log("control", { line: done })
    }
  }, 30)
}

process.stdin.setRawMode(true)
let typed = ""
process.stdin.on("data", (chunk) => {
  const data = chunk.toString()
  log("input", { data, at: Date.now() })
  typed += data
  if (typed.includes("EXIT")) process.exit(0)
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
