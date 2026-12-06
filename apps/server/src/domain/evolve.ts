/**
 * Applies events to the team's state. No I/O, clocks or random values.
 */
import type { Agent, Approval, Event, Message, Question, Team } from "@c3code/contracts"
import { own } from "./team.ts"

const patchAgent = (team: Team, id: string, patch: Partial<Agent>): Team => {
  const agent = own(team.agents, id)
  if (agent === undefined) throw new Error(`event refers to unknown agent ${id}`)
  return { ...team, agents: { ...team.agents, [id]: { ...agent, ...patch } } }
}

const patchQuestion = (team: Team, id: string, patch: Partial<Question>): Team => ({
  ...team,
  questions: team.questions.map((q) => (q.id === id ? { ...q, ...patch } : q)),
})

const patchMessages = (team: Team, ids: ReadonlyArray<string>, patch: Partial<Message>): Team => ({
  ...team,
  messages: team.messages.map((m) => (ids.includes(m.id) ? { ...m, ...patch } : m)),
})

const patchApproval = (team: Team, id: string, patch: Partial<Approval>): Team => ({
  ...team,
  approvals: team.approvals.map((a) => (a.id === id ? { ...a, ...patch } : a)),
})

export const evolve = (team: Team, event: Event): Team => {
  switch (event._tag) {
    case "TeamCreated":
      return { ...team, exists: true, goal: event.goal }
    case "AgentRequested":
      return {
        ...team,
        agents: {
          ...team.agents,
          [event.agentId]: {
            id: event.agentId,
            role: event.role,
            provider: event.provider,
            taskId: event.taskId,
            process: "requested",
            launchId: null,
            pid: null,
            startTime: null,
            ready: false,
            sessionId: null,
            mcpVersion: null,
            turn: null,
            paused: null,
            detail: "",
            capabilities: event.capabilities,
          },
        },
      }
    case "AgentRelaunchRequested":
      return patchAgent(team, event.agentId, {
        // A new session for a provider that does not resume, so its new id is expected.
        ...(own(team.agents, event.agentId)?.capabilities.resumesSession === true ? {} : { sessionId: null }),
        process: "requested",
        launchId: null,
        pid: null,
        startTime: null,
        ready: false,
        mcpVersion: null,
        turn: null,
        paused: null,
        detail: "",
      })
    case "LaunchStarting":
      return patchAgent(team, event.agentId, { process: "starting", launchId: event.launchId })
    case "LaunchRunning":
      return patchAgent(team, event.agentId, { process: "running", pid: event.pid, startTime: event.startTime })
    case "AgentEnded":
      return patchAgent(team, event.agentId, { process: event.outcome, turn: null, detail: event.detail })
    case "PlanProposed":
      return { ...team, planVersion: event.version, pending: { version: event.version, plan: event.plan } }
    case "PlanDecided":
      return { ...team, pending: null, approved: event.approved ? team.pending : team.approved }
    case "QuestionAsked":
      return {
        ...team,
        questions: [
          ...team.questions,
          {
            id: event.questionId,
            agentId: event.agentId,
            text: event.text,
            status: "lead",
            escalation: null,
            answer: null,
          },
        ],
      }
    case "QuestionEscalated":
      return patchQuestion(team, event.questionId, { status: "user", escalation: event.text })
    case "QuestionAnswered":
      return patchQuestion(team, event.questionId, {
        status: "answered",
        answer: { by: event.by, text: event.text },
      })
    case "ResultSubmitted":
      return { ...team, results: { ...team.results, [event.taskId]: event.summary } }
    case "ReviewSubmitted":
      return { ...team, review: { verdict: event.verdict, summary: event.summary } }
    case "MessageQueued":
      return {
        ...team,
        messages: [
          ...team.messages,
          {
            id: event.messageId,
            to: event.to,
            kind: event.kind,
            body: event.body,
            delivery: event.delivery,
            turnId: null,
          },
        ],
      }
    case "MessageRequeued":
      return patchMessages(team, [event.messageId], { delivery: "queued", turnId: null })
    case "MessagesHeld":
      return patchMessages(team, event.messageIds, { delivery: event.delivery })
    case "TurnSending":
      return patchMessages(
        patchAgent(team, event.agentId, { turn: { id: event.turnId, phase: "sending", providerTurnId: null } }),
        event.messageIds,
        { delivery: "sending", turnId: event.turnId },
      )
    case "TurnStarted":
      return {
        ...patchAgent(team, event.agentId, {
          turn: { id: event.turnId, phase: "active", providerTurnId: event.providerTurnId },
        }),
        messages: team.messages.map((m) => (m.turnId === event.turnId ? { ...m, delivery: "delivered" as const } : m)),
      }
    case "TurnEnded":
      return patchAgent(team, event.agentId, {
        turn: null,
        paused: event.outcome === "completed" ? null : event.outcome,
      })
    case "LaunchReady":
      return patchAgent(team, event.agentId, {
        ready: true,
        sessionId: event.sessionId,
        mcpVersion: event.mcpVersion,
      })
    case "AgentContinued":
      return patchAgent(team, event.agentId, { paused: null })
    case "ApprovalDenied":
      return team
    case "ApprovalRequested":
      return {
        ...team,
        approvals: [
          ...team.approvals,
          {
            id: event.approvalId,
            agentId: event.agentId,
            launchId: event.launchId,
            key: event.key,
            turnId: event.turnId,
            request: event.request,
            state: "pending",
            note: null,
          },
        ],
      }
    case "ApprovalDecided":
      return patchApproval(team, event.approvalId, {
        state: event.approve ? "approved" : "denied",
        note: event.note,
      })
    case "ApprovalSettled":
      return patchApproval(team, event.approvalId, { state: event.state })
    case "ActionUnapproved":
      return {
        ...team,
        unapproved: [
          ...team.unapproved,
          { agentId: event.agentId, launchId: event.launchId, tool: event.tool, detail: event.detail },
        ],
      }
    case "WorktreeCreated":
      return {
        ...team,
        worktrees: { ...team.worktrees, [event.agentId]: { path: event.path, branch: event.branch, base: event.base } },
      }
    case "ScopeChecked":
      return { ...team, scopes: { ...team.scopes, [event.taskId]: { changed: event.changed, outside: event.outside } } }
    case "TeamFaulted":
      return { ...team, faults: [...team.faults, { agentId: event.agentId, reason: event.reason }] }
    case "TeamStatusChanged":
      return { ...team, status: event.status }
  }
}
