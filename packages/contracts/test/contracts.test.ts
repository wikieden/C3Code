/**
 * The decoding rules of c3code-approach 3.2 that live in the contracts. Rules 2 and 3 (raw
 * agent messages kept as received) are tested in apps/server/test/raw-messages.test.ts.
 */
import { describe, expect, it } from "@effect/vitest"
import * as Context from "effect/Context"
import * as Rpc from "effect/rpc/Rpc"
import * as Schema from "effect/Schema"
import { readFileSync } from "node:fs"
import { AgentTools, C3Rpcs, Event, StrictParse, TeamView, UserRequest } from "../src/index.ts"
import { contractsJsonSchemaText } from "../src/jsonSchema.ts"

const decodes = <S extends Schema.Top>(schema: S, value: unknown) =>
  Schema.decodeUnknownExit(schema as never, StrictParse)(value)._tag === "Success"

const task = { taskId: "count", goal: "count words", scope: ["src/count"], doneWhen: "it works", provider: "claude" }
const request = {
  teamId: "team",
  requestId: "r1",
  command: { _tag: "CreateTeam", goal: "build", lead: "claude" },
}

describe("rule 1: commands decode strictly", () => {
  it("every RPC sets strict parse options", () => {
    const names = [...C3Rpcs.requests.keys()]
    expect(names.length).toBeGreaterThan(0)
    for (const [name, rpc] of C3Rpcs.requests) {
      const options = Context.get(rpc.annotations, Rpc.ParseOptions)
      expect({ name, onExcessProperty: options.onExcessProperty }).toEqual({ name, onExcessProperty: "error" })
    }
  })

  it("an RPC without parameters rejects any field", () => {
    for (const name of ["ListTeams", "ListProviders"] as const) {
      const payload = C3Rpcs.requests.get(name)!.payloadSchema
      expect({ name, empty: decodes(payload, {}), extra: decodes(payload, { extra: 1 }) }).toEqual({
        name,
        empty: true,
        extra: false,
      })
    }
  })

  it("rejects unknown fields at every level of a user request", () => {
    expect(decodes(UserRequest, request)).toBe(true)
    expect(decodes(UserRequest, { ...request, extra: 1 })).toBe(false)
    expect(decodes(UserRequest, { ...request, command: { ...request.command, approved: true } })).toBe(false)
  })

  it("rejects unknown fields inside a nested task contract", () => {
    const plan = { tasks: [task], reviewer: null }
    const propose = AgentTools.propose_plan.parameters
    expect(decodes(propose, { requestId: "x1", plan })).toBe(true)
    expect(decodes(propose, { requestId: "x1", plan, agentId: "lead" })).toBe(false)
    expect(decodes(propose, { requestId: "x1", plan: { ...plan, approved: true } })).toBe(false)
    expect(decodes(propose, { requestId: "x1", plan: { ...plan, tasks: [{ ...task, deniedPaths: [] }] } })).toBe(false)
  })

  it("every MCP tool's parameters reject an identity field", () => {
    for (const [name, tool] of Object.entries(AgentTools)) {
      expect({ name, ok: decodes(tool.parameters, { requestId: "x1", agentId: "lead" }) }).toEqual({ name, ok: false })
    }
  })
})

describe("rule 5: an unknown stored event stops processing", () => {
  it("does not decode an unknown event type or an unknown field", () => {
    expect(decodes(Event, { _tag: "TeamCreated", goal: "g", lead: "claude" })).toBe(true)
    expect(decodes(Event, { _tag: "TeamRenamed", name: "x" })).toBe(false)
    expect(decodes(Event, { _tag: "TeamCreated", goal: "g", lead: "claude", owner: "x" })).toBe(false)
  })

  it("does not decode a projection with an unknown status", () => {
    const team = Schema.decodeSync(TeamView)({
      exists: true,
      goal: "g",
      status: "active",
      planVersion: 0,
      pending: null,
      approved: null,
      agents: {},
      questions: [],
      results: {},
      review: null,
      messages: [],
      faults: [],
      approvals: [],
      unapproved: [],
      worktrees: {},
      scopes: {},
    })
    expect(decodes(TeamView, { ...team, status: "paused" })).toBe(false)
  })
})

describe("rule 6: JSON Schema export", () => {
  it("matches the committed file (run `pnpm --filter @c3code/contracts json-schema` after a change)", () => {
    const committed = readFileSync(new URL("../schema/c3code.schema.json", import.meta.url), "utf8")
    expect(contractsJsonSchemaText()).toBe(committed)
  })

  it("forbids extra properties in commands", () => {
    const text = contractsJsonSchemaText()
    expect(text).toContain('"additionalProperties": false')
    expect(text).toContain("doneWhen")
  })
})
