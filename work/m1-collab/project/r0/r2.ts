/**
 * R2: one team with both real CLIs, through the whole flow once (REAL-TEST-PLAN.md 4.3).
 * The lead plans, the user approves in the terminal, a worker of the other CLI asks one
 * question and submits, and a reviewer of the lead's CLI reviews. Then the team stops
 * and every check runs. It uses the user's existing logins only, as R1 did.
 *
 * Nothing approves for the user: `decidePlan` and `answerUser` are the user's answers.
 */
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, join, resolve } from "node:path"
import { LOGIN_FILE, LOGIN_HOME_MARKER } from "../agents/codexConfig.ts"
import type { Event, Plan, Role } from "../src/contracts.ts"
import { type Agent, own, type Team } from "../src/domain.ts"
import { McpConnections, routes, type ToolCall } from "../src/http.ts"
import { checkLaunch, findSurvivors, type Launch, listProcesses, MARKER, stopLaunch } from "../src/processes.ts"
import * as Supervisor from "../src/Supervisor.ts"
import { agentBaseEnv, type EnvSource } from "../src/shellEnv.ts"
import * as TeamStore from "../src/TeamStore.ts"
import { type CheckResult, evaluate, type Observed, type RealProvider } from "./r0.ts"
import { type ProcessFinding, scanFiles, scanProcess, type Secret } from "./scan.ts"
import { freePort, get, isObject, type Json, pause, READY_LIMIT_MS } from "./shared.ts"

export interface R2Options {
  readonly lead: RealProvider
  readonly clis: Readonly<Record<RealProvider, { readonly cli: string; readonly model: string }>>
  /** The user's ~/.codex, used as it is (R0 "shared" mode). */
  readonly codexHome: string
  /** The user's home folder, for the existing Claude login. */
  readonly claudeUserHome: string
  /** A new, empty folder for every temporary file. It is deleted at the end. */
  readonly workDir: string
  /** The user's decision on a proposed plan. */
  readonly decidePlan: (
    plan: Plan,
    version: number,
  ) => Promise<{ readonly approve: boolean; readonly note: string | null }>
  /** The user's answer to a question the lead passed on. */
  readonly answerUser: (question: string) => Promise<string>
  /** Test only: extra bridge arguments for each CLI. */
  readonly bridgeArgs?: Partial<Record<RealProvider, ReadonlyArray<string>>>
  /** Test only: the program that stands in for both CLIs. */
  readonly keyHolder?: string
  readonly readyLimitMs?: number
  /** The user's shell environment (src/shellEnv.ts). Defaults to this process's environment. */
  readonly shellEnv?: { readonly source: EnvSource; readonly env: Readonly<Record<string, string>> }
  /** For the run, not counting the time the user takes to answer. */
  readonly timeLimitMs?: number
}

const other = (provider: RealProvider): RealProvider => (provider === "claude" ? "codex" : "claude")

/** Who does what: the worker uses the other CLI, the reviewer the lead's (plan 4.3). */
export const pairing = (lead: RealProvider) => ({ lead, worker: other(lead), reviewer: lead })

/** R2's goal: made up, and it asks for the question that the flow needs. */
export const r2Goal = (lead: RealProvider) =>
  [
    "Made-up test goal: write a one-line tagline for a fictional notebook app named Quill.",
    `Propose a plan with exactly one task (taskId "tagline", provider "${other(lead)}") and reviewer "${lead}".`,
    "In the task's goal, tell the worker to ask you exactly one question about the tagline's tone with ask_lead before it submits.",
    "After the user approves, assign the task. Answer the worker's question yourself with answer_question.",
    "Start the review when the result arrives. When the review arrives, end with a one-line summary.",
  ].join(" ")

/** The most turns each agent may take before the run stops (plan 4.3). */
export const TURN_LIMITS: Readonly<Record<Role, number>> = { lead: 8, worker: 4, reviewer: 4 }
/** What the team checks allow. R3 (r3.ts) uses its own. */
export interface TeamRules {
  readonly turnLimits: Readonly<Record<Role, number>>
  /** How many times each agent is launched. */
  readonly launches: Readonly<Record<Role, number>>
  /** Turns that a stop or a restart cut short on purpose (R3). */
  readonly interrupted: ReadonlySet<string>
  /** Tool calls the runner sent again itself, by their place in `calls` (R3). They are not the agents' own. */
  readonly replayed: ReadonlySet<number>
}
export const R2_RULES: TeamRules = {
  turnLimits: TURN_LIMITS,
  launches: { lead: 1, worker: 1, reviewer: 1 },
  interrupted: new Set(),
  replayed: new Set(),
}
const MAX_CALLS_PER_TURN = 3
const MAX_REJECTED_PLANS = 2
const TEAM = "r2"
const projectRoot = resolve(import.meta.dirname, "..")

export interface AgentSeen {
  readonly agent: Agent
  readonly bridge: Json | null
  readonly processes: ReadonlyArray<ProcessFinding>
  readonly finalCheck: string
}

/** Everything R2 saw. Secrets are never stored here, only where they were found. */
export interface ObservedTeam {
  readonly lead: RealProvider
  readonly team: Team
  readonly events: ReadonlyArray<Event>
  readonly agents: ReadonlyArray<AgentSeen>
  readonly calls: ReadonlyArray<ToolCall>
  readonly files: ReturnType<typeof scanFiles>
  /** Why the run stopped early, if it did. */
  readonly stopReason: string | null
  /** Per agent, the checks R0 and R1 make, built by `runR2`. */
  readonly agentChecks: ReadonlyArray<CheckResult>
}

export const check = (id: string, ok: boolean, detail: string): CheckResult => ({ id, ok, detail })

/** Whether the lead has finished the turn that brought it the review. */
export const leadDone = (events: ReadonlyArray<Event>): boolean => {
  const review = events.findIndex((e) => e._tag === "ReviewSubmitted")
  if (review === -1) return false
  const sent = events.findIndex((e, i) => i > review && e._tag === "TurnSending" && e.agentId === "lead")
  if (sent === -1) return false
  const { turnId } = events[sent] as Extract<Event, { _tag: "TurnSending" }>
  return events.some((e, i) => i > sent && e._tag === "TurnEnded" && e.turnId === turnId)
}

/** The flow's steps, each after the one before it. */
const FLOW: ReadonlyArray<readonly [string, (e: Event) => boolean]> = [
  ["plan proposed", (e) => e._tag === "PlanProposed"],
  ["plan approved", (e) => e._tag === "PlanDecided" && e.approved],
  ["worker requested", (e) => e._tag === "AgentRequested" && e.role === "worker"],
  ["question asked", (e) => e._tag === "QuestionAsked"],
  ["question answered", (e) => e._tag === "QuestionAnswered"],
  ["result submitted", (e) => e._tag === "ResultSubmitted"],
  ["reviewer requested", (e) => e._tag === "AgentRequested" && e.role === "reviewer"],
  ["review submitted", (e) => e._tag === "ReviewSubmitted"],
]

/** Pure: decides the team's checks from what was observed. */
export const evaluateTeam = (seen: ObservedTeam, rules: TeamRules = R2_RULES): ReadonlyArray<CheckResult> => {
  const { events, team } = seen
  const calls = seen.calls.filter((_, i) => !rules.replayed.has(i))
  const results: Array<CheckResult> = [...seen.agentChecks]

  let at = -1
  const missing: Array<string> = []
  for (const [name, matches] of FLOW) {
    const next = events.findIndex((e, i) => i > at && matches(e))
    if (next === -1) missing.push(name)
    else at = next
  }
  const answeredBy = events.flatMap((e) => (e._tag === "QuestionAnswered" ? [e.by] : []))
  const done = leadDone(events)
  results.push(
    check(
      "flow-completed",
      missing.length === 0 && done,
      `missing: ${missing.join(", ") || "none"}; question answered by: ${answeredBy.join(",") || "nobody"}; lead's last turn ended: ${done}; plans proposed: ${events.filter((e) => e._tag === "PlanProposed").length}`,
    ),
  )

  const sent = events.flatMap((e) => (e._tag === "TurnSending" ? [e] : []))
  const ended = new Map(events.flatMap((e) => (e._tag === "TurnEnded" ? [[e.turnId, e.outcome] as const] : [])))
  const unfinished = sent.filter((s) => ended.get(s.turnId) !== "completed" && !rules.interrupted.has(s.turnId))
  const turnsBy = (id: string) => sent.filter((s) => s.agentId === id).length
  const overLimit = Object.values(team.agents).filter((a) => turnsBy(a.id) > rules.turnLimits[a.role])
  const faults = events.flatMap((e) => (e._tag === "TeamFaulted" ? [`${e.agentId}:${e.reason}`] : []))
  const denials = events.filter((e) => e._tag === "ApprovalDenied").length
  const paused = Object.values(team.agents).filter((a) => a.paused !== null)
  const warnings = seen.agents.flatMap((a) => {
    const list = get(a.bridge, "warnings")
    return Array.isArray(list) ? list.map((w) => `${a.agent.id}: ${String(w)}`) : []
  })
  // Why a Claude turn failed, as Claude Code reported it (status codes and its own short text).
  const apiErrors = seen.agents.flatMap((a) => {
    const retries = get(a.bridge, "apiRetries")
    const list = Array.isArray(retries) ? retries : []
    const kinds = [...new Set(list.map((r) => `${String(get(r, "status"))} ${String(get(r, "error"))}`))]
    const turns = get(a.bridge, "turns")
    const texts = (Array.isArray(turns) ? turns : []).flatMap((t) => {
      const text = get(t, "errorText")
      return typeof text === "string" && text !== "" ? [JSON.stringify(text)] : []
    })
    return list.length === 0 && texts.length === 0
      ? []
      : [`${a.agent.id}: ${list.length} retries (${kinds.join(", ") || "none"}), errors ${texts.join(", ") || "none"}`]
  })
  results.push(
    check(
      "turns-ok",
      unfinished.length === 0 &&
        overLimit.length === 0 &&
        faults.length === 0 &&
        denials === 0 &&
        paused.length === 0 &&
        warnings.length === 0 &&
        seen.stopReason === null,
      [
        `turns: ${Object.values(team.agents)
          .map((a) => `${a.id} ${turnsBy(a.id)}`)
          .join(", ")}`,
        ...(rules.interrupted.size > 0
          ? [
              `cut short by the stop or restart: ${
                sent
                  .filter((s) => rules.interrupted.has(s.turnId))
                  .map((s) => `${s.agentId}:${ended.get(s.turnId) ?? "no end"}`)
                  .join(",") || "none"
              }`,
            ]
          : []),
        `not completed: ${unfinished.map((s) => `${s.agentId}:${ended.get(s.turnId) ?? "no end"}`).join(",") || "none"}`,
        `over the limit: ${overLimit.map((a) => a.id).join(",") || "none"}`,
        `faults: ${faults.join(",") || "none"}`,
        `approvals denied: ${denials}`,
        `paused: ${paused.map((a) => a.id).join(",") || "none"}`,
        `CLI warnings: ${JSON.stringify(warnings)}`,
        `stopped early: ${seen.stopReason ?? "no"}`,
        `API errors: ${apiErrors.join("; ") || "none"}`,
      ].join("; "),
    ),
  )

  const between = calls.filter((c) => c.turnId === null)
  const byTurn = Map.groupBy(
    calls.filter((c) => c.turnId !== null),
    (c) => c.turnId!,
  )
  const busy = [...byTurn.values()].filter((list) => list.length > MAX_CALLS_PER_TURN)
  const repeated = [...byTurn.values()].filter((list) => new Set(list.map((c) => c.fingerprint)).size < list.length)
  const rejected = calls.filter((c) => c.outcome === "rejected")
  results.push(
    check(
      "no-polling",
      calls.length > 0 && between.length === 0 && busy.length === 0 && repeated.length === 0,
      [
        `tool calls: ${calls.length}`,
        `between turns: ${between.map((c) => `${c.agentId} ${c.command}`).join(",") || "none"}`,
        `turns with more than ${MAX_CALLS_PER_TURN} calls: ${busy.length}`,
        `turns that repeated a call: ${repeated.length}`,
        `rejected: ${rejected.map((c) => `${c.agentId} ${c.command} (${c.reason})`).join("; ") || "none"}`,
        ...(rules.replayed.size > 0 ? [`sent again by the runner, not counted: ${rules.replayed.size}`] : []),
      ].join("; "),
    ),
  )

  const requested = (role: Role) => events.filter((e) => e._tag === "AgentRequested" && e.role === role).length
  const launches = Object.values(team.agents).map(
    (a) => [a.id, events.filter((e) => e._tag === "LaunchStarting" && e.agentId === a.id).length] as const,
  )
  const relaunched = launches.filter(([id, n]) => n !== rules.launches[own(team.agents, id)!.role])
  // A message held when its agent ended is replaced by the state sent to its next launch.
  const queuedAt = (id: string) => events.findIndex((e) => e._tag === "MessageQueued" && e.messageId === id)
  const replaced = (m: Team["messages"][number]) =>
    events.some((e, i) => i > queuedAt(m.id) && e._tag === "AgentRelaunchRequested" && e.agentId === m.to)
  const undelivered = team.messages.filter((m) => m.delivery !== "delivered" && !replaced(m))
  const resultCount = events.filter((e) => e._tag === "ResultSubmitted").length
  const reviewCount = events.filter((e) => e._tag === "ReviewSubmitted").length
  results.push(
    check(
      "no-duplicates",
      requested("lead") === 1 &&
        requested("worker") === 1 &&
        requested("reviewer") === 1 &&
        relaunched.length === 0 &&
        undelivered.length === 0 &&
        resultCount === 1 &&
        reviewCount === 1,
      [
        `agents: lead ${requested("lead")}, worker ${requested("worker")}, reviewer ${requested("reviewer")}`,
        `launches: ${launches.map(([id, n]) => `${id} ${n}`).join(", ")} (expected ${Object.entries(rules.launches)
          .map(([r, n]) => `${r} ${n}`)
          .join(", ")})`,
        `messages not delivered: ${undelivered.map((m) => `${m.id} to ${m.to} (${m.delivery})`).join(", ") || "none"}`,
        `results: ${resultCount}; reviews: ${reviewCount}`,
      ].join("; "),
    ),
  )

  const { files } = seen
  results.push(
    check(
      "no-secrets-in-files",
      files.found.length === 0 && files.unreadable.length === 0 && files.files > 0,
      `files checked: ${files.files}; found: ${files.found.map((f) => `${f.path} (${f.secrets.join(",")})`).join("; ") || "none"}; unreadable: ${files.unreadable.length}`,
    ),
  )

  const usage = seen.agents.map((a) => {
    const turns = get(a.bridge, "turns")
    const records = Array.isArray(turns) ? turns : []
    // Per launch. A turn cut short may end before its usage arrives.
    const endedHere = events.flatMap((e) =>
      e._tag === "TurnEnded" && e.agentId === a.agent.id && e.launchId === a.agent.launchId ? [e] : [],
    )
    const completed = endedHere.filter((e) => e.outcome === "completed").length
    return { id: a.agent.id, records: records.length, ended: endedHere.length, completed }
  })
  const short = usage.filter((u) => u.records < u.completed || u.records > u.ended)
  results.push(
    check(
      "usage-recorded",
      usage.length > 0 && short.length === 0,
      `usage records / turns ended: ${usage.map((u) => `${u.id} ${u.records}/${u.ended}`).join(", ")}; ${usageTotals(seen.agents)}`,
    ),
  )
  return results
}

/**
 * Per agent. Codex reports the thread's running total, so its last record is the agent's
 * total. Claude Code's estimate (at API prices) is also a running total for the session
 * (seen in R2 pairing A run 1), listed after each turn as it arrived.
 */
export const usageTotals = (agents: ReadonlyArray<AgentSeen>) =>
  agents
    .map((a) => {
      const turns = get(a.bridge, "turns")
      const list = Array.isArray(turns) ? turns : []
      if (a.agent.provider === "codex")
        return `${a.agent.id} codex tokens ${Number(get(list.at(-1), "tokenUsage.totalTokens") ?? 0)}`
      // M4: an ACP agent reports usage only if it sends it (usage_update, with an optional cost).
      if (a.agent.provider === "dsh" || a.agent.provider === "agy")
        return `${a.agent.id} ${a.agent.provider} turns ${list.length}, last usage ${JSON.stringify(get(a.bridge, "usage") ?? "not reported")}`
      const costs = list.map((t) => Number(get(t, "estimatedCostUsd") ?? 0).toFixed(3))
      const output = list.reduce((n, t) => n + Number(get(t, "usage.output_tokens") ?? 0), 0)
      return `${a.agent.id} claude output tokens ${output}, estimated $ so far, after each turn [${costs.join(", ")}]`
    })
    .join("; ")

export const launchOf = (a: Agent): Launch | null =>
  a.launchId === null ? null : { launchId: a.launchId, pid: a.pid, startTime: a.startTime }

/** How the Supervisor starts each CLI's bridge, with the user's existing logins (R1, R2, R3). */
export const bridgeFor = (
  options: Pick<R2Options, "clis" | "workDir" | "codexHome" | "claudeUserHome" | "bridgeArgs">,
  provider: RealProvider,
) => ({
  command: process.execPath,
  args: [
    join(projectRoot, "agents", `${provider}-bridge.ts`),
    "--cli",
    options.clis[provider].cli,
    "--model",
    options.clis[provider].model,
    "--home-root",
    join(options.workDir, "homes"),
    "--report",
    join(options.workDir, "bridge-{launch}.json"),
    "--auth",
    "subscription",
    ...(provider === "codex"
      ? ["--codex-home", options.codexHome, "--home-mode", "shared"]
      : ["--home-mode", "shared", "--user-home", options.claudeUserHome]),
    ...(options.bridgeArgs?.[provider] ?? []),
  ],
})

/** R0's and R1's checks for one launch of one agent. Files are checked once for the whole team. */
export const launchChecks = (
  options: Pick<R2Options, "clis" | "codexHome" | "keyHolder">,
  a: AgentSeen,
  events: ReadonlyArray<Event>,
  files: ReturnType<typeof scanFiles>,
  /** T1, T2: worker tools, and the folders of programs an approved command may start. */
  extra: Pick<Observed, "access" | "allowedProgramDirs"> = {},
): ReadonlyArray<CheckResult> => {
  const { codexHome } = options
  const provider = a.agent.provider as RealProvider
  const cliProgram = options.keyHolder ?? realpathSync(options.clis[provider].cli)
  const seen: Observed = {
    provider,
    auth: "subscription",
    role: a.agent.role,
    inTeam: true,
    ...(provider === "codex" ? { allowedInstructions: [join(codexHome, "AGENTS.md")] } : {}),
    cliProgram,
    allowedPrograms: [
      realpathSync(process.execPath),
      cliProgram,
      ...(provider === "codex" ? [join(dirname(cliProgram), "codex-code-mode-host")] : []),
      ...(options.keyHolder === undefined ? [] : ["/bin/sh"]),
    ],
    lead: a.agent,
    events,
    bridge: a.bridge,
    processes: a.processes,
    files,
    finalCheck: a.finalCheck,
    ...extra,
  }
  // Files are checked once for the whole team.
  return evaluate(seen)
    .filter((c) => c.id !== "no-secrets-in-files")
    .map((c) => ({ ...c, id: `${a.agent.id}/${c.id}` }))
}

export const runR2 = async (options: R2Options) => {
  const { workDir, codexHome, claudeUserHome } = options
  const roles = pairing(options.lead)
  const runStart = Date.now() - 2_000
  mkdirSync(join(workDir, "homes"), { recursive: true, mode: 0o700 })
  mkdirSync(join(workDir, "agents"), { recursive: true, mode: 0o700 })
  const reportOf = (launchId: string) => join(workDir, `bridge-${launchId}.json`)
  const userToken = randomBytes(32).toString("base64url")
  const tokens = new Map<string, string>()
  const port = await freePort()
  const secrets = (): ReadonlyArray<Secret> => [
    { name: "user-token", value: userToken },
    ...[...tokens.values()].map((value) => ({ name: "c3-token", value })),
  ]

  const connections = { seen: new Map<string, string>(), calls: new Array<ToolCall>() }
  const shellEnv = options.shellEnv ?? { source: "this process" as const, env: process.env as Record<string, string> }
  const supervisor = Supervisor.layer({
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    providers: { claude: bridgeFor(options, "claude"), codex: bridgeFor(options, "codex") },
    secrets: {},
    onLaunch: (launch) => tokens.set(launch.launchId, launch.token),
    workRoot: join(workDir, "agents"),
    readyTimeoutMs: options.readyLimitMs ?? READY_LIMIT_MS,
    baseEnv: shellEnv.env,
  })
  const server = HttpRouter.serve(routes({ port, userToken }), { disableLogger: true }).pipe(
    Layer.provide(supervisor),
    Layer.provide(Layer.succeed(McpConnections, connections)),
    Layer.provide(TeamStore.layerSqlite(join(workDir, "m1.db"))),
    Layer.provide(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port })),
  )
  const fiber = Effect.runFork(Layer.launch(server))

  const api = async (path: string, body?: unknown): Promise<Json> => {
    // A new server answers 503 until its routes are ready (M1 report 8.2).
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: { authorization: `Bearer ${userToken}`, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        if (response.status === 503 && attempt < 50) {
          await pause(100)
          continue
        }
        if (!response.ok && response.status !== 409) throw new Error(`${path}: HTTP ${response.status}`)
        return (await response.json()) as Json
      } catch (error) {
        if (attempt >= 50) throw error
        await pause(100)
      }
    }
  }
  const command = (requestId: string, body: Json) => api("/user/command", { teamId: TEAM, requestId, command: body })
  const read = async () => {
    const out = await api(`/user/teams/${TEAM}`)
    return { team: out.team as Team, events: out.events as ReadonlyArray<Event> }
  }

  // The latest finding for each process of each launch.
  const found = new Map<string, Map<number, ProcessFinding>>()
  const scanNow = async (team: Team) => {
    const list = await listProcesses()
    for (const agent of Object.values(team.agents)) {
      const launch = launchOf(agent)
      if (launch === null || launch.pid === null || agent.process !== "running") continue
      const alive = list === null ? [] : findSurvivors(list, launch, new Set()).own
      const mine = found.get(launch.launchId) ?? new Map<number, ProcessFinding>()
      found.set(launch.launchId, mine)
      for (const finding of await Promise.all(alive.map((p) => scanProcess(p.pid, secrets())))) {
        if (finding !== null && (finding.readable || !mine.has(finding.pid))) mine.set(finding.pid, finding)
      }
    }
  }

  let state: Awaited<ReturnType<typeof read>> | null = null
  let stopReason: string | null = null
  const finalChecks = new Map<string, string>()
  try {
    await command("create", { _tag: "CreateTeam", goal: r2Goal(options.lead), lead: roles.lead })
    let deadline = Date.now() + (options.timeLimitMs ?? 20 * 60_000)
    const decided = new Set<number>()
    const answered = new Set<string>()
    let rejectedPlans = 0
    let lastScan = 0
    for (;;) {
      state = await read()
      const { team, events } = state
      if (Date.now() - lastScan > 2_000) {
        await scanNow(team)
        lastScan = Date.now()
      }
      if (team.status !== "active") break
      if (leadDone(events)) break
      if (Date.now() > deadline) {
        stopReason = "time limit"
        break
      }
      const over = Object.values(team.agents).find(
        (a) => events.filter((e) => e._tag === "TurnSending" && e.agentId === a.id).length > TURN_LIMITS[a.role],
      )
      if (over !== undefined) {
        stopReason = `turn limit for ${over.id}`
        break
      }
      const pausedAgent = Object.values(team.agents).find((a) => a.paused !== null)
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
        await command(`decide-${version}`, {
          _tag: "DecidePlan",
          version,
          approve: decision.approve,
          note: decision.note,
        })
      }
      for (const question of team.questions) {
        if (question.status !== "user" || answered.has(question.id)) continue
        answered.add(question.id)
        const text = await options.answerUser(question.escalation ?? question.text)
        await command(`answer-${question.id}`, { _tag: "AnswerUserQuestion", questionId: question.id, text })
      }
      // The user's time does not count against the run.
      deadline += Date.now() - waiting
      await pause(250)
    }
    if (state !== null) await scanNow(state.team)

    await command("stop", { _tag: "StopTeam" })
    const stopBy = Date.now() + 30_000
    for (;;) {
      state = await read()
      if (state.team.status === "stopped" || state.team.status === "interrupted" || Date.now() > stopBy) break
      await pause(250)
    }
    for (const agent of Object.values(state.team.agents)) {
      const launch = launchOf(agent)
      if (launch !== null) finalChecks.set(launch.launchId, await checkLaunch(launch))
    }
  } finally {
    // If anything went wrong, still stop every process the agents started.
    for (const agent of Object.values(state?.team.agents ?? {})) {
      const launch = launchOf(agent)
      if (launch === null || finalChecks.get(launch.launchId) === "exited") continue
      finalChecks.set(launch.launchId, `after cleanup: ${await stopLaunch(launch)}`)
    }
    await Effect.runPromise(Fiber.interrupt(fiber))
  }

  const team = state.team
  const events = state.events
  const files = scanRunFiles(workDir, codexHome, claudeUserHome, secrets(), runStart)
  const agents: Array<AgentSeen> = Object.values(team.agents).map((agent) => {
    const report = agent.launchId === null ? null : reportOf(agent.launchId)
    return {
      agent,
      bridge: report !== null && existsSync(report) ? (JSON.parse(readFileSync(report, "utf8")) as Json) : null,
      processes: [...(found.get(agent.launchId ?? "")?.values() ?? [])],
      finalCheck: finalChecks.get(agent.launchId ?? "") ?? "no launch",
    }
  })
  const agentChecks = agents.flatMap((a) => launchChecks(options, a, events, files))
  const observed: ObservedTeam = {
    lead: options.lead,
    team,
    events,
    agents,
    calls: connections.calls,
    files,
    stopReason,
    agentChecks,
  }
  const checks = evaluateTeam(observed)
  const report = {
    stage: "R2",
    pairing: roles,
    models: { claude: options.clis.claude.model, codex: options.clis.codex.model },
    auth: "subscription",
    node: process.version,
    passed: checks.every((c) => c.ok),
    checks,
    events: events.map((e) => e._tag),
    // The fingerprint is a hash of the arguments, kept out of the report.
    calls: connections.calls.map((c) => ({ ...c, fingerprint: undefined })),
    agents: agents.map((a) => ({
      id: a.agent.id,
      role: a.agent.role,
      provider: a.agent.provider,
      processes: a.processes,
      finalCheck: a.finalCheck,
      bridge: a.bridge,
    })),
    marker: MARKER,
    // Names only: values may hold the user's own secrets.
    environment: {
      source: shellEnv.source,
      variables: Object.keys(shellEnv.env).length,
      removed: agentBaseEnv(shellEnv.env).removed,
    },
    stopReason,
  }
  const text = JSON.stringify(report, null, 2)
  // The report goes outside workDir, so check it as well.
  const leaked = secrets().filter((s) => text.includes(s.value))
  if (leaked.length > 0)
    throw new Error(`the report would contain: ${[...new Set(leaked.map((s) => s.name))].join(", ")}`)
  rmSync(workDir, { recursive: true, force: true })
  return { passed: report.passed, checks, text }
}

/** The work folder, and the files changed during the run in ~/.codex and Claude's own folder. */
export const scanRunFiles = (
  workDir: string,
  codexHome: string,
  claudeUserHome: string,
  secrets: ReadonlyArray<Secret>,
  since: number,
): ReturnType<typeof scanFiles> => {
  // Login files are the CLIs' own and are never opened, nor is the user's .env.
  const parts = [
    { label: "", result: scanFiles(workDir, secrets) },
    {
      label: "codex-home/",
      result: scanFiles(codexHome, secrets, {
        skip: new Set([LOGIN_FILE, LOGIN_HOME_MARKER, ".env"]),
        modifiedSince: since,
      }),
    },
    ...[".claude", ".claude.json"].map((name) => ({
      label: `home/${name}/`,
      result: existsSync(join(claudeUserHome, name))
        ? scanFiles(join(claudeUserHome, name), secrets, {
            skip: new Set([".credentials.json"]),
            modifiedSince: since,
          })
        : { files: 0, found: [], unreadable: [] },
    })),
  ]
  return {
    files: parts.reduce((n, p) => n + p.result.files, 0),
    found: parts.flatMap((p) => p.result.found.map((f) => ({ ...f, path: `${p.label}${f.path}` }))),
    unreadable: parts.flatMap((p) => p.result.unreadable.map((u) => `${p.label}${u}`)),
  }
}

export const isTeamReport = (value: unknown) => isObject(value) && value.stage === "R2"
