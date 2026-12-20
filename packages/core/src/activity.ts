/**
 * O4: what a hook call from a terminal agent means for its state and its turn, and which of
 * the reports about it is shown. No I/O, clocks or random values.
 *
 * Only hooks (and the user) end a turn or allow typing (`mayType`). The program's own status
 * report in its terminal output is shown, and nothing else follows from it, except whether
 * its time counts as work (workLimit.ts).
 */
import {
  type Agent,
  type AgentActivity,
  type Event,
  HOOK_SILENCE_MS,
  type HookFact,
  type ShownActivity,
  type Team,
} from "@c3code/contracts"

/** Nothing is known to be going on in a session that has just started or changed. */
const fresh = (session: string, at: string): AgentActivity => ({
  state: "idle",
  waitingFor: null,
  tool: null,
  source: "hook",
  at,
  session,
  prompt: null,
})

/** Calls that only repeat the state are not saved, so the time of the last change is kept. */
const sameState = (a: AgentActivity | null, b: AgentActivity) =>
  a !== null &&
  a.state === b.state &&
  a.waitingFor === b.waitingFor &&
  a.tool === b.tool &&
  a.source === b.source &&
  a.session === b.session &&
  a.prompt === b.prompt

/**
 * The events one hook call leads to; none if it changes nothing or does not count.
 *
 * A launch belongs to the first session that reports. An agent that runs another agent
 * passes its environment on, so that agent's hooks arrive here
 * too, with another session: they must not end this agent's turn. The launch follows the
 * program to a new session only when the program itself moved there while nothing ran.
 *
 * The end of an earlier prompt is refused before this (`lateHook`).
 */
export const observeHook = (agent: Agent, launchId: string, fact: HookFact, at: string): ReadonlyArray<Event> => {
  const before = agent.activity
  const launch = { agentId: agent.id, launchId }
  const events: Array<Event> = []
  const become = (activity: AgentActivity) => {
    if (!sameState(before, activity)) events.push({ _tag: "ActivityObserved", ...launch, activity })
  }
  const endTurn = (outcome: "completed" | "failed" | "interrupted") => {
    // Only a turn whose messages the program took: one still being typed has not begun.
    if (agent.turn?.phase === "active") events.push({ _tag: "TurnEnded", ...launch, turnId: agent.turn.id, outcome })
  }

  const known = before?.session ?? null
  if (fact._tag === "Session") {
    if (known === null) become(fresh(fact.session, at))
    else if (fact.session !== known) {
      if (!fact.switched || before!.state === "working" || before!.state === "waiting") {
        return []
      }
      become(fresh(fact.session, at))
      // The command that moved it (such as /clear) was typed, and is gone from the box.
      if (agent.draft) events.push({ _tag: "DraftObserved", ...launch, draft: false })
      endTurn("interrupted")
    } else if (before!.state === "unknown") become(fresh(fact.session, at))
    return events
  }
  if (known !== null && fact.session !== known) return []
  const now: AgentActivity = { ...(before ?? fresh(fact.session, at)), session: fact.session, source: "hook", at }

  switch (fact._tag) {
    case "SessionEnd":
      become({ ...now, state: "unknown", waitingFor: null, tool: null })
      return events
    case "Prompt":
      // A prompt given while it works joins that work, so the end may name either one.
      become({
        ...now,
        state: "working",
        waitingFor: null,
        tool: null,
        prompt: before?.state === "working" || before?.state === "waiting" ? null : fact.prompt,
      })
      // Submitting empties the input box.
      if (agent.draft) events.push({ _tag: "DraftObserved", ...launch, draft: false })
      // The user stopped it, and now goes on with it in the terminal: no need to ask them again.
      if (agent.paused !== null && agent.turn === null) events.push({ _tag: "AgentContinued", agentId: agent.id })
      // The message C3Code typed is the one submitted: the user's keys wait while it types.
      if (agent.turn?.phase === "sending") {
        const { id } = agent.turn
        events.push({ _tag: "TurnStarted", ...launch, turnId: id, providerTurnId: id })
      }
      return events
    case "ToolStart":
      // Another tool may start while a question is open, unless the CLI runs one at a time.
      if (now.state !== "waiting" || fact.closes) {
        become({ ...now, state: "working", waitingFor: null, tool: null })
      }
      return events
    case "ToolEnd":
      if (now.state === "waiting" && (fact.tool === null || now.tool === null || fact.tool === now.tool)) {
        become({ ...now, state: "working", waitingFor: null, tool: null })
      }
      return events
    case "Ask":
      become({ ...now, state: "waiting", waitingFor: fact.waitingFor, tool: fact.tool })
      return events
    case "TurnEnd":
      become({ ...now, state: "idle", waitingFor: null, tool: null })
      endTurn(fact.outcome)
      return events
  }
}

/** R1: whether this call is about a prompt that is no longer the current one. */
export const lateHook = (agent: Agent, fact: HookFact): boolean =>
  fact._tag === "TurnEnd" &&
  agent.activity?.session === fact.session &&
  agent.activity.prompt !== null &&
  fact.prompt !== null &&
  fact.prompt !== agent.activity.prompt

/**
 * Whether C3Code may type a message into a terminal agent now: the program said (or the user
 * said for it) that it is at its prompt, and nothing the user typed is waiting there. With no
 * report at all the answer is no.
 */
export const mayType = (agent: Agent): boolean => agent.activity?.state === "idle" && !agent.draft

/**
 * The one state to show for a terminal agent, and who said it (ARCHITECTURE-PLAN 2.1 rule 6).
 * Hooks come first. The program's own report stands in when there is no hook state, or when
 * the hooks have been silent for two minutes while the program reports something else since.
 */
export const shownActivity = (agent: Agent, now: number): ShownActivity => {
  const { activity, programStatus } = agent
  const terminal = programStatus === null ? null : fromProgram(programStatus)
  if (activity === null) return terminal ?? { state: "unknown", waitingFor: null, source: "none" }
  const said: ShownActivity = { state: activity.state, waitingFor: activity.waitingFor, source: activity.source }
  if (terminal === null) return said
  if (activity.state === "unknown") return terminal
  const reported = Date.parse(programStatus!.at)
  const since = activity.at === null ? 0 : Date.parse(activity.at)
  const left = terminal.state !== said.state && reported > since && now - reported >= HOOK_SILENCE_MS
  return left ? terminal : said
}

const fromProgram = (status: NonNullable<Agent["programStatus"]>): ShownActivity => {
  const source = "terminal"
  switch (status.state) {
    case "working":
      return { state: "working", waitingFor: null, source }
    case "blocked":
      return { state: "waiting", waitingFor: status.kind === "auth" ? "sign-in" : status.kind, source }
    default:
      return { state: "idle", waitingFor: null, source }
  }
}

/** O5: what C3Code has said about a worker's missing result since its latest task message (a rework starts again). */
export const noResultState = (
  team: Team,
  agentId: string,
): { readonly reminded: boolean; readonly leadTold: boolean } => {
  let start = -1
  team.messages.forEach((m, i) => {
    if (m.to === agentId && m.kind === "task") start = i
  })
  const since = team.messages.slice(start + 1)
  return {
    reminded: since.some((m) => m.to === agentId && m.kind === "reminder"),
    leadTold: since.some(
      (m) => m.kind === "no-result" && (m.body as { readonly agentId?: unknown } | null)?.agentId === agentId,
    ),
  }
}
