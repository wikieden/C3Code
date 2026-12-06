/**
 * Makes replay files (src/replay/replay.ts) from one simulated run (M5 decision 2, option A:
 * "rebuilt, not recorded"). No model ran: the lines are those of the real bridges with fake
 * CLIs behind them.
 *
 * - Claude and Codex agents, "bridge" level: what C3Code saved in `raw_messages`, per launch.
 * - dsh agents, "acp" level: what the tee (tee.ts) saw between the real ACP bridge and the
 *   agent, with the agent's MCP calls from `raw_messages` put in by time.
 *
 * Values that change between runs become placeholders. A file that still holds the run's
 * folder or a credential is not written.
 */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { type Header, type Json, MCP_URL, type Step, UUID } from "../../src/replay/replay.ts"

export const LABEL = "rebuilt, not recorded"

interface Row {
  readonly agent_id: string
  readonly launch_id: string
  readonly direction: "to-agent" | "from-agent" | "mcp-call" | "mcp-result"
  readonly at: string
  readonly text: string
}

export interface RecordOptions {
  readonly dbPath: string
  /** The test's folder (World.dir): agents run in `<dir>/agents/team/<agentId>`. */
  readonly worldDir: string
  /** Where tee.ts wrote the ACP lines of dsh agents. */
  readonly teeDir: string | null
  readonly outDir: string
  /** Credentials of the run, which no file may hold. */
  readonly secrets: ReadonlyArray<string>
}

/** Pairs each MCP call with its result; the fakes call one at a time. */
const calls = (rows: ReadonlyArray<Row>) => {
  const out: Array<{ readonly at: string; readonly step: Step }> = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    if (row.direction !== "mcp-call") continue
    const result = rows[i + 1]
    if (result?.direction !== "mcp-result") throw new Error(`an MCP call without its result: ${row.text}`)
    const call = JSON.parse(row.text) as { tool: string; params: Json }
    out.push({ at: row.at, step: { call, result: JSON.parse(result.text) as Json } })
  }
  return out
}

/** Bridge level: the launch's saved lines in order. */
const bridgeSteps = (rows: ReadonlyArray<Row>): Array<Step> => {
  const steps: Array<Step> = []
  const paired = calls(rows)
  let call = 0
  for (const row of rows) {
    if (row.direction === "to-agent") steps.push({ to: JSON.parse(row.text) as Json })
    else if (row.direction === "from-agent") steps.push({ from: JSON.parse(row.text) as Json })
    else if (row.direction === "mcp-call") steps.push(paired[call++]!.step)
  }
  return steps
}

/**
 * ACP level: the tee's lines in the order the tee wrote them, with the calls put in by time.
 * Lines often share a millisecond, so the tee's own order is kept as it is: sorting them by
 * time once put an answer after the request that waited for it.
 */
const acpSteps = (teeFile: string, rows: ReadonlyArray<Row>): Array<Step> => {
  const lines = readFileSync(teeFile, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as { at: string; direction: "to" | "from"; text: string })
  const pending = calls(rows)
  const steps: Array<Step> = []
  let call = 0
  for (const line of lines) {
    // A line to the agent comes before a call made at the same time; one from it, after.
    while (
      call < pending.length &&
      (pending[call]!.at < line.at || (pending[call]!.at === line.at && line.direction === "from"))
    ) {
      steps.push(pending[call++]!.step)
    }
    steps.push(line.direction === "to" ? { to: JSON.parse(line.text) } : { from: JSON.parse(line.text) })
  }
  for (; call < pending.length; call++) steps.push(pending[call]!.step)
  return steps
}

/** Puts placeholders in place of what changes between runs. */
const normalizer = (cwd: string, realcwd: string) => {
  const ids = new Map<string, string>()
  const text = (value: string) =>
    value
      .split(realcwd)
      .join("{{realcwd}}")
      .split(cwd)
      .join("{{cwd}}")
      .replace(MCP_URL, "{{mcpUrl}}")
      .replace(UUID, (id) => {
        if (!ids.has(id)) ids.set(id, `{{u${ids.size + 1}}}`)
        return ids.get(id)!
      })
  const walk = (value: Json): Json => {
    if (typeof value === "string") return text(value)
    if (Array.isArray(value)) return value.map(walk)
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]))
    }
    return value
  }
  return (step: Step): Step => {
    if ("to" in step) return { to: walk(step.to) }
    if ("from" in step) return { from: walk(step.from) }
    return { call: { tool: step.call.tool, params: walk(step.call.params) }, result: walk(step.result) }
  }
}

/** Writes one file per launch; returns the files written. */
export const record = (options: RecordOptions): ReadonlyArray<string> => {
  const db = new DatabaseSync(options.dbPath, { readOnly: true })
  const rows = db
    .prepare("SELECT agent_id, launch_id, direction, at, text FROM raw_messages ORDER BY id")
    .all() as unknown as Array<Row>
  const { team } = db.prepare("SELECT team FROM projections WHERE team_id = 'team'").get() as { team: string }
  db.close()
  const agents = (JSON.parse(team) as { agents: Record<string, { provider: string }> }).agents

  mkdirSync(options.outDir, { recursive: true })
  const realDir = realpathSync(options.worldDir)
  const written: Array<string> = []
  const launches = new Map<string, Array<string>>()
  for (const row of rows) {
    const list = launches.get(row.agent_id) ?? []
    if (!list.includes(row.launch_id)) list.push(row.launch_id)
    launches.set(row.agent_id, list)
  }
  for (const [agentId, ids] of launches) {
    const provider = agents[agentId]!.provider
    const level = provider === "dsh" ? "acp" : "bridge"
    const cwd = join(options.worldDir, "agents", "team", agentId)
    const realcwd = join(realDir, "agents", "team", agentId)
    ids.forEach((launchId, i) => {
      const launch = i + 1
      const mine = rows.filter((r) => r.launch_id === launchId)
      const raw =
        level === "acp" ? acpSteps(join(options.teeDir!, `${agentId}.${launch}.tee.jsonl`), mine) : bridgeSteps(mine)
      const normalize = normalizer(cwd, realcwd)
      const header: Header = { replay: 1, label: LABEL, provider, agentId, launch, level }
      const body = [header, ...raw.map(normalize)].map((line) => JSON.stringify(line)).join("\n")
      // Nothing of the run's machine or credentials may be left.
      for (const leak of [options.worldDir, realDir, ...options.secrets.filter((s) => s.length >= 8)]) {
        if (body.includes(leak)) throw new Error(`${agentId}.${launch}: still holds ${leak.slice(0, 12)}…`)
      }
      if (/Bearer (?!\[REDACTED\])/.test(body)) throw new Error(`${agentId}.${launch}: holds a bearer token`)
      const file = join(options.outDir, `${agentId}.${launch}.jsonl`)
      writeFileSync(file, `${body}\n`)
      written.push(file)
    })
  }
  return written
}
