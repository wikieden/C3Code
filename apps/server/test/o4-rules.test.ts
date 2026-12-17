/**
 * O4: the team rules for what a terminal agent's hooks report. Only a hook (or the user) ends
 * a turn and allows typing; a question that is open and text the user typed both hold the next
 * message back; reports from another session, or about an earlier prompt, change nothing.
 */
import { describe, expect, it } from "vitest"
import { type Actor, type Command, type HookFact, HOOK_SILENCE_MS, type HookSetup } from "@c3code/contracts"
import { decide, emptyTeam, evolve, shownActivity, type Team } from "@c3code/core"
import { capabilitiesOf } from "../src/runtime/providers/index.ts"

const context = { capabilities: capabilitiesOf() }
const user: Actor = { _tag: "User" }
const system: Actor = { _tag: "System" }
const lead = { agentId: "lead", launchId: "launch" } as const
const AT = "2026-12-16T10:00:00.000Z"

const apply = (team: Team, actor: Actor, command: Command) => {
  const decision = decide(team, actor, command, context)
  if (decision._tag === "Rejected") throw new Error(decision.reason)
  return decision.events.reduce(evolve, team)
}
const reject = (team: Team, actor: Actor, command: Command) => {
  const decision = decide(team, actor, command, context)
  return decision._tag === "Rejected" ? decision.reason : null
}
const events = (team: Team, fact: HookFact) => {
  const decision = decide(team, system, { _tag: "RecordHook", ...lead, at: AT, fact }, context)
  if (decision._tag === "Rejected") throw new Error(decision.reason)
  return decision.events.map((e) => e._tag)
}
const hook = (team: Team, ...facts: ReadonlyArray<HookFact>) =>
  facts.reduce((t, fact) => apply(t, system, { _tag: "RecordHook", ...lead, at: AT, fact }), team)
/** Whether this command asks for the waiting message to be typed. */
const sends = (team: Team, actor: Actor, command: Command) => {
  const decision = decide(team, actor, command, context)
  return decision._tag === "Accepted" && decision.intents.some((i) => i._tag === "SendTurn")
}

const session = "s1"
const start: HookFact = { _tag: "Session", session, switched: false }
const prompt = (id: string | null = "p1"): HookFact => ({ _tag: "Prompt", session, prompt: id })
const end = (id: string | null = "p1", outcome: "completed" | "failed" | "interrupted" = "completed"): HookFact => ({
  _tag: "TurnEnd",
  session,
  prompt: id,
  outcome,
})
const ask = (waitingFor: "permission" | "question" = "permission", tool: string | null = "Bash"): HookFact => ({
  _tag: "Ask",
  session,
  waitingFor,
  tool,
})

/** A terminal launch whose program runs with its first turn on its command line. */
const launched = (hooks: HookSetup = "installed") => {
  let team = apply(emptyTeam, user, { _tag: "CreateTeam", goal: "g", lead: "sim-a" })
  team = apply(team, system, { _tag: "BeginLaunch", ...lead, tokenHash: "h", runtime: "terminal", hooks })
  team = apply(team, system, { _tag: "BeginTurn", ...lead, turnId: "t1" })
  team = apply(team, system, { _tag: "RecordProcess", ...lead, pid: 10, startTime: "s" })
  return apply(team, system, { _tag: "TurnStarted", ...lead, turnId: "t1", providerTurnId: "t1" })
}
const say = (team: Team) => apply(team, user, { _tag: "SendToLead", text: "more" })
const working = () => hook(launched(), start, prompt())
const idle = () => hook(working(), end())

describe("O4: hooks end turns and let the next message be typed", () => {
  it("a turn ends when the CLI says so; a message waiting then is sent", () => {
    const team = say(working())
    expect(team.agents.lead).toMatchObject({ turn: { id: "t1" }, activity: { state: "working", source: "hook" } })
    expect(sends(team, system, { _tag: "RecordHook", ...lead, at: AT, fact: end() })).toBe(true)
    const after = hook(team, end())
    expect(after.agents.lead).toMatchObject({ turn: null, paused: null, activity: { state: "idle", at: AT } })
    expect(sends(idle(), user, { _tag: "SendToLead", text: "more" })).toBe(true)
  })

  it("an interrupted or failed turn waits for the user, as in chat", () => {
    for (const outcome of ["interrupted", "failed"] as const) {
      const team = hook(say(working()), end("p1", outcome))
      expect(team.agents.lead).toMatchObject({ turn: null, paused: outcome })
      expect(reject(team, system, { _tag: "BeginTurn", ...lead, turnId: "t2" })).toBe(
        "this agent is waiting for the user",
      )
      expect(sends(team, user, { _tag: "ContinueAgent", agentId: "lead" })).toBe(true)
    }
  })

  it("a typed message counts as delivered only when the CLI says it took it", () => {
    let team = apply(say(idle()), system, { _tag: "BeginTurn", ...lead, turnId: "t2" })
    expect(team.messages.at(-1)).toMatchObject({ delivery: "sending" })
    team = hook(team, prompt("p2"))
    expect(team.agents.lead?.turn).toEqual({ id: "t2", phase: "active", providerTurnId: "t2" })
    expect(team.messages.at(-1)).toMatchObject({ delivery: "delivered" })
  })

  it("what the user typed is their own turn: it ends none of C3Code's, and messages wait for it", () => {
    const own = hook(idle(), prompt("mine"))
    expect(own.agents.lead).toMatchObject({ turn: null, activity: { state: "working" } })
    expect(sends(own, user, { _tag: "SendToLead", text: "more" })).toBe(false)
    expect(events(say(own), end("mine"))).toEqual(["ActivityObserved"])
    expect(hook(own, end("mine")).agents.lead?.paused).toBeNull()
  })

  it("repeated calls that change nothing are not saved", () => {
    expect(events(working(), { _tag: "ToolStart", session, closes: false })).toEqual([])
    expect(events(working(), { _tag: "ToolEnd", session, tool: "Bash" })).toEqual([])
    expect(events(idle(), end())).toEqual([])
  })
})

describe("O4: nothing is typed while a question is open", () => {
  it("a permission question holds messages until its tool ran, and the turn then goes on", () => {
    const open = hook(working(), ask())
    expect(open.agents.lead?.activity).toMatchObject({ state: "waiting", waitingFor: "permission", tool: "Bash" })
    expect(sends(open, user, { _tag: "SendToLead", text: "more" })).toBe(false)
    // Another tool running beside it does not close the question.
    expect(events(open, { _tag: "ToolStart", session, closes: false })).toEqual([])
    expect(events(open, { _tag: "ToolEnd", session, tool: "Read" })).toEqual([])
    const answered = hook(open, { _tag: "ToolEnd", session, tool: "Bash" })
    expect(answered.agents.lead).toMatchObject({ turn: { id: "t1" }, activity: { state: "working", tool: null } })
  })

  it("a question outside a turn also refuses the turn itself, not only the request for it", () => {
    const open = hook(say(idle()), ask("question", null))
    expect(reject(open, system, { _tag: "BeginTurn", ...lead, turnId: "t2" })).toBe(
      "this agent's terminal is not at an empty prompt",
    )
  })
})

describe("O4: nothing is typed over the user's own text", () => {
  it("typed text holds the next message until it is submitted", () => {
    const typed = apply(idle(), system, { _tag: "RecordDraft", ...lead })
    expect(typed.agents.lead?.draft).toBe(true)
    const queued = say(typed)
    expect(sends(typed, user, { _tag: "SendToLead", text: "more" })).toBe(false)
    expect(reject(queued, system, { _tag: "BeginTurn", ...lead, turnId: "t2" })).toBe(
      "this agent's terminal is not at an empty prompt",
    )
    const submitted = hook(queued, prompt("mine"))
    expect(submitted.agents.lead?.draft).toBe(false)
    expect(sends(submitted, system, { _tag: "RecordHook", ...lead, at: AT, fact: end("mine") })).toBe(true)
  })

  it("the end of a turn does not clear text typed during it", () => {
    const typed = apply(say(working()), system, { _tag: "RecordDraft", ...lead })
    expect(sends(typed, system, { _tag: "RecordHook", ...lead, at: AT, fact: end() })).toBe(false)
  })

  it("the user can say the box is empty", () => {
    const typed = say(apply(idle(), system, { _tag: "RecordDraft", ...lead }))
    expect(sends(typed, user, { _tag: "MarkIdle", ...lead })).toBe(true)
    expect(reject(typed, user, { _tag: "MarkIdle", agentId: "lead", launchId: "old" })).toBe(
      "this agent is not running in a terminal",
    )
    expect(reject(typed, system, { _tag: "MarkIdle", ...lead })).toBe("not a system command")
  })
})

describe("O4: after an interruption", () => {
  it("the user going on with it in the terminal ends the pause; a nested session's prompt does not", () => {
    const stopped = hook(say(working()), end("p1", "interrupted"))
    expect(hook(stopped, { _tag: "Prompt", session: "nested", prompt: "x" }).agents.lead?.paused).toBe("interrupted")
    const on = hook(stopped, prompt("p2"))
    expect(on.agents.lead).toMatchObject({ paused: null, activity: { state: "working" } })
    expect(sends(on, system, { _tag: "RecordHook", ...lead, at: AT, fact: end("p2") })).toBe(true)
  })
})

describe("O4: reports that must not count", () => {
  it("an agent run inside the terminal cannot end this agent's turn or change its state", () => {
    const team = working()
    const inner = "nested"
    for (const fact of [
      { _tag: "Session", session: inner, switched: false },
      // `claude --continue` inside it says it resumed.
      { _tag: "Session", session: inner, switched: true },
      { _tag: "Prompt", session: inner, prompt: "x" },
      { _tag: "Ask", session: inner, waitingFor: "permission", tool: "Bash" },
      { _tag: "TurnEnd", session: inner, prompt: "x", outcome: "completed" },
      { _tag: "SessionEnd", session: inner },
    ] satisfies ReadonlyArray<HookFact>) {
      expect(events(team, fact), fact._tag).toEqual([])
    }
  })

  it("the launch follows the program to a new session once nothing runs (clear, resume)", () => {
    const next: HookFact = { _tag: "Session", session: "s2", switched: true }
    const moved = hook(idle(), { _tag: "SessionEnd", session }, next)
    expect(moved.agents.lead?.activity).toMatchObject({ session: "s2", state: "idle" })
    // A turn the new session left behind did not finish.
    const left = hook(working(), { _tag: "SessionEnd", session }, next)
    expect(left.agents.lead).toMatchObject({ turn: null, paused: "interrupted" })
    // After the session ended, nothing is typed until another starts.
    const ended = hook(idle(), { _tag: "SessionEnd", session })
    expect(sends(ended, user, { _tag: "SendToLead", text: "more" })).toBe(false)
  })

  it("the late end of an earlier prompt is refused and marked late", () => {
    const team = hook(idle(), prompt("p2"))
    const decision = decide(team, system, { _tag: "RecordHook", ...lead, at: AT, fact: end("p1") }, context)
    expect(decision).toEqual({ _tag: "Rejected", reason: "this is the end of an earlier prompt", late: true })
    // Two prompts worked on together end with either one's id.
    expect(hook(working(), prompt("p2"), end("p1")).agents.lead?.turn).toBeNull()
  })

  it("a report from an earlier launch is refused", () => {
    expect(
      decide(working(), system, { _tag: "RecordHook", ...lead, launchId: "old", at: AT, fact: end() }, context),
    ).toMatchObject({ _tag: "Rejected", late: true })
  })
})

describe("O4: without hooks", () => {
  it("nothing is typed by itself; the user's word ends the turn and allows one message", () => {
    const team = say(launched("not-installed"))
    expect(team.agents.lead).toMatchObject({ turn: { id: "t1" }, activity: null, hooks: "not-installed" })
    expect(sends(team, user, { _tag: "MarkIdle", ...lead })).toBe(true)
    const idled = apply(team, user, { _tag: "MarkIdle", ...lead })
    expect(idled.agents.lead).toMatchObject({ turn: null, paused: null, activity: { source: "user" } })
    const sent = apply(idled, system, { _tag: "BeginTurn", ...lead, turnId: "t2" })
    expect(sent.agents.lead?.activity).toMatchObject({ state: "unknown" })
  })

  it("a message typed but never seen to be taken is marked unknown when the user ends the turn", () => {
    const sent = apply(say(idle()), system, { _tag: "BeginTurn", ...lead, turnId: "t2" })
    const ended = apply(sent, user, { _tag: "MarkIdle", ...lead })
    expect(ended.messages.at(-1)).toMatchObject({ delivery: "unknown" })
  })
})

const shown = (team: Team, after = 0) => shownActivity(team.agents.lead!, Date.parse(AT) + after)
const program = (team: Team, state: "working" | "blocked" | "idle", kind: "permission" | "auth" | null = null) =>
  apply(team, system, {
    _tag: "RecordProgramStatus",
    ...lead,
    status: { state, kind, at: new Date(Date.parse(AT) + 1000).toISOString() },
  })

describe("O4: one state is shown, with its source", () => {
  it("hooks come first; the terminal's report stands in when they are missing or silent", () => {
    expect(shown(launched())).toEqual({ state: "unknown", waitingFor: null, source: "none" })
    expect(shown(program(launched("not-installed"), "working"))).toMatchObject({ state: "working", source: "terminal" })
    const differs = program(working(), "blocked", "auth")
    expect(shown(differs)).toMatchObject({ state: "working", source: "hook" })
    expect(shown(differs, HOOK_SILENCE_MS + 1000)).toEqual({
      state: "waiting",
      waitingFor: "sign-in",
      source: "terminal",
    })
    // The next hook call takes it back.
    expect(shown(hook(differs, ask()), HOOK_SILENCE_MS)).toMatchObject({ state: "waiting", source: "hook" })
  })

  it("the terminal's report never ends a turn or lets anything be typed", () => {
    const team = program(say(launched("not-installed")), "idle")
    expect(team.agents.lead?.turn).not.toBeNull()
    expect(
      sends(team, system, { _tag: "RecordProgramStatus", ...lead, status: { state: "working", kind: null, at: AT } }),
    ).toBe(false)
    const decision = decide(
      team,
      system,
      { _tag: "RecordProgramStatus", ...lead, status: { state: "idle", kind: null, at: "later" } },
      context,
    )
    expect(decision).toMatchObject({ _tag: "Accepted", events: [] })
  })
})
