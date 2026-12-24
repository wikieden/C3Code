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

const messageOk = (message: string) =>
  decodes(UserRequest, user({ _tag: "SaveResult", branch: "work", newFiles: [], message }))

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
      git: null,
      effects: [],
    })
    expect(decodes(TeamView, { ...team, status: "paused" })).toBe(false)
  })
})

const user = (command: object) => ({ teamId: "team", requestId: "r1", command })

describe("M6: the Git layer's contracts decode strictly", () => {
  it("DecidePlan works with and without acknowledged warnings, and rejects an unknown warning", () => {
    const decide = { _tag: "DecidePlan", version: 1, approve: true, note: null }
    expect(decodes(UserRequest, user(decide))).toBe(true)
    expect(decodes(UserRequest, user({ ...decide, acknowledged: ["uncommitted-changes", "lfs"] }))).toBe(true)
    expect(decodes(UserRequest, user({ ...decide, acknowledged: ["everything"] }))).toBe(false)
  })

  it("every new user command rejects unknown fields", () => {
    const commands = [
      { _tag: "AcceptOutOfScope", taskId: "api" },
      { _tag: "ConfirmUnapproved", taskId: "api" },
      { _tag: "ReworkTask", taskId: "api", note: "again" },
      { _tag: "ResolveConflict", by: "user" },
      { _tag: "MarkResolved" },
      { _tag: "RetryGitStep", rerecord: true },
      { _tag: "SaveResult", branch: "c3/result", newFiles: ["src/a.txt"] },
    ]
    for (const command of commands) {
      expect({ command, ok: decodes(UserRequest, user(command)) }).toEqual({ command, ok: true })
      expect({ command, ok: decodes(UserRequest, user({ ...command, approved: true })) }).toEqual({
        command,
        ok: false,
      })
    }
  })

  it("SaveResult refuses branch names that are not plain", () => {
    for (const branch of ["-x", "a..b", "a b", "", "x".repeat(101)]) {
      expect({ branch, ok: decodes(UserRequest, user({ _tag: "SaveResult", branch, newFiles: [] })) }).toEqual({
        branch,
        ok: false,
      })
    }
  })

  it("SaveResult takes a commit message with some words and no control characters", () => {
    for (const message of ["Fix the typo", "修一个错字\n\n\t- 说明", "-m"])
      expect({ message, ok: messageOk(message) }).toMatchObject({ ok: true })
    for (const message of ["", " \n ", "a\u0000b", "a\u001b[31m", "x".repeat(4001)])
      expect({ message, ok: messageOk(message) }).toMatchObject({ ok: false })
  })

  it("the lead's new tools take no identity and no extra fields", () => {
    expect(decodes(AgentTools.request_rework.parameters, { requestId: "x1", taskId: "api", note: "n" })).toBe(true)
    expect(
      decodes(AgentTools.request_rework.parameters, { requestId: "x1", taskId: "api", note: "n", by: "user" }),
    ).toBe(false)
    expect(decodes(AgentTools.propose_resolution.parameters, { requestId: "x1", text: "keep both" })).toBe(true)
  })

  it("a stored M6 event with an unknown field stops processing", () => {
    const merged = { _tag: "MergeRecorded", entries: [], commit: "a".repeat(40), newFiles: [], newFilesComplete: true }
    expect(decodes(Event, merged)).toBe(true)
    expect(decodes(Event, { ...merged, verified: true })).toBe(false)
    expect(decodes(Event, { ...merged, commit: "main" })).toBe(false)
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
