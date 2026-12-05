/**
 * `--check-only` for a run with a Codex worker: starts `codex app-server` with the worker's
 * startup settings and opens a thread as a worker's bridge does, then stops. It finds a
 * setting Codex refuses (as `approval_policy = "untrusted"` was at Codex T0 on 2026-12-04)
 * before a real run.
 *
 * No turn is started, so no model is used. Codex runs in a new, empty CODEX_HOME and HOME
 * with no login, its network requests go to a closed local port, and both folders are
 * removed afterwards. The user's ~/.codex is not read or written.
 */
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import {
  cliErrorLine,
  RULES_DISABLED,
  RULES_LOG,
  rulesLoadedFrom,
  sharedOverrides,
  trustOverride,
  WORKER_RULES,
  WORKER_RULES_DIR,
  WORKER_RULES_FILE,
  WORKER_THREAD_POLICY,
} from "../agents/codexConfig.ts"

export interface ProbeResult {
  readonly ok: boolean
  /** One line per finding, for the check-only output. */
  readonly lines: ReadonlyArray<string>
}

/** Nothing listens here: any request Codex makes fails at once. */
const NO_NETWORK = "http://127.0.0.1:9"

export const probeCodexSettings = async (options: {
  readonly cli: string
  readonly model: string
  /** Where the temporary folders go. */
  readonly root: string
  readonly limitMs?: number
}): Promise<ProbeResult> => {
  // The real path, so the folder Codex names in its log is the one compared below.
  const dir = realpathSync(mkdtempSync(join(options.root, "codex-probe-")))
  const home = join(dir, "home")
  const codexHome = join(dir, "codex-home")
  const project = join(dir, "worker")
  for (const folder of [home, codexHome, join(project, WORKER_RULES_DIR)]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(project, WORKER_RULES_DIR, WORKER_RULES_FILE), WORKER_RULES)
  const rulesDir = join(project, WORKER_RULES_DIR)

  const args = [
    "app-server",
    ...[...sharedOverrides(options.model, true), trustOverride([project])].flatMap((o) => ["-c", o]),
  ]
  const proc = spawn(options.cli, args, {
    cwd: project,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      CODEX_HOME: codexHome,
      TMPDIR: join(dir, "worker"),
      RUST_LOG: RULES_LOG,
      HTTPS_PROXY: NO_NETWORK,
      HTTP_PROXY: NO_NETWORK,
      ALL_PROXY: NO_NETWORK,
      NO_PROXY: "",
    },
    stdio: ["pipe", "pipe", "pipe"],
  })
  const errors: Array<string> = []
  const loaded: Array<string> = []
  let disabled = false
  createInterface({ input: proc.stderr }).on("line", (line) => {
    if (line.includes(RULES_DISABLED)) disabled = true
    const from = rulesLoadedFrom(line)
    if (from !== null) loaded.push(from)
    const kept = cliErrorLine(line)
    if (kept !== null && errors.length < 5) errors.push(kept)
  })
  const exited = new Promise<number | null>((done) => proc.on("exit", (code) => done(code)))
  const thread = new Promise<Record<string, any> | null>((done) => {
    createInterface({ input: proc.stdout }).on("line", (text) => {
      try {
        const message = JSON.parse(text)
        if (message.id === 2) done(message.result ?? null)
      } catch {
        // Not a reply.
      }
    })
    void exited.then(() => done(null))
  })
  const send = (message: unknown) => proc.stdin.write(`${JSON.stringify(message)}\n`)
  proc.stdin.on("error", () => undefined)
  send({
    id: 1,
    method: "initialize",
    params: { clientInfo: { name: "c3code_probe", title: "C3Code probe", version: "0.0.0" } },
  })
  send({ method: "initialized" })
  send({
    id: 2,
    method: "thread/start",
    params: {
      cwd: project,
      approvalPolicy: WORKER_THREAD_POLICY,
      approvalsReviewer: "user",
      sandbox: "workspace-write",
      ephemeral: true,
    },
  })
  let timer: NodeJS.Timeout | undefined
  const result = await Promise.race([
    thread,
    new Promise<"timeout">((done) => (timer = setTimeout(() => done("timeout"), options.limitMs ?? 20_000))),
  ])
  clearTimeout(timer)
  proc.kill()
  const code = await Promise.race([
    exited,
    new Promise<"still running">((done) => setTimeout(() => done("still running"), 3_000)),
  ])
  if (code === "still running") proc.kill("SIGKILL")
  // Codex may log the rules shortly after the reply.
  await new Promise((done) => setTimeout(done, 100))
  rmSync(dir, { recursive: true, force: true })

  const policy = result !== null && result !== "timeout" ? (result.approvalPolicy ?? null) : null
  const sandbox = result !== null && result !== "timeout" ? (result.sandbox?.type ?? null) : null
  // Codex logs "loaded" even for rules it then ignores in a folder it does not trust.
  const rulesOk = loaded.includes(rulesDir) && !disabled
  const started = result !== null && result !== "timeout"
  const ok = started && policy === WORKER_THREAD_POLICY && sandbox === "workspaceWrite" && rulesOk
  return {
    ok,
    lines: [
      started
        ? "Codex started with the worker's settings and opened a thread (no turn, no model, network blocked)"
        : result === "timeout"
          ? "Codex did not open a thread in time"
          : `Codex exited before opening a thread (code ${String(code)})`,
      `thread policy: ${JSON.stringify(policy)} (wanted ${JSON.stringify(WORKER_THREAD_POLICY)}); sandbox: ${JSON.stringify(sandbox)}`,
      `C3Code's rules: ${rulesOk ? "loaded" : "not loaded"}${disabled ? " (Codex turned off the folder's rules: not trusted)" : ""}`,
      ...errors.map((e) => `Codex said: ${e}`),
    ],
  }
}
