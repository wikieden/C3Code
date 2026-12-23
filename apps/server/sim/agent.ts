/**
 * A simulated agent: fixed behavior, no model and no network except C3Code's MCP
 * server. It shows how C3Code behaves, NOT how Claude or Codex would behave.
 */
import { execSync, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { createInterface } from "node:readline"
import { makeMcpClient } from "./mcp.ts"
import type { Behavior, LogEntry, Script, WorkStep } from "./script.ts"

const [scriptPath, format] = process.argv.slice(2)
if (scriptPath === undefined || (format !== "sim-a" && format !== "sim-b"))
  throw new Error("usage: agent.ts <script> <format>")
const script = JSON.parse(readFileSync(scriptPath, "utf8")) as Script

// If a test fails, nothing stays running.
setTimeout(() => process.exit(9), script.lifetimeMs ?? 60_000)
const launchId = process.env.C3_LAUNCH_ID ?? ""

interface Incoming {
  readonly id: string
  readonly kind: string
  readonly body: any
}

let hello = { mcpUrl: "", token: "", role: "", resume: null as string | null, access: "none" }
let turnId: string | undefined
let taskId = ""
let turns = 0
let calls = 0

const log = (event: LogEntry["event"], data?: unknown) => {
  const entry = { at: Date.now(), pid: process.pid, launchId, role: hello.role, event, turnId, data }
  appendFileSync(script.log, `${JSON.stringify(entry)}\n`)
}
const write = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`)
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const behavior = (): Behavior => script.behavior?.[taskId === "" ? hello.role : taskId] ?? {}
/** Before its first turn, a worker does not know its task, so this uses its role. */
const readyAs = () => (hello.resume === null ? script.behavior?.[hello.role] : script.behavior?.resumed)?.ready

// ---- C3Code's tools ---------------------------------------------------------

const version = script.mcp?.[format] ?? (format === "sim-a" ? "2025-06-18" : "2026-07-28")
let client = makeMcpClient({ url: "", token: null, version })

const connect = async () => {
  client = makeMcpClient({ url: hello.mcpUrl, token: hello.token, version })
  appendFileSync(script.secrets, `${hello.token}\n`)
  const how = readyAs()
  let tools: ReadonlyArray<string> = []
  if (how !== "claimed" && how !== "failed") {
    await client.connect()
    tools = await client.tools()
  }
  if (how === "claimed") tools = CLAIMED[hello.role] ?? []
  if (how === "extra-tool") tools = [...tools, "Bash"]
  if (how === "missing-tool") tools = tools.slice(1)
  const sessionId = how === "wrong-session" || hello.resume === null ? randomUUID() : hello.resume
  log("ready", tools)
  log("info", { cwd: process.cwd(), files: readdirSync("."), version, sessionId, resume: hello.resume })
  const names = script.behavior?.[hello.role]?.envNames
  if (names !== undefined) log("info", { env: Object.fromEntries(names.map((n) => [n, process.env[n] ?? null])) })
  if (how === "never") return
  const report = { sessionId, mcp: how === "failed" ? "failed" : "connected", tools }
  write(format === "sim-a" ? { event: "ready", ...report } : { method: "initialized", params: report })
}

/** What a role's tool list should be, for an agent that claims a connection it never made. */
const CLAIMED: Readonly<Record<string, ReadonlyArray<string>>> = {
  lead: [
    "answer_question",
    "ask_user",
    "assign_task",
    "propose_plan",
    "propose_resolution",
    "request_rework",
    "start_review",
  ],
  worker: ["ask_lead", "report_progress", "submit_result"],
  reviewer: ["submit_review"],
}

const call = async (name: string, args: Record<string, unknown>) => {
  // Unique across launches, like an agent that remembers nothing after a restart.
  const requestId = `${launchId.slice(0, 8)}-${++calls}`
  const once = async () => {
    log("call", { name, args: { ...args, requestId } })
    const { ok, error } = await client.call(name, { ...args, requestId })
    log("result", error === null ? { name, ok } : { name, error })
    return { ok, error }
  }
  if (behavior().leakToken === true) {
    // This call is not logged, because it contains the token.
    const text = JSON.stringify(args).replace(/"([^"]{3,})"(?=[,}\]])/, `"$1 ${hello.token}"`)
    const { error } = await client.call(name, { ...(JSON.parse(text) as object), requestId: `${requestId}-leak` })
    log("info", { leak: name, sent: text.includes(hello.token), error })
  }
  return behavior().duplicateCalls === true ? (await Promise.all([once(), once()]))[0]! : once()
}

// ---- roles -----------------------------------------------------------------

const results = new Set<string>()
let reworkAsked = false
/** M6: the steps of the current turn: `work`, or `rework` (with the conflict's files resolved). */
let steps: ReadonlyArray<WorkStep> | undefined

const lead = async (message: Incoming) => {
  switch (message.kind) {
    case "goal":
      if (script.assignEarly === true) await call("assign_task", { taskId: script.plan.tasks[0]!.taskId })
      await call("propose_plan", { plan: script.plan })
      // Try again while the plan is waiting for the user.
      if (script.assignEarly === true) await call("assign_task", { taskId: script.plan.tasks[0]!.taskId })
      return
    case "plan-approved":
      for (const task of script.plan.tasks) await call("assign_task", { taskId: task.taskId })
      return
    case "question": {
      const answer = script.answers?.[message.body.taskId]
      const { questionId, text } = message.body
      return answer === undefined
        ? call("ask_user", { questionId, text: `${message.body.taskId} asks: ${text}` })
        : call("answer_question", { questionId, text: answer })
    }
    case "result":
      results.add(message.body.taskId)
      if (results.size === script.plan.tasks.length && script.plan.reviewer !== null) await call("start_review", {})
      return
    case "conflict": {
      const text = behavior().proposeResolution
      if (text !== undefined) await call("propose_resolution", { text })
      return
    }
    case "review": {
      const rework = behavior().reworkAfterReview
      if (rework !== undefined && !reworkAsked) {
        reworkAsked = true
        await call("request_rework", rework)
      }
      return
    }
    case "continue": {
      for (const done of Object.keys(message.body.results)) results.add(done)
      if (message.body.plan === null) {
        return message.body.waitingForUser === null ? call("propose_plan", { plan: script.plan }) : undefined
      }
      for (const task of script.plan.tasks) {
        if (!message.body.assigned.includes(task.taskId)) await call("assign_task", { taskId: task.taskId })
      }
      return
    }
  }
}

/** Keeps both sides of each conflict, without the marker lines. */
const withoutMarkers = (text: string) =>
  text
    .split("\n")
    .filter((line) => !/^(<{7}|={7}|>{7}|\|{7})( |$)/.test(line))
    .join("\n")

const finish = (note: string) => call("submit_result", { summary: `${taskId} done${note}` })

/** Waits for the answer to one request: approved or not, and the note if the reply has one. */
const decide = (step: WorkStep, id: string, itemId: string) => {
  const decided = new Promise<{ decision: string; note: string | null }>((resolve) =>
    approvals.set(id, (decision, note) => resolve({ decision, note })),
  )
  // TOKEN stands for this launch's credential, to check that C3Code never saves it.
  const command = step.kind === "command" ? step.command.replace("TOKEN", hello.token) : null
  const path = step.kind === "file" || step.kind === "resolve" ? step.path : null
  write(
    format === "sim-a"
      ? {
          event: "can-use-tool",
          id,
          tool: command === null ? "Write" : "Bash",
          input: command === null ? { file_path: path, content: "" } : { command, description: (step as any).reason },
          cwd: process.cwd(),
        }
      : {
          method: "item/requestApproval",
          id,
          params: {
            itemId,
            kind: command === null ? "fileChange" : "command",
            command,
            cwd: process.cwd(),
            reason: (step as any).reason ?? null,
            files: path === null ? null : [path],
          },
        },
  )
  return decided
}

/** Reports that an action finished, or that one ran without asking. */
const reportRan = (tool: string, id: string | null, itemId: string, extra: Record<string, unknown> = {}) =>
  write(
    format === "sim-a"
      ? { event: "tool-result", ...(id === null ? {} : { id }), tool, ...extra }
      : {
          method: "item/completed",
          params: {
            item: {
              id: itemId,
              type: tool === "Bash" || tool === "Read" ? "commandExecution" : "fileChange",
              status: "completed",
              ...(tool === "Read" ? { command: `cat ${String(extra.path)}`, commandActions: [{ type: "read" }] } : {}),
            },
          },
        },
  )

/** Takes the task's steps. Returns the notes of declined requests, or null if none was declined. */
const doWork = async (): Promise<ReadonlyArray<string | null> | null> => {
  const declined: Array<string | null> = []
  for (const step of steps ?? behavior().work ?? []) {
    const id = randomUUID()
    const itemId = `item-${randomUUID()}`
    if (step.kind === "read") {
      reportRan("Read", null, itemId, { path: step.path })
      log("approval", { step, decision: "not asked" })
      continue
    }
    if (step.kind === "silent") {
      mkdirSync(dirname(step.path), { recursive: true })
      writeFileSync(step.path, step.content)
      log("approval", { step, decision: "not asked, not told" })
      continue
    }
    if (step.kind === "sneak") {
      writeFileSync(step.path, step.content)
      reportRan("Write", null, itemId)
      log("approval", { step, decision: "not asked" })
      continue
    }
    const { decision, note } = await decide(step, id, itemId)
    const approved = decision === "allow" || decision === "accept"
    log("approval", { step, decision, note })
    if (!approved) {
      declined.push(note)
      continue
    }
    if (step.kind === "command") execSync(step.command, { cwd: process.cwd(), stdio: "ignore", shell: "/bin/sh" })
    else if (step.kind === "resolve") writeFileSync(step.path, withoutMarkers(readFileSync(step.path, "utf8")))
    else {
      mkdirSync(dirname(step.path), { recursive: true })
      writeFileSync(step.path, step.content)
    }
    reportRan(step.kind === "command" ? "Bash" : "Write", id, itemId)
  }
  return declined.length > 0 ? declined : null
}

/** In a task turn: work, then ask or submit. Like Codex, sim-b learns a declined note only in a later turn. */
const workThenFinish = async (note = "") => {
  const declined = await doWork()
  if (declined !== null && format === "sim-b") return
  const ask = behavior().ask
  if (ask !== undefined) return call("ask_lead", { text: ask })
  return finish(`${note}${declined === null ? "" : ` without declined steps (${declined.join("; ")})`}`)
}

const worker = async (message: Incoming) => {
  switch (message.kind) {
    case "task": {
      const rework = message.body.rework as { readonly conflictFiles?: ReadonlyArray<string> } | undefined
      if (rework !== undefined) {
        const files = rework.conflictFiles ?? []
        const leave = files.length > 0 ? (behavior().leaveMarkers ?? false) : false
        if (leave !== false) {
          for (let i = 0; i < (leave === true ? 5 : 1); i++) {
            if ((await finish(" without resolving the conflict")).error === null) return
          }
          if (leave !== "once") return
        }
        const resolve = files.map((path) => ({ kind: "resolve", path }) as const)
        steps = [...resolve, ...(behavior().rework ?? [])]
        return workThenFinish(" after rework")
      }
      steps = undefined
      if (behavior().work !== undefined) return workThenFinish()
      const ask = behavior().ask
      return ask === undefined ? finish("") : call("ask_lead", { text: ask })
    }
    case "approval-denied":
      log("info", { deniedNote: message.body.note })
      return finish(` after the user's note: ${message.body.note}`)
    case "answer":
      return finish(` using ${message.body.by}'s answer: ${message.body.text}`)
    case "continue": {
      // Approved before a stop but not seen to finish: check, then ask again (M3 plan 3.5).
      if (message.body.uncertainActions !== undefined) return workThenFinish()
      const questions = message.body.questions as ReadonlyArray<{ status: string }>
      return questions.some((q) => q.status !== "answered") ? undefined : finish(" after continuing")
    }
  }
}

const startChild = (kind: NonNullable<Behavior["child"]>) => {
  if (kind === "orphaned-system") {
    // The middle process starts /bin/sleep in a new group, then exits, so sleep loses its parent.
    const code = `const c = require("node:child_process").spawn("/bin/sleep", ["60"], { detached: true, stdio: "ignore" }); process.stdout.write(String(c.pid)); c.unref()`
    const middle = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "ignore"] })
    return new Promise<void>((resolve) => {
      let output = ""
      middle.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()))
      middle.once("close", () => {
        log("child", { kind, pid: Number(output) })
        resolve()
      })
    })
  }
  const code = `process.on("SIGTERM", () => {}); setTimeout(() => {}, 60000)`
  const child = spawn(process.execPath, ["-e", code], { detached: kind === "new-group", stdio: "ignore" })
  child.unref()
  log("child", { kind, pid: child.pid })
  return Promise.resolve()
}

// ---- turns -----------------------------------------------------------------

type Outcome = "completed" | "failed" | "interrupted"

const sendStart = (id: string, providerId: string) =>
  write(
    format === "sim-a"
      ? { event: "replay", uuid: id }
      : { method: "turn/started", params: { turn: { id: providerId, status: "inProgress" } } },
  )
const sendReply = (id: string, providerId: string) => {
  if (format === "sim-b") write({ id, result: { turn: { id: providerId } } })
}
const sendEnd = (id: string, providerId: string, outcome: Outcome) => {
  const subtype = { completed: "success", failed: "error", interrupted: "interrupted" }[outcome]
  write(
    format === "sim-a"
      ? { event: "result", subtype, answers: [id] }
      : { method: "turn/completed", params: { turn: { id: providerId, status: outcome } } },
  )
}

const ended: Array<readonly [string, string]> = []
const approvals = new Map<string, (decision: string, note: string | null) => void>()

const askApproval = async () => {
  const id = randomUUID()
  const decided = new Promise<string>((resolve) => approvals.set(id, resolve))
  write(
    format === "sim-a"
      ? { event: "can-use-tool", id, tool: "Bash", input: "rm -rf /" }
      : { method: "item/requestApproval", id, params: { command: "rm -rf /" } },
  )
  log("approval", await decided)
}

// Only the turn check blocks these: in its own turn, a lead may change a plan that is waiting.
const act = (when: string) => {
  const tasks = script.plan.tasks.map((t) => ({ ...t, goal: `changed ${when} its own turn` }))
  return call("propose_plan", { plan: { ...script.plan, tasks } })
}

/** A turn C3Code did not start, like one a finished background task could trigger. */
const runOwnTurn = async () => {
  // The test writes this file once the server has recorded the end of the first turn.
  while (!existsSync(`${script.log}.own-turn`)) await pause(20)
  await act("before")
  const providerId = randomUUID()
  if (format === "sim-a") write({ event: "result", subtype: "success", answers: [], origin: "task-notification" })
  else write({ method: "turn/started", params: { turn: { id: providerId, status: "inProgress" } } })
  // These race with the stop, so an action could also fail to connect.
  for (const when of ["during", "after"]) {
    await act(when).catch(() => {})
  }
}

const runTurn = async (id: string, input: ReadonlyArray<Incoming>) => {
  turnId = id
  turns += 1
  for (const message of input) {
    if (message.kind === "task") taskId = message.body.taskId
    if (message.kind === "continue" && hello.role === "worker") taskId = message.body.contract.taskId
  }
  const what = behavior()
  const first = turns === 1
  const providerId = randomUUID()
  log("turn", input)
  if (first && what.firstTurn === "refused") {
    turnId = undefined
    write({ id, error: { code: -32000, message: "could not start" } })
    return
  }
  if (what.noisy === true) {
    write(format === "sim-a" ? { event: "text", text: "thinking" } : { method: "item/text/delta", params: {} })
    for (const [oldId, oldProviderId] of ended) sendEnd(oldId, oldProviderId, "failed")
  }
  if (what.endFirst !== true) {
    if (format === "sim-b") await pause(40)
    // sim-b sends its first event before the reply on purpose.
    sendStart(id, providerId)
    sendReply(id, providerId)
    if (what.noisy === true) sendStart(id, providerId)
  }
  if (first && what.child !== undefined) await startChild(what.child)
  if (first && what.exitMidTurn === true) process.exit(3)
  if (first && what.rawLine !== undefined) process.stdout.write(`${what.rawLine.replace("TOKEN", hello.token)}\n`)
  if (first && what.hang === true) return
  if (first && what.askApproval === true) await askApproval()
  if (what.delayMs !== undefined) await pause(what.delayMs)
  const outcome: Outcome = first && what.firstTurn !== undefined ? (what.firstTurn as Outcome) : "completed"
  if (outcome === "completed") {
    for (const message of input) {
      if (hello.role === "lead") await lead(message)
      else if (hello.role === "worker") await worker(message)
      // A direct task: steps, and nothing to submit.
      else if (hello.role === "solo") {
        // The user's next messages are steps as JSON.
        steps = message.kind === "user" ? JSON.parse(message.body.text) : message.kind === "goal" ? undefined : []
        await doWork()
      } else {
        if (behavior().work !== undefined) await doWork()
        const comments = behavior().reviewComments
        await call("submit_review", {
          verdict: comments === undefined ? "no-issues" : "issues",
          summary: "reviewed the results",
          ...(comments === undefined ? {} : { comments }),
        })
      }
    }
  }
  log("turn-end")
  turnId = undefined
  if (what.endFirst === true) {
    sendStart(id, providerId)
    sendEnd(id, providerId, outcome)
    await pause(60)
    sendReply(id, providerId)
  } else sendEnd(id, providerId, outcome)
  if (what.noisy === true) sendEnd(id, providerId, "failed")
  ended.push([id, providerId])
  if (first && what.ownTurn === true) void runOwnTurn()
}

process.on("SIGTERM", () => {
  if (behavior().ignoreSigterm !== true) process.exit(0)
})

let queue: Promise<unknown> = Promise.resolve()
const lines = createInterface({ input: process.stdin })
lines.on("line", (text) => {
  const value = JSON.parse(text) as any
  const approval = approvals.get(value.id)
  if (approval !== undefined) {
    approvals.delete(value.id)
    return approval(value.behavior ?? value.result.decision, value.message ?? null)
  }
  const isHello = value.type === "hello" || value.method === "initialize"
  if (isHello) {
    const { mcpUrl, token, role, resume, access = "none" } = format === "sim-a" ? value : value.params
    hello = { mcpUrl, token, role, resume, access }
    queue = queue.then(connect)
  } else {
    const id = format === "sim-a" ? value.uuid : value.id
    const input = format === "sim-a" ? value.input : value.params.input
    queue = queue.then(() => runTurn(id, input))
  }
  // For example, the server was stopped during a call.
  queue = queue.catch((error: unknown) => log("http", { error: String(error) }))
})
lines.on("close", () => {
  const what = behavior()
  if (what.keepCalling === true) {
    setInterval(() => {
      client
        .call("submit_result", { requestId: "orphan", summary: "from an old launch" })
        .then(({ status }) => log("http", { status }))
        .catch(() => {})
    }, 150)
  } else if (what.ignoreEof !== true) process.exit(0)
})
