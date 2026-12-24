/**
 * Applies events to the team's state. No I/O, clocks or random values.
 */
import type { Agent, Approval, Event, Message, Question, Team } from "@c3code/contracts"
import type { Git } from "@c3code/contracts"
import { needsSnapshot } from "./direct.ts"
import { emptyGit, patchTask, taskGit } from "./git.ts"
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

/** Changes the Git state. Git events only follow GitEnabled, so it is never null here. */
const patchGit = (team: Team, change: (git: Git) => Git): Team => ({ ...team, git: change(team.git ?? emptyGit) })

/** In a direct task, its files may have changed. In any other team, nothing. */
const withSnapshotNeeded = (team: Team): Team => ({ ...team, git: needsSnapshot(team) })

/** The merged result changed: a review of an earlier result no longer applies. */
const staleReview = (git: Git, commit: string | null): Git =>
  git.review !== null && git.review.commit !== commit && git.review.status !== "voided"
    ? { ...git, review: { ...git.review, status: "stale" } }
    : git

const withoutKey = <A>(record: Readonly<Record<string, A>>, key: string): Record<string, A> =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key))

export const evolve = (team: Team, event: Event): Team => {
  switch (event._tag) {
    case "TeamCreated":
      return {
        ...team,
        exists: true,
        goal: event.goal,
        ...(event.mode === undefined ? {} : { mode: event.mode }),
        ...(event.from === undefined ? {} : { from: event.from }),
      }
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
            // O5-3: as the user chose; each launch then records how it really runs.
            runtime: event.runtime ?? "chat",
            pid: null,
            startTime: null,
            ready: false,
            sessionId: null,
            mcpVersion: null,
            turn: null,
            paused: null,
            detail: "",
            capabilities: event.capabilities,
            stopRequested: false,
            hooks: null,
            activity: null,
            draft: false,
            programStatus: null,
          },
        },
      }
    case "AgentRelaunchRequested":
      return patchAgent(team, event.agentId, {
        // A new session for a provider that does not resume, so its new id is expected.
        ...(own(team.agents, event.agentId)?.capabilities.resumesSession === true ? {} : { sessionId: null }),
        ...(own(team.agents, event.agentId)?.workLimit == null ? {} : { workLimit: null }),
        process: "requested",
        launchId: null,
        pid: null,
        startTime: null,
        ready: false,
        mcpVersion: null,
        turn: null,
        paused: null,
        detail: "",
        stopRequested: false,
        hooks: null,
        activity: null,
        draft: false,
        programStatus: null,
      })
    case "AgentStopRequested":
      return patchAgent(team, event.agentId, { stopRequested: true })
    case "WorkLimitReached":
      return patchAgent(team, event.agentId, { stopRequested: true, workLimit: event.limitMs })
    case "LaunchStarting":
      return patchAgent(team, event.agentId, {
        process: "starting",
        launchId: event.launchId,
        runtime: event.runtime ?? "chat",
        hooks: event.hooks ?? null,
        ...(event.access === undefined ? {} : { access: event.access }),
      })
    case "ActivityObserved": {
      const before = own(team.agents, event.agentId)
      const next = patchAgent(team, event.agentId, { activity: event.activity })
      // Work the user gave it directly in its terminal: C3Code has no turn for it that ends.
      const was = before?.activity?.state
      const done = before?.turn === null && (was === "working" || was === "waiting") && event.activity.state === "idle"
      return done ? withSnapshotNeeded(next) : next
    }
    case "DraftObserved":
      return patchAgent(team, event.agentId, { draft: event.draft })
    case "ProgramStatusObserved":
      return patchAgent(team, event.agentId, { programStatus: event.status })
    case "LaunchRunning": {
      // O3: a terminal launch has no MCP check to pass; its program running is all it can show.
      const terminal = own(team.agents, event.agentId)?.runtime === "terminal"
      return patchAgent(team, event.agentId, {
        process: "running",
        pid: event.pid,
        startTime: event.startTime,
        ...(terminal ? { ready: true } : {}),
      })
    }
    case "AgentEnded":
      return withSnapshotNeeded(
        patchAgent(team, event.agentId, { process: event.outcome, turn: null, detail: event.detail }),
      )
    case "PlanProposed":
      return { ...team, planVersion: event.version, pending: { version: event.version, plan: event.plan } }
    case "PlanDecided": {
      const chosen = event.providers ?? {}
      // M7: the plan the team works to has the agents the user chose when approving.
      const approved =
        event.approved && team.pending !== null
          ? {
              ...team.pending,
              plan: {
                ...team.pending.plan,
                tasks: team.pending.plan.tasks.map((t) => ({ ...t, provider: own(chosen, t.taskId) ?? t.provider })),
              },
              ...(event.inTerminal === undefined ? {} : { inTerminal: event.inTerminal }),
            }
          : team.approved
      return { ...team, pending: null, approved }
    }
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
      return {
        ...team,
        review: {
          verdict: event.verdict,
          summary: event.summary,
          ...(event.comments === undefined ? {} : { comments: event.comments }),
        },
      }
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
            read: event.unread !== true,
          },
        ],
      }
    case "MessageRequeued":
      return patchMessages(team, [event.messageId], { delivery: "queued", turnId: null })
    case "MessageEdited":
      return patchMessages(team, [event.messageId], { body: event.body })
    case "MessageDeleted":
      return patchMessages(team, [event.messageId], { delivery: "deleted" })
    case "MessagesHeld":
      return patchMessages(team, event.messageIds, { delivery: event.delivery })
    case "MessagesRead":
      // Read before C3Code pointed to it: it has reached the agent, so it is not pointed to.
      return {
        ...team,
        messages: team.messages.map((m) =>
          event.messageIds.includes(m.id)
            ? { ...m, read: true, delivery: m.delivery === "queued" ? ("delivered" as const) : m.delivery }
            : m,
        ),
      }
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
      return withSnapshotNeeded(
        patchAgent(team, event.agentId, {
          turn: null,
          paused: event.outcome === "completed" ? null : event.outcome,
        }),
      )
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
            ...(event.ask === undefined ? {} : { ask: event.ask }),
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
    // Read from the log by the interface; no rule needs it.
    case "AgentSaid":
      return team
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
    // ---- M6 ----
    case "GitEnabled":
      return { ...team, git: emptyGit }
    case "RepoInspected": {
      const { version, head, refused, warnings, configHash } = event
      return patchGit(team, (git) => ({ ...git, inspection: { version, head, refused, warnings, configHash } }))
    }
    case "BaseRecorded":
      return patchGit(team, (git) => ({ ...git, base: event.commit, configHash: event.configHash }))
    case "StartupFilesRecorded": {
      const taskId = own(team.agents, event.agentId)?.taskId ?? null
      if (taskId === null) return team
      return patchGit(team, (git) =>
        patchTask(git, taskId, {
          startupFiles: [...new Set([...taskGit(git, taskId).startupFiles, ...event.files])].toSorted(),
        }),
      )
    }
    case "TaskRecorded": {
      const { taskId, attempt, commit, changed, outside, unapproved, ignoredHash, ignoredComplete, markers } = event
      const record = { attempt, commit, changed, outside, unapproved, ignoredHash, ignoredComplete, markers }
      return {
        ...patchGit(team, (git) => {
          // In a direct task there is no rework to start its checks over: a changed snapshot does.
          const again = team.mode === "direct" && taskGit(git, taskId).record?.commit !== commit
          return patchTask(git, taskId, { record, ...(again ? { unapprovedConfirmed: false } : {}) })
        }),
        scopes: { ...team.scopes, [taskId]: { changed, outside } },
      }
    }
    case "OutOfScopeAccepted":
      return patchGit(team, (git) => patchTask(git, event.taskId, { outsideAccepted: true }))
    case "UnapprovedConfirmed":
      return patchGit(team, (git) => patchTask(git, event.taskId, { unapprovedConfirmed: true }))
    case "ReworkRequested":
      return {
        ...patchGit(team, (git) => {
          const conflict = event.conflict ? git.merge.conflict : null
          const reworked = patchTask(git, event.taskId, {
            attempt: taskGit(git, event.taskId).attempt + 1,
            record: null,
            outsideAccepted: false,
            unapprovedConfirmed: false,
            prepare: conflict === null ? null : "conflict",
            conflictBase: conflict?.at ?? null,
            resolution: null,
          })
          const merge = conflict === null ? reworked.merge : { ...reworked.merge, conflict: null }
          // The result will change, so the review of the current one no longer applies.
          return staleReview({ ...reworked, merge, reworks: git.reworks + 1 }, null)
        }),
        results: withoutKey(team.results, event.taskId),
        scopes: withoutKey(team.scopes, event.taskId),
      }
    case "ReworkPrepared":
      return patchGit(team, (git) => patchTask(git, event.taskId, { prepare: null }))
    case "MergeRecorded": {
      const { entries, commit, newFiles, newFilesComplete } = event
      return patchGit(team, (git) =>
        staleReview({ ...git, merge: { entries, commit, newFiles, newFilesComplete, conflict: null } }, commit),
      )
    }
    case "ConflictFound": {
      const { entries, at, taskId, files, unresolvedIn } = event
      const again = unresolvedIn === undefined ? {} : { unresolvedIn }
      const conflict = { taskId, at, files, ...again, proposal: null, by: null, path: null, request: 0, markers: [] }
      return patchGit(team, (git) =>
        staleReview({ ...git, merge: { ...git.merge, entries, commit: at, newFiles: [], conflict } }, at),
      )
    }
    case "ResolutionProposed":
      return patchConflict(team, { proposal: event.text })
    case "ResolutionChosen":
      return patchConflict(team, { by: event.by })
    case "ConflictWorktreeCreated":
      return patchConflict(team, { path: event.path })
    case "ResolutionSubmitted":
      return patchConflict(team, { request: event.request, markers: [] })
    case "ResolutionRejected":
      return patchConflict(team, { markers: event.markers })
    case "ConflictResolved":
      return patchGit(team, (git) => {
        const resolved = patchTask(git, event.taskId, { resolution: event.commit })
        return { ...resolved, merge: { ...resolved.merge, conflict: null } }
      })
    case "GitBlocked": {
      const { operation, reason, tasks } = event
      return patchGit(team, (git) => ({ ...git, blocked: { operation, reason, tasks } }))
    }
    case "GitUnblocked":
      return patchGit(team, (git) => {
        const tasks = event.rerecord ? (git.blocked?.tasks ?? []) : []
        // Recorded again: the new record replaces the old one, so its checks start over.
        const cleared = tasks.reduce(
          (g, taskId) =>
            patchTask(g, taskId, {
              record: null,
              outsideAccepted: false,
              unapprovedConfirmed: false,
              resolution: null,
            }),
          git,
        )
        return { ...cleared, blocked: null }
      })
    case "ReviewRequested":
      return { ...team, review: null }
    case "ReviewWorktreeCreated":
      return patchGit(team, (git) => ({
        ...git,
        review: { commit: event.commit, path: event.path, status: "ready", changed: [] },
      }))
    case "ReviewChecked":
      return patchGit(team, (git) => {
        if (git.review?.commit !== event.commit) return git
        const status = event.changed.length > 0 ? "voided" : git.merge.commit === event.commit ? "current" : "stale"
        return { ...git, review: { ...git.review, status, changed: event.changed } }
      })
    case "SaveRequested": {
      const { request, branch, newFiles, from, message } = event
      return patchGit(team, (git) => ({
        ...git,
        save: {
          request,
          branch,
          newFiles,
          status: "requested",
          commit: null,
          moved: false,
          detail: null,
          label: "unverified",
          ...(from === undefined ? {} : { from }),
          ...(message === undefined ? {} : { message }),
        },
      }))
    }
    case "SaveRecorded":
      return patchGit(
        patchSave(team, event.request, { status: "saved", commit: event.commit, moved: event.moved }),
        (git) => {
          const from = git.save?.request === event.request ? git.save.from : undefined
          return from === undefined ? git : { ...git, saved: { branch: event.branch, commit: event.commit, from } }
        },
      )
    case "SaveFailed": {
      const status = event.uncertain ? "uncertain" : "failed"
      const failed = patchSave(team, event.request, { status, detail: event.reason })
      const { configHash } = event
      const next = configHash === undefined ? failed : patchGit(failed, (git) => ({ ...git, configHash }))
      return event.again === true ? withSnapshotNeeded(next) : next
    }
    case "EffectHeld": {
      if (team.effects.some((e) => e.id === event.effectId)) return team
      const { effectId: id, intent, state, detail, attempts } = event
      return { ...team, effects: [...team.effects, { id, intent, state, detail, attempts }] }
    }
    case "CheckpointSkipped":
      // A fact for the record and the user; the task's record already says what it covers.
      return team
    case "EffectSettled":
      return { ...team, effects: team.effects.filter((e) => e.id !== event.effectId) }
  }
}

type Conflict = NonNullable<Git["merge"]["conflict"]>
const patchConflict = (team: Team, patch: Partial<Conflict>): Team =>
  patchGit(team, (git) =>
    git.merge.conflict === null
      ? git
      : { ...git, merge: { ...git.merge, conflict: { ...git.merge.conflict, ...patch } } },
  )

type Save = NonNullable<Git["save"]>
const patchSave = (team: Team, request: number, patch: Partial<Save>): Team =>
  patchGit(team, (git) => (git.save?.request === request ? { ...git, save: { ...git.save, ...patch } } : git))
