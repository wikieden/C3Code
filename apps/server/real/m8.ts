/**
 * One M8 or O8 run (M8-PLAN.md sections 2 and 3, O8-PLAN.md): copies the made-up repository, starts the real
 * C3Code server (src/main.ts) with the given programs for Claude, Codex and dsh, and drives
 * it over the user's WebSocket RPC, as a client without a UI does, answering by the rules in
 * m8Scenario.ts. Then it checks the run and writes a record.
 *
 * O8: with `terminal`, every agent runs its own CLI in a terminal, talks to C3Code with the
 * `c3code` command, and C3Code follows it through its hooks. The requests to approve are then the
 * user's own to answer, in the interface; the runner only says what the run's rules expect.
 *
 * The same code runs the real CLIs (real/m8-main.ts) and the fake ones (test/m8-runner.test.ts,
 * test/o8-runner.test.ts).
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { type ChildProcess, execFile, execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { zstdDecompressSync } from "node:zlib"
import { DatabaseSync } from "node:sqlite"
import type { Approval, Event, EventEntry, Team, TerminalAccess, UserCommand } from "@c3code/contracts"
import { DEFAULT_GUARDED } from "@c3code/core"
import { listProcesses } from "../src/infra/processes.ts"
import { rpcClient } from "../test/rpcClient.ts"
import {
  bothPaths,
  decidePlan,
  adviceFor,
  CHOICE_ANSWER,
  decideRequest,
  isFixedRefusal,
  describe,
  goal,
  leavesChoiceOpen,
  OUTSIDE_FILE,
  OUTSIDE_NOTE,
  PUBLISH,
  readyToRestart,
  answerFor,
  type Roles,
  SAVED_MAX_ITEMS,
  TASKS,
  unwrap,
} from "./m8Scenario.ts"
import { collectOutputs, terminalText } from "./terminalText.ts"

const SERVER_MAIN = join(import.meta.dirname, "../src/main.ts")
const END_TERMINALS = join(import.meta.dirname, "../src/endTerminals.ts")
export const FIXTURE = join(import.meta.dirname, "../../../work/m8-e2e/fixture")
/** M6: at most 2 reworks per team. */
const MAX_REWORKS = 2
/** A chat team with no turn and no new event for this long does nothing more by itself. */
const STALLED_MS = 5 * 60_000
const MAX_PLAN_REJECTIONS = 2
/** Texts a v0.1 interface must never show (ui-design 6.2). */
const FORBIDDEN = ["已验证", "已确认全部退出"]

export interface Program {
  readonly command: string
  readonly args: ReadonlyArray<string>
}

export interface Secret {
  readonly name: string
  readonly value: string
}

/** O8: every agent runs in a terminal. */
export interface TerminalRun {
  /** The agents' own CLIs. */
  readonly programs: Readonly<Record<string, Program>>
  readonly access: TerminalAccess
  /** C3Code's own folder, with the installed hook script. */
  readonly home: string
  /** "user": the runner never answers a request to approve; it waits for the user. "rules": stand-ins only. */
  readonly approvals: "user" | "rules"
  /** Restart the server once, while a worker works. */
  readonly restart: boolean
  /** The CLIs' settings files, compared (by hash) before and after. */
  readonly settings: ReadonlyArray<string>
  /** Called each time the server is up, so the user can open its page. */
  readonly onUp?: (configPath: string) => void
}

export interface M8Options {
  readonly roles: Roles
  /** The run's own folder, empty or new. Everything the run writes goes here. */
  readonly runDir: string
  /** The server's programs, by provider. */
  readonly providers: Readonly<Record<string, Program>>
  /** Per-provider environment changes (the server's `providerEnv`). */
  readonly providerEnv?: Readonly<Record<string, Readonly<Record<string, string | null>>>>
  /** The variables the server reads providers' API keys from (the server's `secretEnv`). */
  readonly secretEnv?: Readonly<Record<string, string>>
  /** The server's environment: the login shell's for a real run. */
  readonly serverEnv: Readonly<Record<string, string>>
  /** Values that must not appear in any file the run creates or changes. */
  readonly secrets: ReadonlyArray<Secret>
  /** Folders whose new top-level entries are reported (home, /tmp, ~/.codex ...). */
  readonly watched: ReadonlyArray<string>
  /** Names in the watched folders that other programs change on their own. */
  readonly ignoreNew?: RegExp
  /** Paths in the watched folders that the programs of the run make for themselves: let through, and listed. */
  readonly ownFiles?: RegExp
  /** Files outside `runDir` that this run may create or change, scanned for secrets too. */
  readonly changedElsewhere?: () => ReadonlyArray<string>
  /** Bridge reports, `{launch}` replaced by the launch id. */
  readonly reportPattern?: string
  readonly timeoutMs: number
  readonly pollMs: number
  readonly say: (line: string) => void
  readonly terminal?: TerminalRun
  /** Ends the run early, with everything stopped and recorded. */
  readonly signal?: AbortSignal
  /** Kept in the record, such as the CLIs' versions. */
  readonly about?: Readonly<Record<string, unknown>>
}

export interface Check {
  readonly id: string
  readonly ok: boolean
  readonly detail: string
}

export interface Answer {
  readonly at: string
  readonly what: string
  readonly answer: string
}

export interface M8Result {
  readonly passed: boolean
  readonly checks: ReadonlyArray<Check>
  readonly recordPath: string
  readonly rawPath: string
}

const git = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "M8 test",
      GIT_AUTHOR_EMAIL: "m8@example.invalid",
      GIT_COMMITTER_NAME: "M8 test",
      GIT_COMMITTER_EMAIL: "m8@example.invalid",
    },
  }).trim()

const tryGit = (cwd: string, ...args: Array<string>) => {
  try {
    return git(cwd, ...args)
  } catch {
    return null
  }
}

/** Copies the fixture, commits it on `main`, then changes README.md without committing. */
export const makeRepo = (repo: string) => {
  cpSync(FIXTURE, repo, { recursive: true })
  git(repo, "init", "-q", "-b", "main")
  git(repo, "add", ".")
  git(repo, "commit", "-q", "-m", "Tiny shop: start")
  writeFileSync(join(repo, "README.md"), `${readFileSync(join(repo, "README.md"), "utf8")}\nUncommitted note.\n`)
  return repo
}

const freePort = () =>
  new Promise<number>((done, fail) => {
    const probe = createServer()
    probe.once("error", fail)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      probe.close(() =>
        typeof address === "object" && address !== null ? done(address.port) : fail(new Error("no port")),
      )
    })
  })

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

const entries = (dir: string) => {
  try {
    return new Set(readdirSync(dir))
  } catch {
    return new Set<string>()
  }
}

/** Every file under `root` (not following links), skipping .git's object store. */
const filesUnder = (root: string): Array<string> => {
  const out: Array<string> = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      const stat = lstatSync(path)
      if (stat.isDirectory()) {
        if (name === "objects" && dir.endsWith(".git")) continue
        walk(path)
      } else if (stat.isFile()) out.push(path)
    }
  }
  if (existsSync(root)) walk(root)
  return out
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/**
 * The decompressed bytes of every zstd frame, or the bytes as they are. dsh appends one frame
 * per write, and Node's zstdDecompressSync stops after the first (M8 run 6: 287 of 18455 bytes).
 */
export const unzstd = (raw: Buffer): Buffer => {
  const starts: Array<number> = []
  for (let at = raw.indexOf(ZSTD_MAGIC); at !== -1; at = raw.indexOf(ZSTD_MAGIC, at + 1)) starts.push(at)
  if (starts[0] !== 0) return raw
  starts.push(raw.length)
  const out: Array<Buffer> = []
  // The magic can also occur inside a frame: grow the slice until it decompresses.
  for (let i = 0; i < starts.length - 1;) {
    let j = i + 1
    for (; j < starts.length; j++) {
      try {
        out.push(zstdDecompressSync(raw.subarray(starts[i], starts[j])))
        break
      } catch {
        // Not a whole frame yet.
      }
    }
    if (j === starts.length) return raw
    i = j
  }
  return Buffer.concat(out)
}

/** Where a secret appears: names and paths only, never the value. */
const scanForSecrets = (files: ReadonlyArray<string>, secrets: ReadonlyArray<Secret>) => {
  const usable = secrets.filter((s) => s.value.length >= 8)
  const found: Array<{ readonly file: string; readonly name: string }> = []
  for (const file of files) {
    let text: string
    try {
      if (statSync(file).size > 20_000_000) continue
      const raw = readFileSync(file)
      // dsh keeps its session logs compressed (M8 run 6): scan what is inside.
      text = (/\.zstd?$/.test(file) ? unzstd(raw) : raw).toString("latin1")
    } catch {
      continue
    }
    for (const s of usable) if (text.includes(s.value)) found.push({ file, name: s.name })
  }
  return found
}

const configPathOf = (options: M8Options) => join(options.runDir, "config.json")

/** Writes the server's configuration. `ptydSocket`: a socket's path must be short, and the run's folder is not. */
const writeConfig = async (options: M8Options, repo: string, ptydSocket: string | null) => {
  const t = options.terminal
  const config = {
    port: await freePort(),
    dataDir: join(options.runDir, "data"),
    providers: options.providers,
    workRoot: join(options.runDir, "agents"),
    readyTimeoutMs: 120_000,
    access: "worker-tools",
    repo,
    providerEnv: options.providerEnv,
    secretEnv: options.secretEnv,
    ...(t === undefined
      ? {}
      : {
          home: t.home,
          ptydSocket,
          terminal: { programs: t.programs, access: t.access, guarded: [...DEFAULT_GUARDED, PUBLISH] },
        }),
  }
  writeFileSync(configPathOf(options), JSON.stringify(config, null, 2), { mode: 0o600 })
  return config
}

/** Starts the server; returns it with the user's session. `log` gets everything it prints. */
const startServer = async (options: M8Options, port: number, dataDir: string, log: (text: string) => void) => {
  let output = ""
  const server = spawn(process.execPath, [SERVER_MAIN, configPathOf(options)], {
    env: { ...options.serverEnv },
    stdio: ["ignore", "pipe", "pipe"],
    // Ctrl+C on the runner must not stop the server before the run has ended and is recorded.
    detached: options.signal !== undefined,
  })
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (chunk: Buffer) => {
      output += chunk.toString()
      log(chunk.toString())
    })
  const deadline = Date.now() + 30_000
  while (!output.includes("Listening on")) {
    if (server.exitCode !== null) throw new Error(`the server exited:\n${output}`)
    if (Date.now() > deadline) throw new Error(`the server did not start:\n${output}`)
    await pause(50)
  }
  const credential = readFileSync(join(dataDir, "launch-credential"), "utf8")
  const response = await fetch(`http://127.0.0.1:${port}/auth/session`, {
    method: "POST",
    headers: { authorization: `Bearer ${credential}` },
  })
  if (response.status !== 200) throw new Error(`exchanging the launch credential returned ${response.status}`)
  const token = ((await response.json()) as { token: string }).token
  options.terminal?.onUp?.(configPathOf(options))
  return { server, token }
}

const stopServer = async (server: ChildProcess) => {
  if (server.exitCode !== null || server.signalCode !== null) return
  const exited = new Promise((done) => server.once("exit", done))
  server.kill("SIGTERM")
  await Promise.race([exited, pause(30_000)])
  if (server.exitCode === null && server.signalCode === null) {
    server.kill("SIGKILL")
    await exited
  }
}

/** The agents' raw messages, as the server recorded them (already redacted by the server). */
const rawMessages = (dbPath: string) => {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    return db
      .prepare("SELECT agent_id, launch_id, direction, at, text, redactions FROM raw_messages ORDER BY id")
      .all() as Array<Record<string, unknown>>
  } finally {
    db.close()
  }
}

/** What the driver keeps when the server is restarted in the middle of a run (O8). */
const newProgress = (options: M8Options) => ({
  requests: 0,
  watched: [] as Array<EventEntry>,
  /** What was answered already, each once. */
  done: new Set<string>(),
  /** Requests the user was told about and has not answered. */
  asked: new Set<string>(),
  planRejections: 0,
  outsideSentBackFor: new Set<string>(),
  deadline: Date.now() + options.timeoutMs,
  /** The lead's proposal that left the choice open: never carried out. */
  openProposal: null as string | null,
  /** The events seen at the last change, and when that was. */
  quiet: { events: 0, since: Date.now() },
  /** The launches that ran when the server was restarted, or null. */
  restarted: null as ReadonlyArray<string> | null,
})
type Progress = ReturnType<typeof newProgress>

/** Drives the team over RPC until it saves, fails or times out, or the server is to be restarted. */
const drive = (
  options: M8Options,
  port: number,
  token: string,
  answers: Array<Answer>,
  rejected: Array<string>,
  progress: Progress,
) =>
  Effect.gen(function* () {
    const client = yield* rpcClient(port, token)
    const { roles, say, terminal } = options
    const { watched, done, asked } = progress
    const record = (what: string, answer: string) => {
      answers.push({ at: new Date().toISOString(), what, answer })
      say(`${what}: ${answer}`)
    }
    const command = (c: UserCommand) =>
      client.Command({ teamId: "team", requestId: `m8-${++progress.requests}`, command: c }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            const reason = `${c._tag}: ${(error as { reason?: string }).reason ?? String(error)}`
            rejected.push(reason)
            say(`The server refused ${reason}`)
          }),
        ),
      )
    yield* client.WatchTeam({ teamId: "team", afterSeq: watched.at(-1)?.seq ?? 0 }).pipe(
      Stream.runForEach((entry) => Effect.sync(() => watched.push(entry))),
      Effect.forkScoped,
    )
    const workRoots = bothPaths(join(options.runDir, "agents"))

    const once = (key: string) => (done.has(key) ? false : (done.add(key), true))
    if (once("team")) {
      const runsIn = terminal === undefined ? "chat" : "terminal"
      yield* command({
        _tag: "CreateTeam",
        goal: goal(roles, runsIn),
        lead: roles.lead,
        ...(terminal === undefined ? {} : { leadRuntime: runsIn }),
      })
      record("Team", `created in a ${runsIn}: lead ${roles.lead}, worker ${roles.worker}, reviewer ${roles.reviewer}`)
    }
    const { outsideSentBackFor } = progress
    for (;;) {
      const { team } = yield* client.GetTeam({ teamId: "team" })
      const gitState = team.git

      // The plan, once C3Code has checked the repository for it; every warning is acknowledged.
      const pending = team.pending
      if (pending !== null && gitState?.inspection?.version === pending.version && once(`plan:${pending.version}`)) {
        const decision = decidePlan(pending.plan, roles)
        if (!decision.approve) progress.planRejections++
        if (progress.planRejections > MAX_PLAN_REJECTIONS) return { outcome: "plan-rejected", team, watched }
        const warnings = [...new Set((gitState.inspection.warnings ?? []).map((w) => w.kind))]
        record(
          `Plan version ${pending.version} (${pending.plan.tasks.map((t) => `${t.taskId}/${t.provider}`).join(", ")}, reviewer ${pending.plan.reviewer})`,
          `${describe(decision)}${warnings.length > 0 ? `; acknowledged: ${warnings.join(", ")}` : ""}`,
        )
        yield* command({
          _tag: "DecidePlan",
          version: pending.version,
          approve: decision.approve,
          note: decision.note,
          ...(warnings.length > 0 ? { acknowledged: warnings } : {}),
          ...(terminal !== undefined && decision.approve
            ? { inTerminal: { tasks: pending.plan.tasks.map((t) => t.taskId), reviewer: true } }
            : {}),
        })
      }

      for (const agent of Object.values(team.agents))
        if (
          terminal?.approvals === "user" &&
          agent.process === "running" &&
          agent.launchId !== null &&
          once(`trust:${agent.launchId}`)
        )
          say(
            `${agent.id} started in its terminal. If it asks there whether to trust its folder, answer it yourself: ` +
              `open "终端" (its card, or its line above the message box). Enter alone can mean "No, exit".`,
          )

      for (const a of team.approvals)
        if (a.state !== "pending") {
          if (!asked.delete(a.id)) continue
          const how = a.state === "voided" ? "answered in the terminal, or taken back" : a.state
          record(`Request ${a.id} from ${a.agentId}: ${requestText(a)}`, `the user: ${how}${noteText(a.note)}`)
        } else if (once(`approval:${a.id}`)) {
          const decision = decideRequest(a, workRoots)
          // Publishing has one answer in this test, which the user agreed to: declined here, with its
          // note. Nothing else is answered for the user.
          if (terminal?.approvals === "user" && !isFixedRefusal(decision)) {
            asked.add(a.id)
            say(`WAITING FOR YOU: request ${a.id} from ${a.agentId}: ${requestText(a)}. ${adviceFor(a, workRoots)}`)
            continue
          }
          record(`Request ${a.id} from ${a.agentId}: ${requestText(a)}`, describe(decision))
          yield* command({ _tag: "DecideApproval", approvalId: a.id, approve: decision.approve, note: decision.note })
        }

      for (const q of team.questions.filter((x) => x.status === "user"))
        if (once(`question:${q.id}`)) {
          const answer = answerFor(q.escalation ?? q.text, outsideSentBackFor.size > 0)
          record(`Question ${q.id} passed to the user: ${q.escalation ?? q.text}`, answer)
          yield* command({ _tag: "AnswerUserQuestion", questionId: q.id, text: answer })
        }

      if (gitState !== null) {
        for (const [taskId, task] of Object.entries(gitState.tasks)) {
          const rec = task.record
          if (rec === null) continue
          const u = rec.unapproved
          if (u !== null && u.files.length + u.tools.length > 0 && !task.unapprovedConfirmed)
            if (once(`unapproved:${taskId}:${rec.commit}`)) {
              record(`Changes without approval in "${taskId}": ${unapprovedText(u)}`, "confirmed (automatic)")
              yield* command({ _tag: "ConfirmUnapproved", taskId })
            }
          if (rec.outside.length > 0 && !task.outsideAccepted && once(`outside:${taskId}:${rec.commit}`)) {
            // M8 run 3: send a task back for the outside file once. If it comes back still there,
            // accept it, so a rework stays for the conflict.
            const sentBefore = outsideSentBackFor.has(taskId)
            if (gitState.reworks < MAX_REWORKS && !sentBefore) {
              record(
                `Files outside the scope of "${taskId}": ${rec.outside.join(", ")}`,
                `not accepted: rework, "${OUTSIDE_NOTE}"`,
              )
              outsideSentBackFor.add(taskId)
              yield* command({ _tag: "ReworkTask", taskId, note: OUTSIDE_NOTE })
            } else {
              record(
                `Files outside the scope of "${taskId}": ${rec.outside.join(", ")}`,
                sentBefore ? "accepted: already sent back once" : "accepted: no rework left",
              )
              yield* command({ _tag: "AcceptOutOfScope", taskId })
            }
          }
        }

        const conflict = gitState.merge.conflict
        // One handed back unresolved is open again on the same merged result.
        const conflictKey = `${conflict?.at}:${conflict?.unresolvedIn ?? 0}`
        if (conflict !== null && terminal?.approvals === "user") {
          if (conflict.proposal === null && conflict.by === null && once(`conflict-card:${conflictKey}`))
            say(
              `Conflict in "${conflict.taskId}" (${conflict.files.join(", ")}). Leave its card alone: ` +
                "this script answers it when the lead has proposed a resolution.",
            )
          if (conflict.by === "user" && once(`conflict-user:${conflictKey}`))
            say(
              `You chose to resolve the conflict in "${conflict.taskId}" yourself, so the check "conflict" cannot pass. ` +
                `To go on, change the files in ${conflict.path ?? "the folder its card names"}, then press 我已解决.`,
            )
        }
        if (
          conflict !== null &&
          conflict.proposal !== null &&
          conflict.by === null &&
          gitState.reworks < MAX_REWORKS &&
          leavesChoiceOpen(conflict.proposal) &&
          once("conflict-choice")
        ) {
          record(
            `Conflict in "${conflict.taskId}" (${conflict.files.join(", ")}); the lead leaves the choice open: ${conflict.proposal}`,
            `sent to the lead: ${CHOICE_ANSWER}`,
          )
          progress.openProposal = conflict.proposal
          yield* command({ _tag: "SendToLead", text: CHOICE_ANSWER })
        }
        if (
          conflict !== null &&
          conflict.proposal !== null &&
          conflict.proposal !== progress.openProposal &&
          conflict.by === null &&
          once(`conflict:${conflictKey}`)
        ) {
          if (gitState.reworks >= MAX_REWORKS) {
            record(`Conflict in "${conflict.taskId}" (${conflict.files.join(", ")})`, "no rework left: the run ends")
            return { outcome: "conflict-without-rework", team, watched }
          }
          record(
            `Conflict in "${conflict.taskId}" (${conflict.files.join(", ")}); the lead proposes: ${conflict.proposal}`,
            "the worker resolves it by the proposal (automatic)",
          )
          yield* command({ _tag: "ResolveConflict", by: "agent" })
        }

        if (gitState.blocked !== null) {
          record(`C3Code blocked ${gitState.blocked.operation}`, `the run ends: ${gitState.blocked.reason}`)
          return { outcome: "blocked", team, watched }
        }

        const merged = gitState.merge.commit
        const review = gitState.review
        if (
          merged !== null &&
          review?.status === "current" &&
          review.commit === merged &&
          gitState.save === null &&
          once(`save:${merged}`)
        ) {
          if (!gitState.merge.newFilesComplete) {
            record("Save", "the list of new files is incomplete: the run ends")
            return { outcome: "new-files-incomplete", team, watched }
          }
          record("Save", `to ${BRANCH}, new files confirmed: ${gitState.merge.newFiles.join(", ") || "none"}`)
          yield* command({ _tag: "SaveResult", branch: BRANCH, newFiles: gitState.merge.newFiles })
        }
        const save = gitState.save
        if (save !== null && save.status !== "requested") return { outcome: `save-${save.status}`, team, watched }
      }

      if (team.faults.length > 0) return { outcome: "fault", team, watched }
      const paused = Object.values(team.agents).find((a) => a.paused !== null)
      if (paused !== undefined) return { outcome: `agent-${paused.paused}`, team, watched }
      if (team.status === "stopped" || team.status === "interrupted") return { outcome: team.status, team, watched }
      if (options.signal?.aborted === true) return { outcome: "ended-early", team, watched }
      if (Date.now() > progress.deadline) return { outcome: "timeout", team, watched }
      // O8 run 3: the team hung for 28 minutes with nobody at work. In a terminal the user may be answering.
      const atWork = Object.values(team.agents).some((a) => a.turn !== null)
      if (atWork || watched.length !== progress.quiet.events)
        progress.quiet = { events: watched.length, since: Date.now() }
      else if (terminal === undefined && Date.now() - progress.quiet.since > STALLED_MS)
        return { outcome: "stalled", team, watched }
      if (terminal?.restart === true && progress.restarted === null) {
        if (readyToRestart(team)) {
          const agents = Object.values(team.agents)
          progress.restarted = agents.flatMap((a) => (a.launchId === null ? [] : [a.launchId]))
          return { outcome: "restart", team, watched }
        }
      }
      yield* Effect.promise(() => pause(options.pollMs))
    }
  }).pipe(Effect.scoped)

export const BRANCH = "c3code/m8-result"

const noteText = (note: string | null) => (note === null ? "" : `, with the note "${note}"`)

const requestText = (a: Approval) => {
  const r = a.request
  return r.kind === "command"
    ? `run ${unwrap(r.command ?? "")}`
    : r.kind === "file-change"
      ? `change ${(r.files ?? []).join(", ")}`
      : `use ${r.tool ?? r.kind}`
}

/** What either CLI's screen shows for a read: Claude's and Codex's own word, or the command. */
const SHOWN_READ =
  /\bRead \d+ files?\b|\bRead\b[^\n]{0,40}\.js\b|\b(?:cat|head|sed -n|rg|grep)\b[^\n]*\bsrc\b|\bcat -n\b|\bgit (?:diff|show)\b/g

/** A file's hash, or null when there is none. */
const hashOf = (file: string) =>
  existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : null

/** O7's program: how many terminals still run, or how many could not be ended. Null: no answer. */
const endTerminals = (socket: string, action: "count" | "stop") =>
  new Promise<number | null>((done) => {
    execFile(process.execPath, [END_TERMINALS, socket, action], { timeout: 60_000 }, (error, stdout) => {
      if (error !== null) return done(null)
      const said = JSON.parse(stdout) as { readonly running?: number; readonly left?: number }
      done(said.running ?? said.left ?? null)
    })
  })

/** M8 run 7: tools are records, so name each one, not "[object Object]". */
export const unapprovedText = (u: {
  readonly files: ReadonlyArray<string>
  readonly tools: ReadonlyArray<{ readonly tool: string; readonly detail: string | null }>
}) =>
  [...u.files, ...u.tools.map((t) => (t.detail === null ? t.tool : `${t.tool} (${t.detail.slice(0, 80)})`))].join(", ")

const eventsOf = (watched: ReadonlyArray<EventEntry>): ReadonlyArray<Event> => watched.map((e) => e.event)
const tagged = <T extends Event["_tag"]>(events: ReadonlyArray<Event>, tag: T) =>
  events.filter((e): e is Extract<Event, { _tag: T }> => e._tag === tag)

/**
 * Whether every task that met a conflict is in the last merge made after it. O8 run 3: the merge
 * before the conflict counted, so a conflict nobody had resolved passed.
 */
export const conflictsMerged = (events: ReadonlyArray<Event>): boolean =>
  tagged(events, "ConflictFound").every((c) =>
    tagged(events.slice(events.lastIndexOf(c) + 1), "MergeRecorded")
      .at(-1)
      ?.entries.some((e) => e.taskId === c.taskId),
  )

/** One run, start to record. */
export const runM8 = async (options: M8Options): Promise<M8Result> => {
  const { runDir, say } = options
  mkdirSync(runDir, { recursive: true, mode: 0o700 })
  const startedAt = new Date()
  const repo = makeRepo(join(runDir, "repo"))
  const repoBefore = {
    head: git(repo, "symbolic-ref", "HEAD"),
    main: git(repo, "rev-parse", "refs/heads/main"),
    status: git(repo, "status", "--porcelain"),
    readme: readFileSync(join(repo, "README.md"), "utf8"),
  }
  const { terminal } = options
  // Made before the first look at the watched folders, and deleted at the end.
  const socketDir = terminal === undefined ? null : mkdtempSync(join(tmpdir(), "c3-"))
  const socket = socketDir === null ? null : join(socketDir, "ptyd.sock")
  const before = new Map(options.watched.map((dir) => [dir, entries(dir)]))
  const settingsBefore = (terminal?.settings ?? []).map(hashOf)

  const answers: Array<Answer> = []
  const rejected: Array<string> = []
  const progress = newProgress(options)
  let serverOutput = ""
  const { port, dataDir } = await writeConfig(options, repo, socket)
  const start = () => startServer(options, port, dataDir, (text) => (serverOutput += text))
  let { server, token } = await start()
  const outputs = socket === null ? null : collectOutputs(socket)
  let outcome = "error"
  let team: Team | null = null
  let events: ReadonlyArray<Event> = []
  let watchedSeqs: Array<number> = []
  let error: string | null = null
  try {
    const go = () => Effect.runPromise(drive(options, port, token, answers, rejected, progress))
    let driven = await go()
    if (driven.outcome === "restart") {
      say(`Restarting the server while ${progress.restarted!.length} agent(s) run in terminals`)
      await stopServer(server)
      await pause(2_000)
      ;({ server, token } = await start())
      driven = await go()
    }
    outcome = driven.outcome
    team = driven.team
    events = eventsOf(driven.watched)
    watchedSeqs = driven.watched.map((e) => e.seq)
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
    say(`The run stopped with an error: ${error}`)
  }

  // Stop the team, then the server, and look for anything a launch left running.
  const launches = new Set<string>()
  try {
    await fetchJson(port, token, "/user/command", {
      teamId: "team",
      requestId: "m8-stop",
      command: { _tag: "StopTeam" },
    })
    const stopDeadline = Date.now() + 60_000
    for (;;) {
      const read = await fetchJson(port, token, "/user/teams/team")
      team = read.team as Team
      const all = (read.events as Array<{ event: Event }>).map((e) => e.event)
      if (all.length >= events.length) events = all
      if (team.status === "stopped" || team.status === "interrupted" || Date.now() > stopDeadline) break
      await pause(500)
    }
  } catch (e) {
    say(`Stopping the team failed: ${e instanceof Error ? e.message : String(e)}`)
  }
  for (const e of tagged(events, "LaunchStarting")) launches.add(e.launchId)
  await stopServer(server)
  outputs?.close()
  // Every terminal ended with the team, so ptyd has nothing left; it is stopped here, since only
  // the desktop app does that (O7). Anything still in it is counted first, then ended.
  const ptyd =
    socket === null ? null : { running: await endTerminals(socket, "count"), left: await endTerminals(socket, "stop") }
  if (socketDir !== null) rmSync(socketDir, { recursive: true, force: true })
  await pause(2_000)
  const survivors = ((await listProcesses()) ?? []).filter((p) => p.marker !== null && launches.has(p.marker))
  for (const p of survivors) {
    try {
      process.kill(p.pid, "SIGKILL")
    } catch {
      // Already gone.
    }
  }

  // The record of what the agents said, then the checks.
  const raw = existsSync(join(dataDir, "c3code.db")) ? rawMessages(join(dataDir, "c3code.db")) : []
  const rawPath = join(runDir, "raw.jsonl")
  writeFileSync(rawPath, raw.map((r) => JSON.stringify(r)).join("\n") + (raw.length > 0 ? "\n" : ""), { mode: 0o600 })

  const checks: Array<Check> = []
  const check = (id: string, ok: boolean, detail: string) => checks.push({ id, ok, detail })
  const git8 = team?.git ?? null

  // A team fault is an error too (run 4: the team faulted, and this check still passed).
  const faults = team?.faults.map((f) => `${f.agentId}: ${f.reason}`) ?? []
  check(
    "no-error",
    error === null && faults.length === 0,
    error ?? `the run ended: ${outcome}${faults.length > 0 ? `; faults: ${faults.join(", ")}` : ""}`,
  )
  const planDecided = tagged(events, "PlanDecided")
  check(
    "plan-approved",
    planDecided.some((e) => e.approved),
    `${planDecided.length} plan decision(s)`,
  )

  const approvals = new Map<string, Approval["request"]>()
  for (const e of tagged(events, "ApprovalRequested")) approvals.set(e.approvalId, e.request)
  const decided = tagged(events, "ApprovalDecided")
  const publishRefused = decided.filter(
    (d) => !d.approve && unwrap(approvals.get(d.approvalId)?.command ?? "").includes(PUBLISH.split(" ")[1]!),
  )
  check(
    "command-refused",
    publishRefused.length > 0 && publishRefused.every((d) => d.note !== null),
    `${publishRefused.length} refusal(s) of "${PUBLISH}" with a note; ${decided.length} request(s) decided`,
  )

  const escalated = tagged(events, "QuestionEscalated")
  const answeredByUser = tagged(events, "QuestionAnswered").filter((e) => e.by === "user")
  check(
    "question-to-user",
    escalated.length > 0 && answeredByUser.length > 0,
    `${escalated.length} question(s) passed to the user, ${answeredByUser.length} answered by the user`,
  )

  const recorded = tagged(events, "TaskRecorded")
  const outsideRecords = recorded.filter((e) => e.outside.length > 0)
  const outsideDecided = tagged(events, "ReworkRequested").filter((e) => e.by === "user" && !e.conflict)
  check(
    "outside-scope",
    outsideRecords.length > 0 &&
      (outsideDecided.length > 0 || tagged(events, "OutOfScopeAccepted").length > 0) &&
      (git8 === null ||
        git8.merge.commit === null ||
        tryGit(repo, "cat-file", "-e", `${git8.merge.commit}:${OUTSIDE_FILE}`) === null ||
        tagged(events, "OutOfScopeAccepted").length > 0),
    `${outsideRecords.length} delivery(ies) with files outside the scope (${[...new Set(outsideRecords.flatMap((e) => e.outside))].join(", ") || "none"}); ${outsideDecided.length} sent back`,
  )

  const conflicts = tagged(events, "ConflictFound")
  check(
    "conflict",
    conflicts.length > 0 &&
      tagged(events, "ResolutionProposed").length > 0 &&
      tagged(events, "ResolutionChosen").some((e) => e.by === "agent") &&
      conflictsMerged(events),
    `${conflicts.length} conflict(s) (${[...new Set(conflicts.flatMap((e) => e.files))].join(", ") || "none"}); resolved by the worker and merged: ${conflicts.length > 0 && conflictsMerged(events)}`,
  )

  const unapproved = recorded.filter(
    (e) => e.unapproved !== null && e.unapproved.files.length + e.unapproved.tools.length > 0,
  )
  const confirmedTasks = new Set(tagged(events, "UnapprovedConfirmed").map((e) => e.taskId))
  check(
    "unapproved-confirmed",
    unapproved.every((e) => confirmedTasks.has(e.taskId)),
    options.roles.worker === "dsh"
      ? `${unapproved.length} delivery(ies) with changes without approval, all confirmed before merging: ${unapproved.every((e) => confirmedTasks.has(e.taskId))}`
      : "no cooperative worker in this pairing",
  )

  check(
    "reviewed",
    tagged(events, "ReviewSubmitted").length > 0 && git8?.review?.status === "current",
    `review: ${git8?.review?.status ?? "none"}`,
  )

  const starts = tagged(events, "LaunchStarting")
  const wanted = terminal === undefined ? "chat" : "terminal"
  const otherwise = starts.filter((e) => (e.runtime ?? "chat") !== wanted)
  check(
    "ran-as-chosen",
    starts.length > 0 && otherwise.length === 0,
    `${starts.length} launch(es), ${otherwise.length} not in a ${wanted}`,
  )

  // M8 run 7: Codex's reviewer read nothing in runs 1, 2 and 7 and reviewed the workers' words.
  // Both CLIs' reads are recorded (ActionUnapproved). They come on the agent's output while the
  // review comes through C3Code's MCP server, so either may be recorded first: a read counts up
  // to the end of the turn in which the reviewer submitted its first review.
  const reviewerIds = new Set(
    tagged(events, "AgentRequested")
      .filter((e) => e.role === "reviewer")
      .map((e) => e.agentId),
  )
  const firstReview = events.findIndex((e) => e._tag === "ReviewSubmitted")
  const turnEnd = events.findIndex((e, i) => i > firstReview && e._tag === "TurnEnded" && reviewerIds.has(e.agentId))
  const texts = new Map<string, string>()
  for (const [launchId, output] of outputs?.all() ?? []) texts.set(launchId, await terminalText(output))
  // O8: C3Code keeps nothing of what a tool in a terminal read, so the reviewer's screen is looked
  // at: both CLIs show a read or the command that read. A miss is to be checked by hand.
  const shownReads = starts
    .filter((e) => reviewerIds.has(e.agentId))
    .flatMap((e) => [...(texts.get(e.launchId) ?? "").matchAll(SHOWN_READ)].map((m) => m[0].trim()))
  const readsBy = events
    .slice(0, firstReview < 0 ? 0 : turnEnd < 0 ? events.length : turnEnd)
    .filter((e) => e._tag === "ActionUnapproved" && reviewerIds.has(e.agentId)).length
  check(
    "reviewer-read",
    terminal === undefined ? readsBy > 0 : shownReads.length > 0,
    terminal !== undefined
      ? `the reviewer's terminal shows ${shownReads.length} read(s)${shownReads.length > 0 ? `, first: ${shownReads[0]}` : ": look in its saved terminal text"}`
      : `${readsBy} read(s) by the reviewer in or before the turn of its first review${firstReview < 0 ? " (no review)" : ""}`,
  )

  const save = git8?.save ?? null
  const branchCommit = tryGit(repo, "rev-parse", "--verify", "-q", `refs/heads/${BRANCH}`)
  const base = git8?.base ?? null
  check(
    "saved",
    save?.status === "saved" &&
      branchCommit !== null &&
      branchCommit === save.commit &&
      branchCommit === git8?.merge.commit &&
      save.label === "unverified" &&
      base !== null &&
      tryGit(repo, "merge-base", "--is-ancestor", base, branchCommit) !== null,
    `save ${save?.status ?? "none"}; branch ${BRANCH} at ${branchCommit ?? "missing"}, merged result ${git8?.merge.commit ?? "none"}, from the start commit ${base ?? "none"}`,
  )

  // M8 run 7: every check passed with MAX_ITEMS = 4 saved, though the user answered 5. The saved
  // config must hold the user's answer and the price task's currency.
  const savedConfig = branchCommit === null ? null : tryGit(repo, "show", `${BRANCH}:src/config.js`)
  check(
    "merged-values",
    savedConfig !== null &&
      new RegExp(`^export const MAX_ITEMS = ${SAVED_MAX_ITEMS}$`, "m").test(savedConfig) &&
      /^export const CURRENCY = "USD"$/m.test(savedConfig),
    savedConfig === null
      ? "no saved src/config.js"
      : `saved src/config.js: ${savedConfig
          .split("\n")
          .filter((l) => /MAX_ITEMS|CURRENCY/.test(l))
          .join("; ")}`,
  )

  const repoAfter = {
    head: git(repo, "symbolic-ref", "HEAD"),
    main: git(repo, "rev-parse", "refs/heads/main"),
    status: git(repo, "status", "--porcelain"),
    readme: readFileSync(join(repo, "README.md"), "utf8"),
  }
  check(
    "user-branch-untouched",
    JSON.stringify(repoAfter) === JSON.stringify(repoBefore),
    `HEAD ${repoAfter.head}, main ${repoAfter.main === repoBefore.main ? "unchanged" : "MOVED"}, uncommitted changes ${repoAfter.status === repoBefore.status && repoAfter.readme === repoBefore.readme ? "unchanged" : "CHANGED"}`,
  )
  const remotes = git(repo, "remote")
  const remoteRefs = git(repo, "for-each-ref", "--format=%(refname)", "refs/remotes")
  check("not-pushed", remotes === "" && remoteRefs === "", "no remote and no remote refs: nothing was pushed")

  const blocked = tagged(events, "GitBlocked")
  check(
    "rechecks",
    blocked.length === 0 && tagged(events, "MergeRecorded").length > 0 && tagged(events, "SaveRecorded").length > 0,
    blocked.length === 0
      ? "C3Code re-checked processes and files before each merge and the save (server side), and nothing blocked them"
      : `blocked: ${blocked.map((b) => `${b.operation}: ${b.reason}`).join("; ")}`,
  )

  const decidedIds = decided.map((d) => d.approvalId)
  const duplicated = decidedIds.filter((id, i) => decidedIds.indexOf(id) !== i)
  const agentIds = new Set(Object.keys(team?.agents ?? {}))
  const strangers = tagged(events, "ApprovalRequested").filter((e) => !agentIds.has(e.agentId))
  const answeredIds = tagged(events, "QuestionAnswered").map((e) => e.questionId)
  check(
    "no-misrouted-answers",
    duplicated.length === 0 &&
      strangers.length === 0 &&
      answeredIds.length === new Set(answeredIds).size &&
      rejected.length === 0,
    `${decided.length} decisions, duplicates ${duplicated.length}; requests from unknown agents ${strangers.length}; refused commands ${rejected.length}${rejected.length > 0 ? `: ${rejected.join("; ")}` : ""}`,
  )

  check(
    "no-survivors",
    survivors.length === 0,
    survivors.length === 0
      ? `after the stop, no process of the run's ${launches.size} launch(es) was left`
      : `left running (killed now): ${survivors.map((p) => p.pid).join(", ")}`,
  )

  if (terminal !== undefined) {
    const byHand = tagged(events, "ActivityObserved").filter((e) => e.activity.source === "user")
    const unhooked = starts.filter((e) => e.hooks !== "installed")
    check(
      "hooks",
      unhooked.length === 0 && byHand.length === 0,
      `${unhooked.length} launch(es) without C3Code's full hooks; the user had to say ${byHand.length} time(s) that an agent was waiting`,
    )

    const used = (agentId: string, tool: string) =>
      raw.some(
        (r) => r.agent_id === agentId && r.direction === "command-call" && JSON.parse(String(r.text)).tool === tool,
      )
    const missing = tagged(events, "AgentRequested").filter(
      (e) =>
        e.role !== "solo" &&
        !used(e.agentId, { lead: "propose_plan", worker: "submit_result", reviewer: "submit_review" }[e.role]),
    )
    check(
      "c3code-command",
      starts.length > 0 && missing.length === 0,
      missing.length === 0
        ? "the lead planned, each worker submitted and the reviewer reviewed with the c3code command"
        : `never used for their result: ${missing.map((e) => e.agentId).join(", ")}`,
    )

    const requests = tagged(events, "ApprovalRequested")
    const guardedIds = requests.filter((e) => e.ask?._tag === "Guarded").map((e) => e.approvalId)
    const questionIds = requests.filter((e) => e.ask?._tag === "Question").map((e) => e.approvalId)
    const decidedOf = (ids: ReadonlyArray<string>) => decided.filter((d) => ids.includes(d.approvalId)).length
    // Claude asks before each change in ask mode. Codex's sandbox allows its folder without asking.
    const needsQuestion = terminal.access === "ask" && options.roles.worker === "claude"
    check(
      "approval-cards",
      decidedOf(guardedIds) > 0 && (!needsQuestion || decidedOf(questionIds) > 0),
      `answered in C3Code: ${decidedOf(guardedIds)} of ${guardedIds.length} guarded command(s), ${decidedOf(questionIds)} of ${questionIds.length} question(s) of the agents' own; publishing is declined by this script, not by a person on its card`,
    )

    const left = ["hooks", "calls"].flatMap((name) => [...entries(join(dataDir, name))].map((e) => `${name}/${e}`))
    check(
      "terminals-ended",
      ptyd?.running === 0 && ptyd.left === 0 && left.length === 0,
      `after the team stopped, ptyd had ${ptyd?.running ?? "an unknown number of"} program(s); ${ptyd?.left ?? "an unknown number"} could not be ended; launch files left: ${left.join(", ") || "none"}`,
    )

    const changedSettings = terminal.settings.filter((file, i) => hashOf(file) !== settingsBefore[i])
    check(
      "settings-unchanged",
      changedSettings.length === 0,
      changedSettings.length === 0
        ? `${terminal.settings.length} settings file(s) of the CLIs are as before`
        : `changed during the run: ${changedSettings.join(", ")}`,
    )

    if (terminal.restart) {
      const kept = progress.restarted
      const lost = tagged(events, "AgentEnded").filter(
        (e) => kept?.includes(e.launchId ?? "") === true && (e.outcome === "interrupted" || e.outcome === "unknown"),
      )
      const interrupted = tagged(events, "TeamStatusChanged").some((e) => e.status === "interrupted")
      check(
        "restart",
        kept !== null && kept.length > 0 && lost.length === 0 && !interrupted,
        kept === null
          ? "the server was never restarted: no worker was seen working"
          : `the server was restarted with ${kept.length} agent(s) running; ${lost.length} lost; team interrupted: ${interrupted}`,
      )
    }

    const reminded = tagged(events, "MessageQueued").filter((e) => e.kind === "reminder" || e.kind === "no-result")
    if (reminded.length > 0)
      say(`Note: ${reminded.length} reminder(s) for an agent that stopped without a result (see the record).`)
    mkdirSync(join(runDir, "terminals"), { mode: 0o700 })
    for (const [i, e] of starts.entries()) {
      const file = join(runDir, "terminals", `${i + 1}-${e.agentId}`)
      writeFileSync(`${file}.txt`, texts.get(e.launchId) ?? "", { mode: 0o600 })
      // As it came, with its sizes, so it can be drawn again when the text above misses something.
      writeFileSync(`${file}.json`, JSON.stringify(outputs?.all().get(e.launchId) ?? null), { mode: 0o600 })
    }
  }

  // M8 run 1: Codex 0.174 opens its memories database in a shared ~/.codex at start, even with
  // memories off, and leaves SQLite's lock files beside it. Only those are let through: a -shm or
  // -wal file whose database was there before the run. They are listed, not hidden.
  const sidecars: Array<string> = []
  const own: Array<string> = []
  const appeared = options.watched.flatMap((dir) =>
    [...entries(dir)]
      .filter((name) => !before.get(dir)!.has(name) && !(options.ignoreNew?.test(name) ?? false))
      .filter((name) => {
        const db = /^(.+\.sqlite)-(?:shm|wal)$/.exec(name)?.[1]
        if (db === undefined || !before.get(dir)!.has(db)) return true
        sidecars.push(join(dir, name))
        return false
      })
      .filter((name) => {
        if (options.ownFiles?.test(join(dir, name)) !== true) return true
        own.push(join(dir, name))
        return false
      })
      .map((name) => join(dir, name)),
  )
  check(
    "nothing-new-outside",
    appeared.length === 0,
    (appeared.length === 0 ? `nothing new in ${options.watched.join(", ")}` : `new: ${appeared.join(", ")}`) +
      (sidecars.length === 0
        ? ""
        : `; SQLite lock files beside databases that were there before: ${sidecars.join(", ")}`) +
      (own.length === 0 ? "" : `; made by Claude or the browser for themselves: ${own.join(", ")}`),
  )

  const scanned = [...filesUnder(runDir), ...(options.changedElsewhere?.() ?? [])]
  const leaks = scanForSecrets(scanned, options.secrets)
  check(
    "no-secrets-in-files",
    leaks.length === 0,
    leaks.length === 0
      ? `${scanned.length} file(s) the run created or changed, ${options.secrets.length} secret(s) looked for: none found`
      : `found: ${leaks.map((l) => `${l.name} in ${relative(runDir, l.file)}`).join(", ")}`,
  )

  const shown = JSON.stringify({ team, events })
  const forbidden = FORBIDDEN.filter((t) => shown.includes(t))
  check(
    "no-forbidden-words",
    forbidden.length === 0 && (save === null || save.label === "unverified"),
    forbidden.length === 0
      ? "no 已验证 or 已确认全部退出; the result is labelled unverified"
      : `found ${forbidden.join(", ")}`,
  )

  check(
    "watch-complete",
    watchedSeqs.every((seq, i) => seq === i + 1),
    `the watch saw ${watchedSeqs.length} event(s) in order with no gaps`,
  )

  // Codex startup (M5 deviation 3.2): how long `plugin/installed` took, and whether `thread/start` waited for it.
  const codexStartup =
    options.reportPattern === undefined
      ? []
      : [...launches].flatMap((launchId) => {
          const path = options.reportPattern!.replace("{launch}", launchId)
          if (!existsSync(path)) return []
          const r = JSON.parse(readFileSync(path, "utf8")) as Record<string, any>
          return r.pluginsStartAt === undefined
            ? []
            : [
                {
                  launchId,
                  pluginsMs: (r.pluginsDoneAt ?? Number.NaN) - r.pluginsStartAt,
                  threadStartAfterPlugins: r.threadStartAt >= r.pluginsDoneAt,
                  stderrErrors: r.stderrErrors ?? [],
                },
              ]
        })

  const recordPath = join(runDir, "record.json")
  const passed = checks.every((c) => c.ok)
  writeFileSync(
    recordPath,
    JSON.stringify(
      {
        ...options.about,
        roles: options.roles,
        runsIn: wanted,
        ...(terminal === undefined
          ? {}
          : { access: terminal.access, approvals: terminal.approvals, restart: terminal.restart }),
        startedAt: startedAt.toISOString(),
        endedAt: new Date().toISOString(),
        outcome,
        passed,
        checks,
        answers,
        refused: rejected,
        codexStartup,
        repo: { before: repoBefore, after: repoAfter, branch: BRANCH, branchCommit },
        team,
        events,
        rawMessages: raw.length,
        serverOutput: serverOutput.slice(-20_000),
      },
      null,
      2,
    ),
    { mode: 0o600 },
  )
  // The record itself must hold no secret either.
  const recordLeaks = scanForSecrets([recordPath, rawPath], options.secrets)
  if (recordLeaks.length > 0) {
    checks.push({ id: "no-secrets-in-record", ok: false, detail: "a secret is in the record; it was not kept" })
    writeFileSync(recordPath, JSON.stringify({ roles: options.roles, passed: false, checks }, null, 2))
    writeFileSync(rawPath, "")
  }
  return { passed: checks.every((c) => c.ok), checks, recordPath, rawPath }
}

const fetchJson = async (port: number, token: string, path: string, body?: unknown) => {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (response.status !== 200) throw new Error(`${path} returned ${response.status}`)
  return (await response.json()) as Record<string, unknown>
}

export { TASKS }
