/**
 * Makes the recorded-lines fixtures (M8, your decision on M5 deviation 3.3) from real runs:
 *
 *   node apps/server/test/recorded/make.ts <run folder> [<run folder> ...]
 *
 * Each run folder is one M8 real run (work/m8-e2e/runs/<pairing>-<time>, ignored by Git). Its
 * raw.jsonl holds every line between C3Code and each agent's bridge, with C3Code's credential
 * already removed. This keeps the Claude Code, Codex and dsh (ACP bridge) lines, in order, per launch, and:
 *
 * - replaces the run's folder with {{run}} and the user's home with {{home}};
 * - replaces values no adapter reads and that say something about the account or are opaque:
 *   `signature` (Claude's thinking), `encrypted_content`, `planType`;
 * - refuses to write a file that still holds "/Users/", or any value of a credential variable
 *   (by name: API_KEY, TOKEN, SECRET, PASSWORD) in this process's environment.
 *
 * test/recorded.test.ts feeds the lines through C3Code's adapters. When a CLI is upgraded,
 * a new real run made into a fixture shows whether C3Code still knows every line it sends.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { TESTED_CLIS } from "../../src/runtime/providers/tested.ts"

type Json = null | boolean | number | string | Array<Json> | { [key: string]: Json }

const OPAQUE: Readonly<Record<string, string>> = {
  signature: "[signature]",
  encrypted_content: "[encrypted]",
  planType: "[plan]",
}

export interface Entry {
  readonly agent: string
  readonly provider: "claude" | "codex" | "dsh"
  /** 1 for the agent's first launch. */
  readonly launch: number
  readonly dir: "to" | "from"
  readonly text: string
}

const clean = (value: Json, swap: (text: string) => string): Json => {
  if (typeof value === "string") return swap(value)
  if (Array.isArray(value)) return value.map((v) => clean(v, swap))
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, Object.hasOwn(OPAQUE, k) ? OPAQUE[k]! : clean(v, swap)]),
    )
  }
  return value
}

/** Claude Code also names folders by their path with "/" and "." as "-". */
const dashed = (path: string) => path.replaceAll(/[/.]/g, "-")

export const fixtureOf = (runDir: string) => {
  const record = JSON.parse(readFileSync(join(runDir, "record.json"), "utf8")) as {
    readonly team: { readonly agents: Readonly<Record<string, { readonly provider: string }>> }
  }
  const home = homedir()
  const run = resolve(runDir)
  const swap = (text: string) =>
    text
      .replaceAll(run, "{{run}}")
      .replaceAll(home, "{{home}}")
      .replaceAll(dashed(run), "{{run-dashed}}")
      .replaceAll(dashed(home), "{{home-dashed}}")
  const launches = new Map<string, number>()
  const perAgent = new Map<string, number>()
  const entries: Array<Entry> = []
  for (const raw of readFileSync(join(runDir, "raw.jsonl"), "utf8").split("\n")) {
    if (raw.trim() === "") continue
    const row = JSON.parse(raw) as { agent_id: string; launch_id: string; direction: string; text: string }
    if (row.direction !== "to-agent" && row.direction !== "from-agent") continue
    const provider = record.team.agents[row.agent_id]?.provider
    if (provider !== "claude" && provider !== "codex" && provider !== "dsh") continue
    if (!launches.has(row.launch_id)) {
      const n = (perAgent.get(row.agent_id) ?? 0) + 1
      perAgent.set(row.agent_id, n)
      launches.set(row.launch_id, n)
    }
    entries.push({
      agent: row.agent_id,
      provider,
      launch: launches.get(row.launch_id)!,
      dir: row.direction === "to-agent" ? "to" : "from",
      text: JSON.stringify(clean(JSON.parse(row.text) as Json, swap)),
    })
  }
  const header = { recorded: 1, run: basename(run), cli: TESTED_CLIS }
  return [JSON.stringify(header), ...entries.map((e) => JSON.stringify(e))].join("\n") + "\n"
}

/** Why the text must not be written, or null. Names only, never a value. */
export const leakIn = (text: string, env: Readonly<Record<string, string | undefined>>) => {
  const user = homedir().split("/").at(-1) ?? ""
  if (text.includes("/Users/") || text.includes("-Users-")) return "a path under /Users/"
  if (user.length >= 3 && text.toLowerCase().includes(user.toLowerCase())) return "the user's name"
  for (const [name, value] of Object.entries(env)) {
    if (/(API_?KEY|TOKEN|SECRET|PASSWORD)/i.test(name) && value !== undefined && value.length >= 8) {
      if (text.includes(value)) return `the value of ${name}`
    }
  }
  return null
}

if (import.meta.main) {
  for (const dir of process.argv.slice(2)) {
    const text = fixtureOf(dir)
    const leak = leakIn(text, process.env)
    if (leak !== null) throw new Error(`${dir}: not written, it holds ${leak}`)
    const out = join(import.meta.dirname, `${basename(resolve(dir)).replace(/-\d{4}-\d{2}-\d{2}T.*$/, "")}.jsonl`)
    writeFileSync(out, text)
    console.log(`${out}: ${text.split("\n").length - 2} lines`)
  }
}
