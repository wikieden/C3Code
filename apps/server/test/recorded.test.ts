/**
 * Recorded lines (M8, your decision on M5 deviation 3.3): every line real Claude Code 2.1.337,
 * Codex 0.174.0 and dsh 0.2.2-rc.5 (through C3Code's ACP bridge) sent in M8's passing runs, fed through C3Code's adapters in order, launch
 * by launch, with C3Code's own replies (turns, approvals) applied as they were sent. No line
 * may be unknown or a fault, and every launch must get ready and end its turns. The M5 replays
 * (test/replays) stay as they were built: they replay whole teams, which real runs cannot.
 *
 * The fixtures come from test/recorded/make.ts. After a CLI upgrade, make one from a new real
 * run and run this test.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { Adapter, AgentSignal, Hello } from "../src/runtime/chat/adapterKit.ts"
import { acp } from "../src/runtime/chat/acpAdapter.ts"
import { claude, codex } from "../src/runtime/chat/realAdapters.ts"
import type { Entry } from "./recorded/make.ts"

const DIR = join(import.meta.dirname, "recorded")
const files = readdirSync(DIR).filter((f) => f.endsWith(".jsonl"))

const launchesOf = (file: string) => {
  const [, ...rest] = readFileSync(join(DIR, file), "utf8").trim().split("\n")
  const launches = new Map<string, Array<Entry>>()
  for (const line of rest) {
    const entry = JSON.parse(line) as Entry
    const key = `${entry.agent}#${entry.launch}`
    launches.set(key, [...(launches.get(key) ?? []), entry])
  }
  return launches
}

interface Outcome {
  readonly faults: ReadonlyArray<{ readonly at: number; readonly reason: string; readonly line: string }>
  readonly signals: ReadonlyArray<AgentSignal["type"]>
  readonly turns: number
  readonly unknownReplies: ReadonlyArray<string>
}

/** Plays one launch through a fresh adapter, as the supervisor would. */
export const play = (entries: ReadonlyArray<Entry>): Outcome => {
  const hello = JSON.parse(entries.find((e) => e.dir === "to")!.text) as Hello & { kind: string }
  const make = { claude, codex, dsh: acp }[entries[0]!.provider]
  const adapter: Adapter = make({ access: hello.access ?? "none" })
  const faults: Array<{ at: number; reason: string; line: string }> = []
  const signals: Array<AgentSignal["type"]> = []
  const unknownReplies: Array<string> = []
  /** Codex: the JSON-RPC id of each request that became an `ask`, to match C3Code's replies. */
  const askByRpcId = new Map<number | string, string>()
  let turns = 0
  entries.forEach((entry, at) => {
    const value = JSON.parse(entry.text) as Record<string, any>
    if (entry.dir === "to") {
      if (value.kind === "hello") adapter.hello(value as unknown as Hello)
      else if (value.kind === "turn") {
        turns++
        adapter.turn(value.turnId, [])
      } else if (value.kind === "permission")
        adapter.answer(value.id, value.behavior === "allow", value.message ?? null)
      else if (value.kind === "reply") {
        const key = askByRpcId.get(value.message.id)
        const decision = value.message.result?.decision
        if (key === undefined) unknownReplies.push(entry.text)
        else if (decision === "cancel") adapter.cancel(key)
        else adapter.answer(key, decision === "accept", null)
      } else unknownReplies.push(entry.text)
      return
    }
    for (const signal of adapter.decode(entry.text)) {
      signals.push(signal.type)
      if (signal.type === "fault") faults.push({ at, reason: signal.reason, line: entry.text.slice(0, 300) })
      if (signal.type === "ask" && value.kind === "rpc") askByRpcId.set(value.message.id, signal.key)
    }
  })
  return { faults, signals, turns, unknownReplies }
}

describe("recorded lines from real CLIs (M8)", () => {
  it("has fixtures for the three pairings", () => {
    expect(files.toSorted()).toEqual(["claude-codex.jsonl", "claude-dsh-codex.jsonl", "codex-claude.jsonl"])
  })

  for (const file of files) {
    describe(file, () => {
      for (const [launch, entries] of launchesOf(file)) {
        it(`${launch} (${entries[0]!.provider}, ${entries.length} lines): every line is known`, () => {
          const outcome = play(entries)
          expect(outcome.faults).toEqual([])
          expect(outcome.unknownReplies).toEqual([])
          expect(outcome.signals).toContain("ready")
          // Every turn C3Code started ended, except perhaps the last: C3Code ends a launch after
          // its delivery, and every launch at the team's stop, which cuts that turn short.
          const ended = outcome.signals.filter((s) => s === "ended").length
          expect(ended).toBeGreaterThanOrEqual(outcome.turns - 1)
          expect(ended).toBeLessThanOrEqual(outcome.turns)
        })
      }
    })
  }

  it("would catch a line C3Code does not know", () => {
    const [, entries] = [...launchesOf("codex-claude.jsonl")].find(([, e]) => e[0]!.provider === "claude")!
    const changed: Array<Entry> = [
      ...entries,
      { ...entries[0]!, dir: "from", text: JSON.stringify({ kind: "sdk", message: { type: "brand_new_kind" } }) },
    ]
    expect(play(changed).faults.length).toBeGreaterThan(0)
  })

  it("would catch a line from dsh's bridge that C3Code does not know", () => {
    const [, entries] = [...launchesOf("claude-dsh-codex.jsonl")].find(([, e]) => e[0]!.provider === "dsh")!
    const changed: Array<Entry> = [
      ...entries,
      { ...entries[0]!, dir: "from", text: JSON.stringify({ kind: "brand-new" }) },
    ]
    expect(play(changed).faults.length).toBeGreaterThan(0)
  })
})
