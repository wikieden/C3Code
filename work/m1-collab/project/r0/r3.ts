/**
 * R3: stopping and continuing, with both real CLIs (REAL-TEST-PLAN.md 4.4). It runs R2's
 * flow, and on the way:
 *   - sends the user's plan decision and the worker's question again with the same ids;
 *   - stops the team during the worker's turn with the lead's answer;
 *   - after the user types yes, continues with a new session for each unfinished agent;
 *   - kills the C3Code server with SIGKILL during the reviewer's first turn and starts
 *     it again on the same database;
 *   - after the user types yes again, continues, and lets the team finish.
 *
 * The server runs in its own process (r3-server.ts) so it can be killed. Nothing
 * continues or approves for the user: `confirmContinue`, `decidePlan` and `answerUser`
 * are the user's answers.
 */
import { type ChildProcess, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { makeMcpClient } from "../sim/mcp.ts"
import type { Event, Role } from "../src/contracts.ts"
import { type Agent, emptyTeam, evolve, NEW_SESSION_NOTE, own, type Team } from "../src/domain.ts"
import type { ToolCall } from "../src/http.ts"
import { checkLaunch, findSurvivors, type Launch, listProcesses, MARKER, stopLaunch } from "../src/processes.ts"
import { agentBaseEnv } from "../src/shellEnv.ts"
import type { CheckResult } from "./r0.ts"
import {
  type AgentSeen,
  bridgeFor,
  check,
  evaluateTeam,
  launchChecks,
  launchOf,
  leadDone,
  type ObservedTeam,
  pairing,
  type R2Options,
  r2Goal,
  scanRunFiles,
  type TeamRules,
} from "./r2.ts"
import type { R3ServerConfig, R3ServerMessage } from "./r3-server.ts"
import { type ProcessFinding, scanProcess, type Secret } from "./scan.ts"
import { freePort, get, isObject, type Json, pause, READY_LIMIT_MS } from "./shared.ts"

export interface R3Options extends R2Options {
  /** The user's yes to continuing after the stop, then after the restart. */
  readonly confirmContinue: (after: "stop" | "restart") => Promise<boolean>
}

/** The most turns each agent may take, over all its launches (plan 4.4). */
export const R3_TURN_LIMITS: Readonly<Record<Role, number>> = { lead: 10, worker: 5, reviewer: 4 }
/** Launches: the first, then one after each continue the agent is still needed for. */
export const R3_LAUNCHES: Readonly<Record<Role, number>> = { lead: 3, worker: 2, reviewer: 2 }
/** How long R3 watches that nothing starts or is sent by itself. */
export const QUIET_MS = 5_000
const TEAM = "r3"
const MAX_REJECTED_PLANS = 2
const serverScript = resolve(import.meta.dirname, "r3-server.ts")

/** The outcome of sending one request again. Texts are C3Code's fixed rejection texts. */
interface Replay {
  readonly same: { readonly status: number; readonly equal: boolean } | null
  readonly different: { readonly status: number; readonly text: string } | null
}

/** What happened at the stop or the restart. */
interface Break {
  /** Where in the events the break happened. */
  readonly at: number
  /** The turn in progress: the worker's at the stop, the reviewer's at the restart. */
  readonly turn: string | null
  readonly statusAfter: string
  /** Agent states right after: for the restart, as the new server found them. */
  readonly agentsAfter: Readonly<Record<string, string>>
  /** Agent states after R3 asked the server to check again (restart only). */
  readonly agentsRechecked: Readonly<Record<string, string>>
  readonly finalChecks: ReadonlyArray<string>
  /** What happened during the quiet wait: new events, launches or tool calls. */
  readonly quiet: ReadonlyArray<string>
  /** The HTTP status each earlier credential got. */
  readonly oldTokens: ReadonlyArray<number>
  readonly continued: boolean
  readonly resume: number | null
}

/** Everything R3 adds to what R2 sees. */
export interface ObservedR3 {
  readonly plan: Replay
  readonly ask: Replay & { readonly original: string | null; readonly sameQuestion: string | null }
  readonly stop: Break | null
  readonly restart: Break | null
}

/** Turns open at event `at`: sent, and not ended before it. */
export const openTurns = (events: ReadonlyArray<Event>, at: number): ReadonlyArray<string> => {
  const before = events.slice(0, at)
  const ended = new Set(before.flatMap((e) => (e._tag === "TurnEnded" ? [e.turnId] : [])))
  return before.flatMap((e) => (e._tag === "TurnSending" && !ended.has(e.turnId) ? [e.turnId] : []))
}

/** The rules R2's team checks use for R3. */
export const r3Rules = (events: ReadonlyArray<Event>, r3: ObservedR3, replayed: ReadonlySet<number>): TeamRules => ({
  turnLimits: R3_TURN_LIMITS,
  launches: R3_LAUNCHES,
  interrupted: new Set([r3.stop, r3.restart].flatMap((b) => (b === null ? [] : openTurns(events, b.at)))),
  replayed,
})

const statesText = (states: Readonly<Record<string, string>>) =>
  Object.entries(states)
    .map(([id, s]) => `${id} ${s}`)
    .join(", ") || "none"

const replayOk = (r: Replay) =>
  r.same?.status === 200 && r.same.equal && r.different?.status === 409 && r.different.text.includes("already used")

const replayText = (r: Replay) =>
  `same request: ${r.same === null ? "not sent" : `${r.same.status}, same result: ${r.same.equal}`}; other words, same id: ${r.different === null ? "not sent" : `${r.different.status} ${JSON.stringify(r.different.text)}`}`

const breakText = (b: Break) =>
  [
    `state after: ${b.statusAfter}`,
    `agents after: ${statesText(b.agentsAfter)}`,
    ...(Object.keys(b.agentsRechecked).length > 0 ? [`after checking again: ${statesText(b.agentsRechecked)}`] : []),
    `process checks: ${b.finalChecks.join(",") || "none"}`,
    `during ${QUIET_MS / 1000} s of waiting: ${b.quiet.join(",") || "nothing"}`,
    `earlier credentials got: ${b.oldTokens.join(",") || "none tried"}`,
  ].join("; ")

const settled = (b: Break) =>
  b.finalChecks.length > 0 &&
  b.finalChecks.every((c) => c === "exited") &&
  b.quiet.length === 0 &&
  b.oldTokens.length > 0 &&
  b.oldTokens.every((s) => s === 401)

const same = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  JSON.stringify(a.toSorted()) === JSON.stringify(b.toSorted())

/** Pure: R3's own checks. */
export const evaluateR3 = (events: ReadonlyArray<Event>, team: Team, r3: ObservedR3): ReadonlyArray<CheckResult> => {
  const count = (tag: Event["_tag"]) => events.filter((e) => e._tag === tag).length
  const roleOf = (agentId: string | undefined): string =>
    (agentId === undefined ? undefined : own(team.agents, agentId)?.role) ?? "unknown"
  const results: Array<CheckResult> = []
  results.push(
    check(
      "duplicate-requests",
      replayOk(r3.plan) &&
        count("PlanDecided") === 1 &&
        replayOk(r3.ask) &&
        r3.ask.original !== null &&
        r3.ask.sameQuestion === r3.ask.original &&
        count("QuestionAsked") === 1,
      [
        `plan decision: ${replayText(r3.plan)}; plan decisions saved: ${count("PlanDecided")}`,
        `worker's question: ${replayText(r3.ask)}; question id first ${r3.ask.original ?? "none"}, again ${r3.ask.sameQuestion ?? "none"}; questions saved: ${count("QuestionAsked")}`,
      ].join("; "),
    ),
  )

  const before = (at: number, tag: Event["_tag"]) => events.slice(0, at).some((e) => e._tag === tag)
  const turnOf = (turnId: string | null) =>
    events.find((e): e is Extract<Event, { _tag: "TurnSending" }> => e._tag === "TurnSending" && e.turnId === turnId)

  const { stop } = r3
  const answered = events.findIndex((e) => e._tag === "QuestionAnswered")
  const stopTurn = stop === null ? undefined : turnOf(stop.turn)
  results.push(
    check(
      "stop-during-work",
      stop !== null &&
        stopTurn !== undefined &&
        roleOf(stopTurn.agentId) === "worker" &&
        answered !== -1 &&
        events.indexOf(stopTurn) > answered &&
        openTurns(events, stop.at).includes(stopTurn.turnId) &&
        !before(stop.at, "ResultSubmitted") &&
        stop.statusAfter === "stopped" &&
        settled(stop),
      stop === null
        ? "the team was not stopped"
        : [
            `stopped during: ${stopTurn === undefined ? "no turn" : `the ${roleOf(stopTurn.agentId)}'s turn, after the answer: ${events.indexOf(stopTurn) > answered}`}`,
            `result already in: ${before(stop.at, "ResultSubmitted")}`,
            breakText(stop),
          ].join("; "),
    ),
  )

  const { restart } = r3
  const restartTurn = restart === null ? undefined : turnOf(restart.turn)
  const uncertain = restart === null ? [] : Object.values(restart.agentsAfter)
  results.push(
    check(
      "restart",
      restart !== null &&
        restartTurn !== undefined &&
        roleOf(restartTurn.agentId) === "reviewer" &&
        openTurns(events, restart.at).includes(restartTurn.turnId) &&
        !before(restart.at, "ReviewSubmitted") &&
        restart.statusAfter === "interrupted" &&
        uncertain.length > 0 &&
        uncertain.every((s) => s === "unknown" || s === "interrupted") &&
        Object.values({ ...restart.agentsAfter, ...restart.agentsRechecked }).every((s) => s === "interrupted") &&
        settled(restart),
      restart === null
        ? "the server was not restarted"
        : [
            `killed during: ${restartTurn === undefined ? "no turn" : `the ${roleOf(restartTurn.agentId)}'s turn`}`,
            `review already in: ${before(restart.at, "ReviewSubmitted")}`,
            breakText(restart),
          ].join("; "),
    ),
  )

  // Each relaunch: a new session, whose first message says so and carries the team's state.
  const relaunches = events.flatMap((e, i) =>
    e._tag === "AgentRelaunchRequested" ? [{ agentId: e.agentId, at: i }] : [],
  )
  const firstRound = relaunches.filter((r) => restart === null || r.at < restart.at).map((r) => roleOf(r.agentId))
  const secondRound = relaunches.filter((r) => restart !== null && r.at > restart.at).map((r) => roleOf(r.agentId))
  const sessionsOf = (agentId: string, until: number) =>
    events.flatMap((e, i) => (e._tag === "LaunchReady" && e.agentId === agentId && i < until ? [e.sessionId] : []))
  const problems = relaunches.flatMap(({ agentId, at }) => {
    const queued = events.find(
      (e, i): e is Extract<Event, { _tag: "MessageQueued" }> =>
        i > at && e._tag === "MessageQueued" && e.to === agentId,
    )
    const ready = events.find(
      (e, i): e is Extract<Event, { _tag: "LaunchReady" }> =>
        i > at && e._tag === "LaunchReady" && e.agentId === agentId,
    )
    const role = own(team.agents, agentId)?.role
    const body: unknown = queued?.body
    const state = role === "worker" ? get(body, "contract") : get(body, "goal")
    const out: Array<string> = []
    if (queued?.kind !== "continue") out.push(`${agentId}: first message is ${queued?.kind ?? "missing"}`)
    else {
      if (get(body, "session") !== "new" || get(body, "note") !== NEW_SESSION_NOTE)
        out.push(`${agentId}: no new-session note`)
      if (!isObject(state) && typeof state !== "string") out.push(`${agentId}: no team state`)
      const message = team.messages.find((m) => m.id === queued.messageId)
      if (message?.delivery !== "delivered") out.push(`${agentId}: not delivered (${message?.delivery ?? "missing"})`)
    }
    if (ready === undefined) out.push(`${agentId}: never ready`)
    else if (ready.sessionId === "none" || sessionsOf(agentId, at).includes(ready.sessionId))
      out.push(`${agentId}: not a new session`)
    return out
  })
  results.push(
    check(
      "continued-after-confirm",
      stop?.continued === true &&
        restart?.continued === true &&
        stop.resume === 200 &&
        restart.resume === 200 &&
        same(firstRound, ["lead", "worker"]) &&
        same(secondRound, ["lead", "reviewer"]) &&
        problems.length === 0,
      [
        `you typed yes: after the stop ${stop?.continued ?? "not asked"}, after the restart ${restart?.continued ?? "not asked"}`,
        `continued: after the stop ${firstRound.join(",") || "nobody"} (expected lead,worker), after the restart ${secondRound.join(",") || "nobody"} (expected lead,reviewer)`,
        `problems: ${problems.join("; ") || "none"}`,
      ].join("; "),
    ),
  )
  return results
}

/** For each launch, the agent as it was when that launch ended (or now, for the last one). */
export const launchSnapshots = (events: ReadonlyArray<Event>): ReadonlyArray<Agent> =>
  events.flatMap((e) => {
    if (e._tag !== "LaunchStarting") return []
    // The last end: after a restart, "unknown" first, then what the check found.
    const end = events.findLastIndex((x) => x._tag === "AgentEnded" && x.launchId === e.launchId)
    const team = events.slice(0, end === -1 ? events.length : end + 1).reduce(evolve, emptyTeam)
    const agent = own(team.agents, e.agentId)
    return agent === undefined ? [] : [agent]
  })

export const runR3 = async (options: R3Options) => {
  const { workDir, codexHome, claudeUserHome } = options
  const roles = pairing(options.lead)
  const runStart = Date.now() - 2_000
  mkdirSync(join(workDir, "homes"), { recursive: true, mode: 0o700 })
  mkdirSync(join(workDir, "agents"), { recursive: true, mode: 0o700 })
  const reportOf = (launchId: string) => join(workDir, `bridge-${launchId}.json`)
  const userToken = randomBytes(32).toString("base64url")
  const port = await freePort()
  const mcpUrl = `http://127.0.0.1:${port}/mcp`
  const shellEnv = options.shellEnv ?? { source: "this process" as const, env: process.env as Record<string, string> }
  const config: R3ServerConfig = {
    port,
    dbPath: join(workDir, "m1.db"),
    userToken,
    providers: { claude: bridgeFor(options, "claude"), codex: bridgeFor(options, "codex") },
    workRoot: join(workDir, "agents"),
    readyTimeoutMs: options.readyLimitMs ?? READY_LIMIT_MS,
    baseEnv: shellEnv.env,
  }

  // What the servers report over IPC. Kept in memory only.
  const tokens = new Map<string, { readonly agentId: string; readonly token: string }>()
  const calls: Array<{ readonly call: ToolCall; readonly requestId: string; readonly args: Json }> = []
  const secrets = (): ReadonlyArray<Secret> => [
    { name: "user-token", value: userToken },
    ...[...tokens.values()].map((t) => ({ name: "c3-token", value: t.token })),
  ]

  let server: ChildProcess | null = null
  let serverErrors = ""
  const startServer = async () => {
    const child = spawn(process.execPath, [serverScript], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    })
    child.stderr?.on("data", (chunk: Buffer) => (serverErrors = (serverErrors + chunk.toString()).slice(-4_000)))
    child.on("message", (value) => {
      const message = value as R3ServerMessage
      if (message.type === "launch") tokens.set(message.launchId, { agentId: message.agentId, token: message.token })
      else calls.push({ call: message.call, requestId: message.requestId, args: message.args })
    })
    child.send(config)
    server = child
    const by = Date.now() + 60_000
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error(`the C3Code server exited: ${serverErrors.trim().split("\n").at(-1) ?? ""}`)
      if ((await post(`/user/teams/${TEAM}`).catch(() => null))?.status === 200) return
      if (Date.now() > by) throw new Error("the C3Code server did not start in 60 s")
      await pause(200)
    }
  }
  const endServer = async (signal: "SIGTERM" | "SIGKILL") => {
    const child = server
    server = null
    if (child === null || child.exitCode !== null || child.signalCode !== null) return
    const exited = new Promise((done) => child.once("exit", done))
    child.kill(signal)
    // A normal stop lets the Supervisor stop its agents first.
    const gaveUp = await Promise.race([exited.then(() => false), pause(30_000).then(() => true)])
    if (gaveUp) {
      child.kill("SIGKILL")
      await exited
    }
  }

  async function post(path: string, body?: unknown): Promise<{ readonly status: number; readonly body: Json }> {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${userToken}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    return { status: response.status, body: text.startsWith("{") ? (JSON.parse(text) as Json) : {} }
  }
  const command = async (requestId: string, body: Json) => {
    const out = await post("/user/command", { teamId: TEAM, requestId, command: body })
    if (out.status !== 200 && out.status !== 409) throw new Error(`${String(body._tag)}: HTTP ${out.status}`)
    return out
  }
  const read = async () => {
    const out = await post(`/user/teams/${TEAM}`)
    if (out.status !== 200) throw new Error(`reading the team: HTTP ${out.status}`)
    return { team: out.body.team as Team, events: out.body.events as ReadonlyArray<Event> }
  }

  // Every launch seen, and the latest finding for each of its processes.
  const launches = new Map<string, Launch>()
  const found = new Map<string, Map<number, ProcessFinding>>()
  const remember = (team: Team) => {
    for (const agent of Object.values(team.agents)) {
      const launch = launchOf(agent)
      if (launch !== null && launch.pid !== null) launches.set(launch.launchId, launch)
    }
  }
  /** With `unseenOnly`, only launches not scanned yet: quick enough to run just before a stop or kill. */
  const scanNow = async (team: Team, unseenOnly = false) => {
    remember(team)
    const pending = Object.values(team.agents).filter(
      (a) => a.process === "running" && a.launchId !== null && !(unseenOnly && (found.get(a.launchId)?.size ?? 0) > 0),
    )
    if (pending.length === 0) return
    const list = await listProcesses()
    for (const agent of pending) {
      const launch = launchOf(agent)
      if (launch === null || launch.pid === null) continue
      const alive = list === null ? [] : findSurvivors(list, launch, new Set()).own
      const mine = found.get(launch.launchId) ?? new Map<number, ProcessFinding>()
      found.set(launch.launchId, mine)
      for (const finding of await Promise.all(alive.map((p) => scanProcess(p.pid, secrets())))) {
        if (finding !== null && (finding.readable || !mine.has(finding.pid))) mine.set(finding.pid, finding)
      }
    }
  }
  const finalChecks = new Map<string, string>()
  const checkAll = async () => {
    const out: Array<string> = []
    for (const launch of launches.values()) {
      const result = await checkLaunch(launch)
      finalChecks.set(launch.launchId, result)
      out.push(result)
    }
    return out
  }
  const tryOldTokens = async () =>
    Promise.all(
      [...tokens.values()].map(
        async (t) => (await makeMcpClient({ url: mcpUrl, token: t.token, version: "2025-06-18" }).connect()).status,
      ),
    )
  /** Waits and reports anything that started or was sent meanwhile. */
  const quietWait = async () => {
    const before = (await read()).events.length
    const counts = { calls: calls.length, launches: tokens.size }
    await pause(QUIET_MS)
    const after = (await read()).events.slice(before).map((e) => e._tag)
    return [
      ...after,
      ...(calls.length > counts.calls ? [`${calls.length - counts.calls} tool calls`] : []),
      ...(tokens.size > counts.launches ? [`${tokens.size - counts.launches} launches`] : []),
    ]
  }
  const waitFor = async (what: (team: Team) => boolean, ms: number) => {
    const by = Date.now() + ms
    for (;;) {
      const state = await read()
      if (what(state.team) || Date.now() > by) return state
      await pause(250)
    }
  }

  // Filled in as the run goes.
  type Mutable<T> = { -readonly [K in keyof T]: T[K] }
  const r3: { plan: Mutable<Replay>; ask: Mutable<ObservedR3["ask"]>; stop: Break | null; restart: Break | null } = {
    plan: { same: null, different: null },
    ask: { same: null, different: null, original: null, sameQuestion: null },
    stop: null,
    restart: null,
  }
  let askId: string | null = null
  // Launches that R3 stopped or cut off itself.
  const broken = new Set<string>()
  let askLaunch: string | null = null
  let state: Awaited<ReturnType<typeof read>> | null = null
  let stopReason: string | null = null
  let stage: "working" | "continued" | "finishing" = "working"
  try {
    await startServer()
    await command("create", { _tag: "CreateTeam", goal: r2Goal(options.lead), lead: roles.lead })
    let deadline = Date.now() + (options.timeLimitMs ?? 30 * 60_000)
    const decided = new Set<number>()
    const answered = new Set<string>()
    let rejectedPlans = 0
    // Scanning takes seconds, so it runs beside the loop, which must notice turns quickly.
    let scanning: Promise<void> | null = null
    let lastScan = 0
    for (;;) {
      state = await read()
      const { team, events } = state
      if (scanning === null && Date.now() - lastScan > 2_000) {
        scanning = scanNow(team).finally(() => {
          scanning = null
          lastScan = Date.now()
        })
      }
      remember(team)
      if (team.status !== "active") {
        stopReason = `the team became ${team.status}`
        break
      }
      if (stage === "finishing" && leadDone(events)) break
      if (Date.now() > deadline) {
        stopReason = "time limit"
        break
      }
      const over = Object.values(team.agents).find(
        (a) => events.filter((e) => e._tag === "TurnSending" && e.agentId === a.id).length > R3_TURN_LIMITS[a.role],
      )
      if (over !== undefined) {
        stopReason = `turn limit for ${over.id}`
        break
      }
      // Only R3's stop and kill may end an agent. Anything else would leave the team waiting.
      const ended = Object.values(team.agents).find(
        (a) =>
          (a.process === "interrupted" || a.process === "unknown") && !(a.launchId !== null && broken.has(a.launchId)),
      )
      if (ended !== undefined) {
        stopReason = `${ended.id} ended by itself (${ended.process}): ${ended.detail}`
        break
      }
      const pausedAgent = Object.values(team.agents).find((a) => a.paused !== null && a.process === "running")
      if (pausedAgent !== undefined) {
        stopReason = `${pausedAgent.id}'s turn did not complete`
        break
      }
      const waiting = Date.now()
      if (team.pending !== null && !decided.has(team.pending.version)) {
        if (rejectedPlans >= MAX_REJECTED_PLANS) {
          stopReason = `the plan was rejected ${MAX_REJECTED_PLANS} times`
          break
        }
        const { version, plan } = team.pending
        decided.add(version)
        const decision = await options.decidePlan(plan, version)
        if (!decision.approve) rejectedPlans++
        const body = { _tag: "DecidePlan", version, approve: decision.approve, note: decision.note }
        const first = await command(`decide-${version}`, body)
        // The same decision again, then other words with the same id (plan 4.4, step 2).
        if (r3.plan.same === null) {
          const again = await command(`decide-${version}`, body)
          r3.plan.same = { status: again.status, equal: JSON.stringify(again.body) === JSON.stringify(first.body) }
          const other = await command(`decide-${version}`, { ...body, approve: !decision.approve, note: "other words" })
          r3.plan.different = { status: other.status, text: String(other.body.rejected ?? "") }
        }
      }
      for (const question of team.questions) {
        if (question.status !== "user" || answered.has(question.id)) continue
        answered.add(question.id)
        const text = await options.answerUser(question.escalation ?? question.text)
        await command(`answer-${question.id}`, { _tag: "AnswerUserQuestion", questionId: question.id, text })
      }
      deadline += Date.now() - waiting

      // The worker's question, sent again with its own credential while it is still current.
      const asked = calls.find((c) => c.call.command === "AskLead" && c.call.outcome === "accepted")
      if (asked !== undefined && askId === null) {
        askId = asked.requestId
        askLaunch = asked.call.launchId
        const token = tokens.get(asked.call.launchId)?.token ?? ""
        const client = makeMcpClient({ url: mcpUrl, token, version: "2025-06-18", negotiate: true })
        await client.connect()
        r3.ask.original = team.questions.find((q) => q.agentId === asked.call.agentId)?.id ?? null
        const again = await client.call("ask_lead", { requestId: askId, ...asked.args })
        r3.ask.same = { status: again.status, equal: again.error === null }
        r3.ask.sameQuestion = typeof again.ok?.questionId === "string" ? again.ok.questionId : null
        const other = await client.call("ask_lead", { requestId: askId, text: `${String(asked.args.text)} Again.` })
        r3.ask.different = { status: other.error === null ? 200 : 409, text: other.error ?? "" }
        continue
      }

      // Stop during the worker's turn with the answer, once it has started (step 3).
      const answer = events.findIndex((e) => e._tag === "QuestionAnswered")
      const workerTurn = Object.values(team.agents).find((a) => a.role === "worker")?.turn ?? null
      const workerStarted =
        answer !== -1 &&
        workerTurn !== null &&
        events.some((e, i) => i > answer && e._tag === "TurnStarted" && e.turnId === workerTurn.id)
      if (stage === "working" && askId !== null && workerStarted) {
        await scanning
        await scanNow(team, true)
        const at = events.length
        for (const a of Object.values(team.agents)) if (a.launchId !== null) broken.add(a.launchId)
        await command("stop-1", { _tag: "StopTeam" })
        const after = await waitFor((t) => t.status === "stopped", 60_000)
        remember(after.team)
        const agentsAfter = Object.fromEntries(Object.values(after.team.agents).map((a) => [a.id, a.process]))
        const checks = await checkAll()
        const oldTokens = await tryOldTokens()
        const quiet = await quietWait()
        const asking = Date.now()
        const continued = await options.confirmContinue("stop")
        deadline += Date.now() - asking
        const resume = continued ? (await command("resume-1", { _tag: "ResumeTeam" })).status : null
        r3.stop = {
          at,
          turn: workerTurn.id,
          statusAfter: after.team.status,
          agentsAfter,
          agentsRechecked: {},
          finalChecks: checks,
          quiet,
          oldTokens,
          continued,
          resume,
        }
        if (!continued) {
          stopReason = "you did not continue after the stop"
          break
        }
        stage = "continued"
        continue
      }

      // Kill the server during the reviewer's first turn, then start it again (step 5).
      const reviewerTurn = Object.values(team.agents).find((a) => a.role === "reviewer")?.turn ?? null
      const reviewerStarted =
        reviewerTurn !== null && events.some((e) => e._tag === "TurnStarted" && e.turnId === reviewerTurn.id)
      if (stage === "continued" && reviewerStarted) {
        await scanning
        await scanNow(team, true)
        const at = events.length
        for (const a of Object.values(team.agents)) if (a.launchId !== null) broken.add(a.launchId)
        const running = Object.values(team.agents).flatMap((a) => (a.process === "running" ? [a.id] : []))
        await endServer("SIGKILL")
        await startServer()
        const after = await read()
        remember(after.team)
        const agentsAfter = Object.fromEntries(
          running.map((id) => [id, own(after.team.agents, id)?.process ?? "missing"]),
        )
        const quiet = await quietWait()
        // The server checks agents with a saved process once at startup. Any it could not
        // confirm stay unknown until the user asks again, as R3 does here.
        let rechecked = await read()
        for (let n = 0; n < 10; n++) {
          const unknown = Object.values(rechecked.team.agents).filter((a) => a.process === "unknown")
          if (unknown.length === 0) break
          for (const a of unknown) await command(`recheck-${a.id}-${n}`, { _tag: "RecheckAgent", agentId: a.id })
          await pause(2_000)
          rechecked = await read()
        }
        const agentsRechecked = Object.fromEntries(
          running
            .filter((id) => agentsAfter[id] !== "interrupted")
            .map((id) => [id, own(rechecked.team.agents, id)?.process ?? "missing"]),
        )
        const checks = await checkAll()
        const oldTokens = await tryOldTokens()
        const asking = Date.now()
        const continued = await options.confirmContinue("restart")
        deadline += Date.now() - asking
        const resume = continued ? (await command("resume-2", { _tag: "ResumeTeam" })).status : null
        r3.restart = {
          at,
          turn: reviewerTurn.id,
          statusAfter: after.team.status,
          agentsAfter,
          agentsRechecked,
          finalChecks: checks,
          quiet,
          oldTokens,
          continued,
          resume,
        }
        if (!continued) {
          stopReason = "you did not continue after the restart"
          break
        }
        stage = "finishing"
        continue
      }
      await pause(250)
    }
    await scanning
    if (state !== null) await scanNow(state.team)

    await command("stop-2", { _tag: "StopTeam" })
    state = await waitFor((t) => t.status === "stopped" || t.status === "interrupted", 30_000)
    remember(state.team)
    await checkAll()
  } finally {
    // If anything went wrong, still stop every process the agents started.
    for (const launch of launches.values()) {
      if (finalChecks.get(launch.launchId) === "exited") continue
      finalChecks.set(launch.launchId, `after cleanup: ${await stopLaunch(launch)}`)
    }
    await endServer("SIGTERM")
  }

  const { team, events } = state
  const files = scanRunFiles(workDir, codexHome, claudeUserHome, secrets(), runStart)
  const agents: Array<AgentSeen> = launchSnapshots(events).map((agent) => {
    const report = agent.launchId === null ? null : reportOf(agent.launchId)
    return {
      agent,
      bridge: report !== null && existsSync(report) ? (JSON.parse(readFileSync(report, "utf8")) as Json) : null,
      processes: [...(found.get(agent.launchId ?? "")?.values() ?? [])],
      finalCheck: finalChecks.get(agent.launchId ?? "") ?? "no launch",
    }
  })
  // A launch ended by the restart is "interrupted", not "stopped": both mean no process was found.
  const launchNumber = (i: number) => agents.slice(0, i + 1).filter((b) => b.agent.id === agents[i]!.agent.id).length
  const agentChecks = agents.flatMap((a, i) =>
    launchChecks(options, a, events, files).map((c) =>
      c.id.endsWith("/stopped")
        ? check(
            c.id.replace("/stopped", `#${launchNumber(i)}/stopped`),
            (a.agent.process === "stopped" || a.agent.process === "interrupted") && a.finalCheck === "exited",
            `state: ${a.agent.process}; final check: ${a.finalCheck}`,
          )
        : { ...c, id: c.id.replace("/", `#${launchNumber(i)}/`) },
    ),
  )
  // R3's own calls: the worker's question sent again, with the same id and launch.
  const isAsk = (c: (typeof calls)[number]) => c.requestId === askId && c.call.launchId === askLaunch
  const firstCall = calls.findIndex(isAsk)
  const replayed = new Set(calls.flatMap((c, i) => (isAsk(c) && i !== firstCall ? [i] : [])))
  const observed: ObservedTeam = {
    lead: options.lead,
    team,
    events,
    agents,
    calls: calls.map((c) => c.call),
    files,
    stopReason,
    agentChecks,
  }
  const checks = [...evaluateTeam(observed, r3Rules(events, r3, replayed)), ...evaluateR3(events, team, r3)]
  const report = {
    stage: "R3",
    pairing: roles,
    models: { claude: options.clis.claude.model, codex: options.clis.codex.model },
    auth: "subscription",
    node: process.version,
    passed: checks.every((c) => c.ok),
    checks,
    events: events.map((e) => e._tag),
    // The fingerprint is a hash of the arguments, kept out of the report, as are the arguments.
    calls: calls.map((c, i) => ({ ...c.call, fingerprint: undefined, sentAgainByR3: replayed.has(i) })),
    launches: agents.map((a, i) => ({
      launch: launchNumber(i),
      id: a.agent.id,
      role: a.agent.role,
      provider: a.agent.provider,
      processes: a.processes,
      finalCheck: a.finalCheck,
      bridge: a.bridge,
    })),
    r3,
    marker: MARKER,
    environment: {
      source: shellEnv.source,
      variables: Object.keys(shellEnv.env).length,
      removed: agentBaseEnv(shellEnv.env).removed,
    },
    stopReason,
    serverErrors: serverErrors === "" ? null : serverErrors.split("\n").slice(-5),
  }
  const text = JSON.stringify(report, null, 2)
  const leaked = secrets().filter((s) => text.includes(s.value))
  if (leaked.length > 0)
    throw new Error(`the report would contain: ${[...new Set(leaked.map((s) => s.name))].join(", ")}`)
  rmSync(workDir, { recursive: true, force: true })
  return { passed: report.passed, checks, text }
}
