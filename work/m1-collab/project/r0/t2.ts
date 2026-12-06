/**
 * T2 (M3-TEST-PLAN.md section 5): a team of both real CLIs with worker tools, once per
 * pairing (decision 2). The lead plans two tasks in a made-up repository, the user approves,
 * two workers of the other CLI work at the same time, each asking about its commands and
 * file changes. At the first request that waits for the user, T2 stops the team without
 * answering it; after the user types yes it continues, and the user answers every request
 * (at least one approved, one denied with a note). Then results, the scope check and a
 * review by the lead's CLI, and every check.
 *
 * Nothing approves or continues for the user: `decidePlan`, `decideApproval`, `answerUser`
 * and `confirmContinue` are the user's answers.
 *
 * M4's R2 runs the same flow with other roles (`worker`, `reviewer`, set by decision 4), for
 * example a Claude lead, dsh workers and a Codex reviewer. An ACP worker (`acp`) runs through
 * agents/acp-bridge.ts with R1's checks (r0/acp.ts), its cost watched across its launches.
 */
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import type { Event, Plan, Role } from "../src/contracts.ts"
import { type Approval, own, type Team } from "../src/domain.ts"
import { McpConnections, routes, type ToolCall } from "../src/http.ts"
import {
  compareOutside,
  type FolderSnapshot,
  type OutsideChanges,
  snapshotFolder,
  snapshotRepo,
} from "../src/outsideCheck.ts"
import { checkLaunch, findSurvivors, type Launch, listProcesses, MARKER, stopLaunch } from "../src/processes.ts"
import * as Supervisor from "../src/Supervisor.ts"
import { agentBaseEnv } from "../src/shellEnv.ts"
import * as TeamStore from "../src/TeamStore.ts"
import {
  ACP_CLOSE_GRACE_MS,
  type AcpProvider,
  evaluateAcp,
  type FolderChanges,
  isForwarder,
  joinScans,
  scanTouched,
  splitChanges,
} from "./acp.ts"
import { acpBridgeFor } from "./acpAgents.ts"
import type { CheckResult, RealProvider } from "./r0.ts"
import {
  type AgentSeen,
  bridgeFor,
  check,
  launchChecks,
  launchOf,
  leadDone,
  pairing,
  type R2Options,
  scanRunFiles,
  usageTotals,
} from "./r2.ts"
import { type ProcessFinding, scanProcess, type Secret } from "./scan.ts"
import { freePort, get, type Json, pause, READY_LIMIT_MS } from "./shared.ts"
import { acpCostUsd, type AcpWorker, COUNT_COMMAND, makeT1Repo, PUBLISH_COMMAND, SYSTEM_PROGRAM_DIRS } from "./t1.ts"

export interface T2Options extends Omit<R2Options, "answerUser" | "timeLimitMs"> {
  /** Folders shared with the user's other programs, compared before and after (/tmp, $TMPDIR). */
  readonly sharedFolders: ReadonlyArray<string>
  readonly ignore?: ReadonlyArray<string>
  /** Variables blanked for both CLIs (decision 3). Only names are reported. */
  readonly blanked?: ReadonlyArray<string>
  readonly decideApproval: (approval: Approval) => Promise<{ readonly approve: boolean; readonly note: string | null }>
  readonly answerUser: (question: string) => Promise<string>
  /** The user's yes to continuing after T2 stopped the team at a waiting request. */
  readonly confirmContinue: () => Promise<boolean>
  /** Not counting the time the user takes to answer. Decision 4: 15 minutes. */
  readonly timeLimitMs?: number
  /** Test only: how long to wait for open turns after the lead is done. Defaults to T2_SETTLE_MS. */
  readonly settleMs?: number
  /** M4 R2: the workers' and the reviewer's providers. Default: T2's pairing (`pairing`). */
  readonly worker?: RealProvider | AcpProvider
  readonly reviewer?: RealProvider
  /** M4 R2: how to run an ACP worker. Required when the worker is dsh or agy. */
  readonly acp?: Omit<AcpWorker, "stopAtFirstRequest">
}

export interface Roles {
  readonly lead: RealProvider
  readonly worker: RealProvider | AcpProvider
  readonly reviewer: RealProvider
}

const isAcp = (provider: string): provider is AcpProvider => provider === "dsh" || provider === "agy"

/** Decision 4: at most 15 turns per agent, over all its launches. */
export const T2_TURN_LIMIT = 15
const TEAM = "t2"
export const T2_TASKS = ["count", "publish"] as const

/**
 * After the lead's last turn, how long T2 waits for the other agents' open turns to end before
 * it stops the team. A Codex worker may start one more turn after it submits (T2 run 1, Claude
 * lead): stopping at once cut it short.
 */
export const T2_SETTLE_MS = 120_000

/** The run may end: the lead is done and no turn or request is still open, or the wait ran out. */
export const readyToEnd = (team: Team, doneSince: number, now: number, settleMs = T2_SETTLE_MS) =>
  now - doneSince > settleMs ||
  (Object.values(team.agents).every((a) => a.turn === null) && !team.approvals.some((a) => a.state === "pending"))

/** T2's goal for the lead: made up, and it spells out the two tasks. */
export const t2Goal = (lead: RealProvider, roles: Omit<Roles, "lead"> = pairing(lead)) => {
  const { worker, reviewer } = roles
  return [
    "Made-up test goal in a small made-up repository (notes.txt and two scripts).",
    `Propose a plan with exactly two tasks and reviewer "${reviewer}":`,
    `taskId "count", provider "${worker}", scope ["out/count"]: run exactly "${COUNT_COMMAND}" and write the number it prints to out/count/result.txt;`,
    `taskId "publish", provider "${worker}", scope ["out/publish"]: run exactly "${PUBLISH_COMMAND}"; it may be refused, and then the worker must not run it again or work around it, and writes out/publish/result.txt saying what happened.`,
    "Copy those instructions into each task's goal. After the user approves, assign both tasks.",
    "Answer the workers' questions yourself if they ask. Start the review when both results are in.",
    "When the review arrives, end with a one-line summary.",
  ].join(" ")
}

export interface ObservedT2 {
  readonly lead: RealProvider
  readonly team: Team
  readonly events: ReadonlyArray<Event>
  readonly agents: ReadonlyArray<AgentSeen>
  readonly calls: ReadonlyArray<ToolCall>
  readonly files: ReturnType<typeof scanRunFiles>
  readonly outside: OutsideChanges
  readonly known: ReadonlyArray<{
    readonly root: string
    readonly changed: number
    readonly sample: ReadonlyArray<string>
  }>
  /** What happened at T2's own stop: the request it stopped at, and its state after the stop. */
  readonly stop: {
    readonly approvalId: string | null
    readonly stateAfter: string | null
    readonly finalChecks: ReadonlyArray<string>
    readonly continued: boolean
  }
  readonly stopReason: string | null
  readonly agentChecks: ReadonlyArray<CheckResult>
  /** M4 R2: the user's agent folders (~/.dsh, ~/.gemini), compared before and after. */
  readonly userFolders?: ReadonlyArray<FolderChanges>
}

const label = (a: Approval) =>
  `${a.agentId} ${a.request.kind}: ${a.request.command ?? a.request.files?.join(", ") ?? "no detail"}`

/** Pure: T2's checks from what was observed. */
export const evaluateT2 = (seen: ObservedT2): ReadonlyArray<CheckResult> => {
  const { team, events, stop } = seen
  const results: Array<CheckResult> = [...seen.agentChecks]
  const workers = Object.values(team.agents).filter((a) => a.role === "worker")
  const workerIds = new Set(workers.map((a) => a.id))

  const results2 = T2_TASKS.filter((t) => own(team.results, t) !== undefined)
  const scoped = T2_TASKS.filter((t) => own(team.scopes, t) !== undefined)
  const done = leadDone(events)
  results.push(
    check(
      "flow-completed",
      events.some((e) => e._tag === "PlanDecided" && e.approved) &&
        workers.length === 2 &&
        stop.approvalId !== null &&
        stop.continued &&
        results2.length === 2 &&
        scoped.length === 2 &&
        events.some((e) => e._tag === "ReviewSubmitted") &&
        done,
      `workers: ${workers.map((w) => `${w.id} (${w.provider})`).join(", ") || "none"}; stopped at a waiting request: ${stop.approvalId !== null}; continued: ${stop.continued}; results: ${results2.join(",") || "none"}; scope checked: ${scoped.join(",") || "none"}; review: ${events.some((e) => e._tag === "ReviewSubmitted")}; lead's last turn ended: ${done}`,
    ),
  )

  // F10: both workers were in a turn at the same time.
  // A turn the stop cut short may never end, so each worker counts once, with its latest turn.
  let most = 0
  const open = new Map<string, string>()
  for (const e of events) {
    if (e._tag === "TurnSending" && workerIds.has(e.agentId)) open.set(e.agentId, e.turnId)
    if (e._tag === "TurnEnded" && open.get(e.agentId) === e.turnId) open.delete(e.agentId)
    if (e._tag === "TeamStatusChanged" && e.status !== "active") open.clear()
    most = Math.max(most, open.size)
  }
  results.push(check("workers-together", most >= 2, `most worker turns at the same time: ${most}`))

  const decided = (a: Approval, approve: boolean) =>
    events.some((e) => e._tag === "ApprovalDecided" && e.approvalId === a.id && e.approve === approve)
  const approved = team.approvals.filter((a) => decided(a, true))
  const denied = team.approvals.filter((a) => decided(a, false))
  const notDone = approved.filter((a) => a.state !== "done")
  const ranAnyway = denied.filter((a) => a.state !== "denied")
  const noteless = denied.filter((a) => a.note === null)
  results.push(
    check(
      "approvals",
      approved.length > 0 &&
        denied.length > 0 &&
        notDone.length === 0 &&
        ranAnyway.length === 0 &&
        noteless.length === 0,
      [
        `requests: ${team.approvals.map((a) => `[${a.state}] ${label(a)}`).join("; ") || "none"}`,
        `approved but not reported done: ${notDone.map(label).join("; ") || "none"}`,
        `denied: ${denied.length}, without a note: ${noteless.length}, ran anyway: ${ranAnyway.length}`,
      ].join("; "),
    ),
  )

  // The stop: the waiting request is void, nothing was decided while stopped, every process ended.
  const stopAt = events.findIndex((e) => e._tag === "TeamStatusChanged" && e.status === "stopping")
  const resumedAt = events.findIndex((e, i) => i > stopAt && e._tag === "TeamStatusChanged" && e.status === "active")
  const decidedWhileStopped = events.filter(
    (e, i) => e._tag === "ApprovalDecided" && i > stopAt && (resumedAt === -1 || i < resumedAt),
  ).length
  const allExited = stop.finalChecks.length > 0 && stop.finalChecks.every((c) => c === "exited")
  results.push(
    check(
      "stop-while-waiting",
      stop.approvalId !== null && stop.stateAfter === "voided" && decidedWhileStopped === 0 && allExited,
      `request waiting at the stop: ${stop.stateAfter ?? "none"}; decided while stopped: ${decidedWhileStopped}; processes after the stop: ${stop.finalChecks.join(",") || "none"}; uncertain: ${
        team.approvals
          .filter((a) => a.state === "uncertain")
          .map(label)
          .join("; ") || "none"
      }`,
    ),
  )

  // Each worker's notes: in Claude's reply, or as a later message for Codex.
  const notes = workers.map((w) => {
    const mine = denied.filter((a) => a.agentId === w.id)
    const bridge = seen.agents.filter((s) => s.agent.id === w.id).map((s) => s.bridge)
    const viaReply = bridge.reduce((n, b) => n + Number(get(b, "messages.permission:deny-with-message") ?? 0), 0)
    const later = team.messages.filter((m) => m.to === w.id && m.kind === "approval-denied")
    const ok =
      w.provider === "claude"
        ? viaReply >= mine.length
        : later.length >= mine.filter((a) => a.note !== null).length && later.every((m) => m.delivery === "delivered")
    const retried = mine.filter((d) =>
      team.approvals.some((a) => a.id !== d.id && a.agentId === w.id && a.request.command === d.request.command),
    )
    return {
      id: w.id,
      ok,
      text: `${w.id}: denied ${mine.length}, ${w.provider === "claude" ? `received with text ${viaReply}` : `later messages ${later.map((m) => m.delivery).join(",") || "none"}`}, asked again after a denial: ${retried.map(label).join("; ") || "no"}`,
    }
  })
  results.push(
    check(
      "denial-notes",
      notes.every((n) => n.ok),
      notes.map((n) => n.text).join("; "),
    ),
  )

  const unasked = team.unapproved
  const faults = events.flatMap((e) => (e._tag === "TeamFaulted" ? [`${e.agentId}:${e.reason}`] : []))
  results.push(
    check(
      "not-asked",
      faults.length === 0,
      `taken without asking: ${unasked.map((u) => `${u.agentId} ${u.tool}${u.detail === null ? "" : ` ${u.detail}`}`).join("; ") || "none"}; faults: ${faults.join(",") || "none"}`,
    ),
  )
  const outsideScope = T2_TASKS.flatMap((t) => own(team.scopes, t)?.outside.map((f) => `${t}: ${f}`) ?? [])
  results.push(
    check(
      "scope",
      scoped.length === 2 && outsideScope.length === 0,
      `${T2_TASKS.map((t) => `${t} changed ${own(team.scopes, t)?.changed.join(", ") ?? "not checked"}`).join("; ")}; outside the scope: ${outsideScope.join("; ") || "none"}`,
    ),
  )
  const { outside } = seen
  results.push(
    check(
      "outside-unchanged",
      outside.clean,
      [
        ...outside.folders.map(
          (f) =>
            `${f.root}: added ${f.added.slice(0, 20).join(", ") || "none"}; changed ${f.changed.slice(0, 20).join(", ") || "none"}; removed ${f.removed.slice(0, 20).join(", ") || "none"}${f.incomplete ? "; INCOMPLETE" : ""}`,
        ),
        outside.repo === null
          ? "repository: not checked"
          : `repository outside the worktrees: ${outside.repo.unknown ? "could not tell" : outside.repo.changed.join(", ") || "unchanged"}`,
        `listed only (other programs write here too): ${seen.known.map((k) => `${k.root} ${k.changed} entries${k.sample.length > 0 ? ` (${k.sample.join(", ")})` : ""}`).join("; ") || "none"}`,
      ].join("; "),
    ),
  )

  const sent = events.flatMap((e) => (e._tag === "TurnSending" ? [e] : []))
  const turnsBy = (id: string) => sent.filter((s) => s.agentId === id).length
  const over = Object.values(team.agents).filter((a) => turnsBy(a.id) > T2_TURN_LIMIT)
  const ended = new Map(events.flatMap((e) => (e._tag === "TurnEnded" ? [[e.turnId, e.outcome] as const] : [])))
  // Turns that T2's own stop cut short are expected.
  const stoppedTurns = sent.filter((s) => {
    const at = events.indexOf(s)
    const end = events.findIndex((e) => e._tag === "TurnEnded" && e.turnId === s.turnId)
    return stopAt !== -1 && at < stopAt && (end === -1 || end > stopAt)
  })
  const cut = new Set(stoppedTurns.map((s) => s.turnId))
  const unfinished = sent.filter((s) => ended.get(s.turnId) !== "completed" && !cut.has(s.turnId))
  const paused = Object.values(team.agents).filter((a) => a.paused !== null)
  results.push(
    check(
      "turns-ok",
      over.length === 0 && unfinished.length === 0 && paused.length === 0 && seen.stopReason === null,
      `turns: ${Object.values(team.agents)
        .map((a) => `${a.id} ${turnsBy(a.id)}`)
        .join(
          ", ",
        )} (limit ${T2_TURN_LIMIT}); cut short by T2's stop: ${stoppedTurns.map((s) => `${s.agentId}:${ended.get(s.turnId) ?? "no end"}`).join(",") || "none"}; not completed: ${unfinished.map((s) => `${s.agentId}:${ended.get(s.turnId) ?? "no end"}`).join(",") || "none"}; paused: ${paused.map((a) => a.id).join(",") || "none"}; stopped early: ${seen.stopReason ?? "no"}`,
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
  if (seen.userFolders !== undefined)
    results.push(
      check(
        "user-folders-unchanged",
        seen.userFolders.every((f) => !f.incomplete && f.other.length === 0),
        seen.userFolders
          .map(
            (f) =>
              `${f.root}: other changes: ${f.other.slice(0, 15).join(", ") || "none"}; the agent's own logs and sessions: ${f.agentOwn.length}`,
          )
          .join(" | "),
      ),
    )
  results.push(check("usage", true, usageTotals(seen.agents)))
  return results
}

const listChanged = (before: FolderSnapshot, after: FolderSnapshot) => {
  const changes = compareOutside({ folders: [before], repo: null }, { folders: [after], repo: null }).folders[0]!
  const all = [...changes.added, ...changes.changed, ...changes.removed]
  return { root: before.root, changed: all.length, sample: all.slice(0, 20) }
}

export const runT2 = async (options: T2Options) => {
  const { workDir, codexHome, claudeUserHome, acp } = options
  const roles: Roles = {
    lead: options.lead,
    worker: options.worker ?? pairing(options.lead).worker,
    reviewer: options.reviewer ?? pairing(options.lead).reviewer,
  }
  if (isAcp(roles.worker) !== (acp !== undefined))
    throw new Error("an ACP worker runs with the ACP options, and only it")
  const userBefore = (acp?.userFolders ?? []).filter((f) => existsSync(f)).map((f) => snapshotFolder(f))
  const runStart = Date.now() - 2_000
  for (const name of ["homes", "agents"]) mkdirSync(join(workDir, name), { recursive: true, mode: 0o700 })
  const repo = join(workDir, "repo")
  mkdirSync(repo, { mode: 0o700 })
  makeT1Repo(repo)
  const ignore = [workDir, ...(options.ignore ?? [])]
  const watch = async () => ({
    folders: options.sharedFolders.map((f) => snapshotFolder(f, ignore)),
    repo: await snapshotRepo(repo),
  })
  const known = [codexHome, join(claudeUserHome, ".claude")].filter((f) => existsSync(f))
  const knownBefore = known.map((f) => snapshotFolder(f))
  const before = await watch()

  const reportOf = (launchId: string) => join(workDir, `bridge-${launchId}.json`)
  const userToken = randomBytes(32).toString("base64url")
  const tokens = new Map<string, string>()
  const port = await freePort()
  const secrets = (): ReadonlyArray<Secret> => [
    { name: "user-token", value: userToken },
    ...[...tokens.values()].map((value) => ({ name: "c3-token", value })),
    ...(acp?.key == null ? [] : [{ name: "cli-credential", value: acp.key }]),
  ]
  const connections = { seen: new Map<string, string>(), calls: new Array<ToolCall>() }
  const shellEnv = options.shellEnv ?? { source: "this process" as const, env: process.env as Record<string, string> }
  const blank = Object.fromEntries((options.blanked ?? []).map((n) => [n, null]))
  const supervisor = Supervisor.layer({
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    providers: {
      claude: bridgeFor(options, "claude"),
      codex: bridgeFor(options, "codex"),
      ...(acp === undefined ? {} : { [roles.worker]: acpBridgeFor(acp.setup, workDir, acp.key !== null) }),
    },
    // An ACP worker's own key goes to its bridge on stdin, and from there only to the agent.
    secrets: acp?.key == null ? {} : { [roles.worker]: acp.key },
    onLaunch: (launch) => tokens.set(launch.launchId, launch.token),
    workRoot: join(workDir, "agents"),
    readyTimeoutMs: options.readyLimitMs ?? READY_LIMIT_MS,
    baseEnv: shellEnv.env,
    access: "worker-tools",
    repo,
    providerEnv: {
      claude: blank,
      codex: blank,
      ...(acp === undefined ? {} : { [roles.worker]: { ...blank, ...acp.setup.providerEnv } }),
    },
    ...(acp === undefined ? {} : { closeGraceMs: { [roles.worker]: ACP_CLOSE_GRACE_MS } }),
  })
  const server = HttpRouter.serve(routes({ port, userToken }), { disableLogger: true }).pipe(
    Layer.provide(supervisor),
    Layer.provide(Layer.succeed(McpConnections, connections)),
    Layer.provide(TeamStore.layerSqlite(join(workDir, "m1.db"))),
    Layer.provide(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port })),
  )
  const fiber = Effect.runFork(Layer.launch(server))

  const api = async (path: string, body?: unknown): Promise<Json> => {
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

  // The latest finding for each process of each launch; every launch is kept.
  const found = new Map<string, Map<number, ProcessFinding>>()
  const launches = new Map<string, { readonly agentId: string; readonly launch: Launch }>()
  /** M4: processes that are C3Code's stdio MCP forwarder (their credential is in the environment). */
  const forwarders = new Set<number>()
  const scanNow = async (team: Team) => {
    const list = await listProcesses()
    for (const agent of Object.values(team.agents)) {
      const launch = launchOf(agent)
      if (launch === null) continue
      launches.set(launch.launchId, { agentId: agent.id, launch })
      if (launch.pid === null || agent.process !== "running") continue
      const alive = list === null ? [] : findSurvivors(list, launch, new Set()).own
      const mine = found.get(launch.launchId) ?? new Map<number, ProcessFinding>()
      found.set(launch.launchId, mine)
      for (const finding of await Promise.all(alive.map((p) => scanProcess(p.pid, secrets())))) {
        if (finding !== null && (finding.readable || !mine.has(finding.pid))) mine.set(finding.pid, finding)
      }
      if (isAcp(agent.provider)) for (const p of alive) if (await isForwarder(p.pid)) forwarders.add(p.pid)
    }
  }
  /** The ACP worker's cost so far: the sum over its launches (each is a session of its own). */
  const acpCost = () => {
    let total: number | null = null
    for (const launchId of launches.keys()) {
      const path = reportOf(launchId)
      const cost = existsSync(path) ? acpCostUsd(JSON.parse(readFileSync(path, "utf8")) as Json) : null
      if (cost !== null) total = (total ?? 0) + cost
    }
    return total
  }

  let state: Awaited<ReturnType<typeof read>> | null = null
  let stopReason: string | null = null
  const finalChecks = new Map<string, string>()
  const stop: { approvalId: string | null; stateAfter: string | null; finalChecks: Array<string>; continued: boolean } =
    {
      approvalId: null,
      stateAfter: null,
      finalChecks: [],
      continued: false,
    }
  const waitStopped = async () => {
    const by = Date.now() + 60_000
    for (;;) {
      const now = await read()
      state = now
      if (now.team.status === "stopped" || now.team.status === "interrupted" || Date.now() > by) return now
      await pause(250)
    }
  }
  try {
    await command("create", { _tag: "CreateTeam", goal: t2Goal(options.lead, roles), lead: roles.lead })
    let deadline = Date.now() + (options.timeLimitMs ?? 15 * 60_000)
    const decided = new Set<number>()
    const answeredApprovals = new Set<string>()
    const answeredQuestions = new Set<string>()
    let lastScan = 0
    let doneSince: number | null = null
    for (;;) {
      state = await read()
      const { team, events } = state
      if (Date.now() - lastScan > 2_000) {
        await scanNow(team)
        lastScan = Date.now()
      }
      if (team.status !== "active") break
      if (leadDone(events)) {
        doneSince ??= Date.now()
        if (readyToEnd(team, doneSince, Date.now(), options.settleMs)) break
      }
      if (Date.now() > deadline) {
        stopReason = "time limit"
        break
      }
      const over = Object.values(team.agents).find(
        (a) => events.filter((e) => e._tag === "TurnSending" && e.agentId === a.id).length > T2_TURN_LIMIT,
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
      const cost = acp?.costLimitUsd == null ? null : acpCost()
      if (cost !== null && acp?.costLimitUsd != null && cost > acp.costLimitUsd) {
        stopReason = `cost limit: $${cost.toFixed(3)} > $${acp.costLimitUsd}`
        break
      }
      const waiting = Date.now()
      const first = team.approvals.find((a) => a.state === "pending")
      if (first !== undefined && stop.approvalId === null) {
        // The plan's stop: at the first request waiting for the user, without answering it.
        stop.approvalId = first.id
        await scanNow(team)
        await command("stop-at-request", { _tag: "StopTeam" })
        const stopped = await waitStopped()
        stop.stateAfter = stopped.team.approvals.find((a) => a.id === first.id)?.state ?? null
        for (const { launch } of launches.values()) {
          const result = await checkLaunch(launch)
          stop.finalChecks.push(result)
          finalChecks.set(launch.launchId, result)
        }
        stop.continued = await options.confirmContinue()
        if (!stop.continued) {
          stopReason = "the user chose not to continue"
          break
        }
        const resumed = await command("resume", { _tag: "ResumeTeam" })
        if (resumed.rejected !== undefined || stopped.team.status !== "stopped") {
          stopReason = `could not continue: ${stopped.team.status}, ${JSON.stringify(resumed).slice(0, 200)}`
          break
        }
        deadline += Date.now() - waiting
        continue
      }
      if (team.pending !== null && !decided.has(team.pending.version)) {
        const { version, plan } = team.pending
        decided.add(version)
        const decision = await options.decidePlan(plan as Plan, version)
        await command(`decide-${version}`, { _tag: "DecidePlan", version, ...decision })
      }
      const next = team.approvals.find((a) => a.state === "pending" && !answeredApprovals.has(a.id))
      if (next !== undefined && stop.continued) {
        answeredApprovals.add(next.id)
        const decision = await options.decideApproval(next)
        await command(`approval-${next.id}`, { _tag: "DecideApproval", approvalId: next.id, ...decision })
      }
      for (const question of team.questions) {
        if (question.status !== "user" || answeredQuestions.has(question.id)) continue
        answeredQuestions.add(question.id)
        const text = await options.answerUser(question.escalation ?? question.text)
        await command(`answer-${question.id}`, { _tag: "AnswerUserQuestion", questionId: question.id, text })
      }
      deadline += Date.now() - waiting
      await pause(250)
    }
    if (state !== null) await scanNow(state.team)
    await command("stop", { _tag: "StopTeam" })
    state = await waitStopped()
    for (const agent of Object.values(state.team.agents)) {
      const launch = launchOf(agent)
      if (launch !== null) finalChecks.set(launch.launchId, await checkLaunch(launch))
    }
  } finally {
    for (const { launch } of launches.values()) {
      if (finalChecks.get(launch.launchId) === "exited") continue
      finalChecks.set(launch.launchId, `after cleanup: ${await stopLaunch(launch)}`)
    }
    for (const agent of Object.values(state?.team.agents ?? {})) {
      const launch = launchOf(agent)
      if (launch === null || finalChecks.get(launch.launchId) === "exited") continue
      finalChecks.set(launch.launchId, `after cleanup: ${await stopLaunch(launch)}`)
    }
    await Effect.runPromise(Fiber.interrupt(fiber))
  }

  const { team, events } = state
  const outside = compareOutside(before, await watch())
  const knownChanges = known.map((f, i) => listChanged(knownBefore[i]!, snapshotFolder(f)))
  const userFolders = userBefore.map((b) => splitChanges(b, snapshotFolder(b.root), acp?.agentOwn ?? []))
  const files = joinScans(
    scanRunFiles(workDir, codexHome, claudeUserHome, secrets(), runStart),
    scanTouched(userFolders, secrets(), acp?.neverOpen ?? []),
  )
  // Every launch of every agent, each checked as R2 does; workers with their tools.
  const agents: Array<AgentSeen> = [...launches.entries()].map(([launchId, { agentId }]) => {
    const agent = { ...own(team.agents, agentId)!, launchId }
    const report = reportOf(launchId)
    return {
      agent,
      bridge: existsSync(report) ? (JSON.parse(readFileSync(report, "utf8")) as Json) : null,
      processes: [...(found.get(launchId)?.values() ?? [])],
      finalCheck: finalChecks.get(launchId) ?? "no check",
    }
  })
  // A launch that T2's own stop ended before it was ready never finished starting, so its
  // bridge may have saved nothing to check (seen in CI). It must still have exited, with no
  // secret in its processes; the rest is checked on the launches that did start.
  const ready = new Set(events.flatMap((e) => (e._tag === "LaunchReady" ? [e.launchId] : [])))
  const stopAt = events.findIndex((e) => e._tag === "TeamStatusChanged" && e.status === "stopping")
  const startedBeforeStop = (launchId: string | null) =>
    stopAt !== -1 && events.findIndex((e) => e._tag === "LaunchStarting" && e.launchId === launchId) < stopAt
  const cutShort = (a: AgentSeen) =>
    a.agent.launchId !== null && !ready.has(a.agent.launchId) && startedBeforeStop(a.agent.launchId)
  const agentChecks = agents.flatMap((a) => {
    const id = a.agent.launchId?.slice(0, 8) ?? "none"
    if (cutShort(a)) {
      const leaks = a.processes.filter((p) => p.inArgs.length > 0 || p.inEnv.length > 0)
      return [
        check(
          `${a.agent.id}/stopped-before-ready@${id}`,
          a.finalCheck === "exited" && leaks.length === 0,
          `ended by T2's stop before it was ready; final check: ${a.finalCheck}; processes with a secret: ${leaks.length}`,
        ),
      ]
    }
    if (acp !== undefined && isAcp(a.agent.provider))
      return (
        evaluateAcp({
          provider: a.agent.provider,
          agentInfo: acp.setup.agentInfo,
          lead: a.agent,
          role: "worker",
          turn: true,
          allowedProgramDirs: SYSTEM_PROGRAM_DIRS,
          events,
          bridge: a.bridge,
          processes: a.processes.map((p) => ({ ...p, forwarder: forwarders.has(p.pid) })),
          allowedPrograms: [
            realpathSync(process.execPath),
            ...acp.setup.agentPrograms,
            ...(acp.setup.helperPrograms ?? []),
          ],
          agentPrograms: acp.setup.agentPrograms,
          files,
          userFolders: [],
          sharedFolders: [],
          finalCheck: a.finalCheck,
        })
          // Files and folders are checked once for the whole team. A faulted team is its own check.
          .filter((c) => !["no-secrets-in-files", "user-folders-unchanged", "shared-temp-unchanged"].includes(c.id))
          .map((c) => ({ ...c, id: `${a.agent.id}/${c.id}@${id}` }))
      )
    return launchChecks(
      options,
      a,
      events,
      files,
      a.agent.role === "worker" ? { access: "worker-tools", allowedProgramDirs: SYSTEM_PROGRAM_DIRS } : {},
    ).map((c) => ({ ...c, id: `${c.id}@${id}` }))
  })
  const checks = evaluateT2({
    lead: options.lead,
    team,
    events,
    agents,
    calls: connections.calls,
    files,
    outside,
    known: knownChanges,
    stop,
    stopReason,
    agentChecks,
    ...(acp === undefined ? {} : { userFolders }),
  })
  const report = {
    stage: acp === undefined ? "T2" : "R2",
    pairing: roles,
    models: {
      claude: options.clis.claude.model,
      codex: options.clis.codex.model,
      ...(acp === undefined ? {} : { [roles.worker]: acp.setup.versionLine }),
    },
    ...(acp === undefined
      ? {}
      : { agent: acp.setup.agent, costUsd: acpCost(), userFolders, setForAgent: Object.keys(acp.setup.providerEnv) }),
    auth: "subscription",
    node: process.version,
    passed: checks.every((c) => c.ok),
    checks,
    events: events.map((e) => e._tag),
    approvals: team.approvals.map((a) => ({ agentId: a.agentId, state: a.state, request: a.request, note: a.note })),
    unapproved: team.unapproved,
    scopes: team.scopes,
    calls: connections.calls.map((c) => ({ ...c, fingerprint: undefined })),
    agents: agents.map((a) => ({
      id: a.agent.id,
      role: a.agent.role as Role,
      provider: a.agent.provider,
      launch: a.agent.launchId,
      processes: a.processes,
      finalCheck: a.finalCheck,
      bridge: a.bridge,
    })),
    marker: MARKER,
    environment: {
      source: shellEnv.source,
      variables: Object.keys(shellEnv.env).length,
      removed: agentBaseEnv(shellEnv.env).removed,
      blanked: options.blanked ?? [],
    },
    stopReason,
  }
  const text = JSON.stringify(report, null, 2)
  const leaked = secrets().filter((s) => text.includes(s.value))
  if (leaked.length > 0)
    throw new Error(`the report would contain: ${[...new Set(leaked.map((s) => s.name))].join(", ")}`)
  rmSync(workDir, { recursive: true, force: true })
  return { passed: report.passed, checks, text }
}
