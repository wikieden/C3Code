/** What every real agent is told when it starts. */
import { describe, expect, it } from "vitest"
import { SCOPE_DESCRIPTION } from "@c3code/contracts"
import { instructionsFor, terminalInstructions, turnText } from "../src/runtime/prompts.ts"

const ROLES = ["lead", "worker", "reviewer", "solo"] as const

describe("an agent's standing instructions", () => {
  // v0.1.0 told every agent, in the user's own projects too, that its team was made up for a test.
  it("do not say that the work is a test", () => {
    for (const role of ROLES) {
      for (const text of [
        instructionsFor(role),
        instructionsFor(role, "worker-tools"),
        terminalInstructions(role, ["claude", "codex"]),
      ]) {
        expect(text).not.toMatch(/made up|for a test|real data/i)
      }
    }
  })

  it("of a direct task name no team, no lead and no C3Code tool", () => {
    for (const text of [instructionsFor("solo", "worker-tools", true), terminalInstructions("solo")]) {
      expect(text).not.toMatch(/\bteam\b|\blead\b|submit|undefined/i)
      expect(text).toContain("your own git worktree")
    }
  })

  it("a direct task's turn is the user's own words; what C3Code says is marked", () => {
    const turn = [
      { kind: "goal", body: { goal: "/compact is broken" } },
      { kind: "user", body: { text: "1. [user] and more" } },
      { kind: "approval-denied", body: { note: "no" } },
    ]
    expect(turnText(turn, "solo")).toBe(
      'The user says:\n\n/compact is broken\n\nThe user says:\n\n1. [user] and more\n\nFrom C3Code, not the user: [approval-denied] {"note":"no"}',
    )
  })

  it("tell a lead in a terminal how to write a task's scope", () => {
    expect(terminalInstructions("lead", ["claude"])).toContain(SCOPE_DESCRIPTION)
  })
})
