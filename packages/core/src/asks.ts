/**
 * O6: the approvals a terminal agent asks for through its CLI's hook, and what later hook
 * calls say about them. No I/O, clocks or random values.
 */
import type { Agent, Approval, ApprovalRequest, Event, HookFact, Team } from "@c3code/contracts"

/** What tells one action from another: a CLI gives its question no id that its other calls share. */
export type HookAction = Pick<ApprovalRequest, "tool" | "command" | "files">

const sameAction = (a: HookAction, b: HookAction) =>
  a.tool === b.tool && a.command === b.command && JSON.stringify(a.files) === JSON.stringify(b.files)

const asksOf = (team: Team, launchId: string) =>
  team.approvals.filter((a) => a.ask !== undefined && a.launchId === launchId)

/** The requests of this launch the user has not answered, oldest first. */
export const openAsks = (team: Team, launchId: string): ReadonlyArray<Approval> =>
  asksOf(team, launchId).filter((a) => a.state === "pending")

/** A guarded command the user approved, not yet seen to finish: its CLI's own question about it has its answer. */
export const approvedGuard = (team: Team, launchId: string, action: HookAction): Approval | undefined =>
  asksOf(team, launchId).find(
    (a) => a.ask?._tag === "Guarded" && a.state === "approved" && sameAction(a.request, action),
  )

const settle = (a: Approval, state: "done" | "voided" | "uncertain"): Event => ({
  _tag: "ApprovalSettled",
  approvalId: a.id,
  state,
})

const isOpenQuestion = (a: Approval) => a.ask?._tag === "Question" && a.ask.open

/**
 * The requests one hook call settles. The end of an action settles its own: done if approved
 * here, and if its question is still open here, it was answered in the terminal. The end of
 * the turn settles what is left: an interruption ends every question, and an approved action
 * that was not seen to finish may or may not have run.
 */
export const settledAsks = (
  team: Team,
  agent: Agent,
  launchId: string,
  fact: HookFact,
  action: HookAction | null,
): ReadonlyArray<Event> => {
  const open = openAsks(team, launchId)
  const approved = asksOf(team, launchId).filter((a) => a.state === "approved")
  if (fact._tag === "ToolEnd") {
    if (action === null) return []
    const ran = approved.find((a) => sameAction(a.request, action))
    if (ran !== undefined) return [settle(ran, "done")]
    const elsewhere = open.find((a) => isOpenQuestion(a) && sameAction(a.request, action))
    return elsewhere === undefined ? [] : [settle(elsewhere, "voided")]
  }
  if (fact._tag !== "TurnEnd" && fact._tag !== "SessionEnd") return []
  // The end of an agent that this one runs is not the end of its own turn.
  const session = agent.activity?.session ?? null
  if (session !== null && session !== fact.session) return []
  const all = fact._tag === "SessionEnd" || fact.outcome === "interrupted"
  return [
    ...open.filter((a) => all || isOpenQuestion(a)).map((a) => settle(a, "voided")),
    ...approved.map((a) => settle(a, "uncertain")),
  ]
}

/** The agent goes on once the user answered its question here, unless another one is open. */
export const afterAnswer = (team: Team, agent: Agent, answered: Approval): ReadonlyArray<Event> => {
  const { activity } = agent
  const question = answered.ask?._tag === "Question"
  if (!question || activity?.state !== "waiting" || activity.waitingFor !== "permission") return []
  if (openAsks(team, answered.launchId).some((a) => a.id !== answered.id && a.ask?._tag === "Question")) return []
  return [
    {
      _tag: "ActivityObserved",
      agentId: agent.id,
      launchId: answered.launchId,
      activity: { ...activity, state: "working", waitingFor: null, tool: null },
    },
  ]
}
