/**
 * Runs R0 for one CLI, in the user's own terminal.
 *
 *   node r0/main.ts --provider claude|codex --model <model id>
 *
 * It checks the system, Node and CLI versions first, asks the user to confirm, and
 * reads the API key without showing it. The key is kept in memory only, and the
 * report says only where it was found, never what it is.
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline/promises"
import { type RealProvider, runR0 } from "./r0.ts"

const CLI: Readonly<Record<RealProvider, { readonly path: string; readonly version: RegExp; readonly name: string }>> =
  {
    claude: { path: join(homedir(), ".local/bin/claude"), version: /^2\.1\.333 \(Claude Code\)$/, name: "Anthropic" },
    codex: {
      path: join(homedir(), ".codex/packages/standalone/current/bin/codex"),
      version: /^codex-cli 0\.172\.0$/,
      name: "OpenAI",
    },
  }
const NODE = "v26.13.1"
const resultsDir = resolve(import.meta.dirname, "../../results/r0-runs")

const fail = (message: string): never => {
  process.stderr.write(`R0 did not start: ${message}\n`)
  process.exit(2)
}

const argv = process.argv.slice(2)
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`)
  return at === -1 ? undefined : argv[at + 1]
}
const provider = option("provider")
const model = option("model")
if (provider !== "claude" && provider !== "codex") fail("use --provider claude or --provider codex")
const cli = CLI[provider as RealProvider]
if (model === undefined || !/^[A-Za-z0-9._:-]{2,80}$/.test(model)) fail("give the model id with --model")
if (process.platform !== "darwin") fail("R0 checks processes on macOS only")
if (process.version !== NODE) fail(`run it with Node ${NODE}, not ${process.version}`)
if (!process.stdin.isTTY || !process.stdout.isTTY)
  fail("run it in a terminal, so the API key can be typed without showing")

let version = ""
try {
  // A version command only. It does not start an agent.
  version = execFileSync(realpathSync(cli.path), ["--version"], {
    encoding: "utf8",
    timeout: 20_000,
    env: { PATH: "/usr/bin:/bin" },
  }).trim()
} catch {
  fail(`could not run ${cli.path} --version`)
}
if (!cli.version.test(version)) fail(`expected the tested version, found "${version}". The plan must be updated first.`)

/** Reads a line without echoing it. Ctrl-C cancels. */
const readHidden = (prompt: string) =>
  new Promise<string>((done, cancel) => {
    const input = process.stdin
    process.stdout.write(prompt)
    input.setRawMode(true)
    input.resume()
    input.setEncoding("utf8")
    let value = ""
    const finish = (error: Error | null) => {
      input.setRawMode(false)
      input.pause()
      input.off("data", onData)
      process.stdout.write("\n")
      if (error === null) done(value)
      else cancel(error)
    }
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish(null)
        if (ch === "\u0003") return finish(new Error("cancelled"))
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1)
        else value += ch
      }
    }
    input.on("data", onData)
  })

const lines = createInterface({ input: process.stdin, output: process.stdout })
process.stdout.write(
  [
    `R0 connection check: ${provider}, ${version}, model ${model}, Node ${process.version}.`,
    "It starts the CLI through C3Code, connects C3Code's MCP server, checks tools, identity,",
    "processes and credentials, then stops it. It sends no prompt, so it should not use the model,",
    "but the CLI may still go online. Temporary files are searched for secrets and then deleted.",
    "",
  ].join("\n"),
)
const answer = await lines.question("Type yes to continue: ")
lines.close()
if (answer.trim() !== "yes") fail("not confirmed")

let apiKey = ""
try {
  apiKey = await readHidden(`Paste the ${cli.name} API key for this test (it will not be shown), then press Enter: `)
} catch {
  fail("cancelled")
}
if (apiKey.length < 20 || /\s/.test(apiKey)) fail("that does not look like an API key")

const workDir = mkdtempSync(join(tmpdir(), "c3-r0-"))
let code = 1
try {
  process.stdout.write("Running. This takes up to two minutes.\n")
  const result = await runR0({ provider: provider as RealProvider, cli: cli.path, model: model!, apiKey, workDir })
  apiKey = ""
  mkdirSync(resultsDir, { recursive: true, mode: 0o700 })
  const reportPath = join(resultsDir, `${provider}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`)
  writeFileSync(reportPath, result.text, { mode: 0o600 })
  for (const c of result.checks) process.stdout.write(`${c.ok ? "PASS" : "FAIL"}  ${c.id}: ${c.detail}\n`)
  process.stdout.write(`\nR0 ${result.passed ? "passed" : "did not pass"}. Report: ${reportPath}\n`)
  code = result.passed ? 0 : 1
} catch (error) {
  process.stderr.write(`R0 stopped with an error: ${error instanceof Error ? error.message : String(error)}\n`)
} finally {
  apiKey = ""
  rmSync(workDir, { recursive: true, force: true })
}
process.exit(code)
