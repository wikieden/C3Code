/** What every real agent is told when it starts. */
import { describe, expect, it } from "vitest"
import { SCOPE_DESCRIPTION } from "@c3code/contracts"
import { instructionsFor, terminalInstructions } from "../src/runtime/prompts.ts"

const ROLES = ["lead", "worker", "reviewer"] as const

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

  it("tell a lead in a terminal how to write a task's scope", () => {
    expect(terminalInstructions("lead", ["claude"])).toContain(SCOPE_DESCRIPTION)
  })
})
