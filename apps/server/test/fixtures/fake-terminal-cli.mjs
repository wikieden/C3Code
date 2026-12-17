// O3 test program standing in for `claude` or `codex` in a terminal. It records what it was
// given (arguments, folder, some environment variables, every byte typed into it) as JSON
// lines in $FAKE_CLI_LOG, prints output in no particular format, and turns bracketed paste on.
//   FAKE_CLI_EXIT=<n>   exit with code n soon after starting
//   typing "EXIT"       exit with code 0
//   FAKE_CLI_HELLO=1    act like a worker doing O3's real-start task (real/o3-start.ts): write
//                       notes/hello.txt at start, and add a second line after a whole paste
//   FAKE_CLI_REPLAY=<file>  print that file (output a real program printed) instead of the usual
import { appendFileSync, readFileSync, writeFileSync } from "node:fs"

const log = (event, data = {}) =>
  appendFileSync(process.env.FAKE_CLI_LOG, `${JSON.stringify({ event, pid: process.pid, ...data })}\n`)

const ENV = [
  "C3_LAUNCH_ID",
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

process.stdin.setRawMode(true)
let typed = ""
process.stdin.on("data", (chunk) => {
  const data = chunk.toString()
  log("input", { data, at: Date.now() })
  typed += data
  if (typed.includes("EXIT")) process.exit(0)
  if (process.env.FAKE_CLI_HELLO === "1" && typed.includes("\x1b[201~\r")) {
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
