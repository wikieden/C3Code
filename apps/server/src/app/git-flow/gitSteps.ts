/**
 * M6: the outbox intents of the Git layer (plan 2.4 to 2.8). Each step reads the state
 * again, does its git work through the GitPort, and reports what it found as a system
 * command. `decide` makes every decision; this file only looks and writes commits and refs.
 */
import * as Effect from "effect/Effect"
import { existsSync, mkdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { Rejected, SAVE_BRANCH_REASON, SAVE_REASON, type Team, type Unapproved } from "@c3code/contracts"
import {
  type Agent,
  directBusy,
  directInspection,
  hasEnded,
  own,
  snapshotDue,
  SOLO_AGENT,
  SOLO_TASK,
} from "@c3code/core"
import { mergeable, outsideScope, taskGit, teamRef, wantedMerge, workerOf } from "@c3code/core/git"
import { CHECKPOINT_BUDGET_MS, launchOf, type Executor } from "../executor/executor.ts"
import type { AgentRuntime, GitPort, ProcessPort } from "../ports.ts"

const promise = <A>(f: () => Promise<A>) => Effect.promise(f)

/** The message of a save that came with none: the task's first line. */
const commitSubject = (task: string) => {
  const line = task.trim().split("\n")[0]!.trim()
  return line.length > 72 ? `${line.slice(0, 71)}…` : line
}

const short = (commit: string) => commit.slice(0, 12)

/** Plan 2.7 step 1: no process left from the launches whose worktrees are used. */
const processesGone = (processes: ProcessPort["Service"], team: Team, agentIds: ReadonlyArray<string>) =>
  promise(async () => {
    for (const id of agentIds) {
      const agent = own(team.agents, id)
      if (agent === undefined) continue
      // Waiting to start: only an earlier launch of it could still be running.
      if (agent.process !== "requested" && !hasEnded(agent.process)) return `${id} is still running`
      const launch = launchOf(agent)
      if (launch === null) continue
      const check = await processes.check(launch)
      if (check === "alive") return `processes from ${id}'s launch are still running`
      if (check === "unknown") return `could not check ${id}'s processes`
    }
    return null
  })

export const makeGitSteps = (
  ex: Executor,
  steps: {
    readonly git: GitPort["Service"]
    readonly processes: ProcessPort["Service"]
    readonly stop: AgentRuntime["stop"]
  },
) => {
  const { options, store, system } = ex
  const { git, processes } = steps
  const repo = options.repo
  const scratch = (teamId: string) => join(options.workRoot, teamId, ".c3code-index")
  const budget = options.checkpointBudgetMs ?? CHECKPOINT_BUDGET_MS
  /** A task's ignored files were not fingerprinted; the flow goes on (checkpoint budget). */
  const skipped = (
    teamId: string,
    taskId: string,
    attempt: number,
    stage: "record" | "recheck",
    reason: "too-many" | "over-budget",
  ) => system(teamId, { _tag: "RecordCheckpointSkipped", taskId, attempt, stage, reason })
  const load = (teamId: string) => Effect.orDie(store.load(teamId))
  const refValue = (ref: string) =>
    promise(async () => (await git.out(repo!, ["rev-parse", "--verify", "--quiet", ref]))?.trim() ?? null)

  const blocked = (
    teamId: string,
    operation: "record" | "merge" | "review" | "save",
    reason: string,
    tasks: ReadonlyArray<string>,
  ) => system(teamId, { _tag: "RecordGitBlocked", operation, reason, tasks })

  /** Plan 2.2: reads the repository for the plan waiting for approval. */
  const inspect = Effect.fnUntraced(function* (teamId: string, version: number) {
    const team = yield* load(teamId)
    const plan = team.pending?.version === version ? team.pending.plan : null
    if (repo === undefined || (plan === null && directInspection(team) !== version)) return false
    const found = yield* promise(() => git.inspectRepo(repo, plan?.tasks ?? [], team.from?.commit))
    yield* system(teamId, { _tag: "RecordInspection", version, ...found })
    return true
  })

  /** Decision 2: ends the launch of an agent that has done its work. */
  const finish = Effect.fnUntraced(function* (teamId: string, agentId: string, launchId: string) {
    const team = yield* load(teamId)
    const agent = own(team.agents, agentId)
    const launch = agent === undefined ? null : launchOf(agent)
    if (agent === undefined || launch?.launchId !== launchId || agent.process !== "running" || agent.turn !== null) {
      return false
    }
    return yield* steps.stop(teamId, agent, launch)
  })

  /** Plan 2.7: processes, files, ignored files and the repository's config, for these tasks. */
  const recheck = (teamId: string, team: Team, taskIds: ReadonlyArray<string>, withReviewer: boolean) =>
    Effect.gen(function* () {
      const g = team.git!
      const workers = taskIds.map((id) => workerOf(team, id)?.id).filter((id): id is string => id !== undefined)
      // The reviewer's worktree never goes into a merge; before saving, its launches are checked too.
      const reviewer = withReviewer && own(team.agents, "reviewer") !== undefined ? ["reviewer"] : []
      const gone = yield* processesGone(processes, team, [...workers, ...reviewer])
      if (gone !== null) return gone
      // Tasks whose ignored files could not be compared within the budget this time.
      const overBudget: Array<{ readonly taskId: string; readonly attempt: number }> = []
      const reason = yield* promise(async () => {
        for (const taskId of taskIds) {
          const worker = workerOf(team, taskId)
          const record = taskGit(g, taskId).record
          const worktree = worker === undefined ? undefined : own(team.worktrees, worker.id)
          if (record === null || worktree === undefined) return `task ${taskId} has no record`
          const recorded = (await git.out(repo!, ["rev-parse", `${record.commit}^{tree}`]))?.trim()
          const now = await git.worktreeTree(worktree.path, taskGit(g, taskId).startupFiles, scratch(teamId))
          if (now === null) return `could not read task ${taskId}'s worktree`
          if (now !== recorded) return `files in task ${taskId}'s worktree changed after it was recorded`
          if (record.ignoredComplete) {
            const ignored = await git.ignoredFingerprint(worktree.path, budget)
            if (ignored === null) return `could not read task ${taskId}'s ignored files`
            if (ignored.skipped === "over-budget") overBudget.push({ taskId, attempt: record.attempt })
            else if (ignored.hash !== record.ignoredHash) return `ignored files in task ${taskId}'s worktree changed`
          }
        }
        const common = await git.commonDir(repo!)
        if (common === null || git.configHash(common) !== g.configHash)
          return "the repository's config or hooks changed"
        return null
      })
      for (const task of overBudget) yield* skipped(teamId, task.taskId, task.attempt, "recheck", "over-budget")
      return reason
    })

  /**
   * Plan 2.4 step 4: what an agent changed without a matching approval. Null for one whose CLI
   * always asks before it changes files.
   */
  const withoutApproval = (
    team: Team,
    agent: Agent,
    path: string,
    changed: ReadonlyArray<string>,
  ): Unapproved | null => {
    if (options.capabilities(agent.provider).gateStrength !== "cooperative") return null
    const mine = team.approvals.filter((a) => a.agentId === agent.id)
    const approved = new Set(
      mine
        .filter((a) => a.state === "done" && a.request.kind === "file-change")
        .flatMap((a) => a.request.files ?? [])
        .map((f) => relative(path, resolve(path, f))),
    )
    return {
      files: changed.filter((f) => !approved.has(f)),
      tools: team.unapproved.filter((u) => u.agentId === agent.id).map((u) => ({ tool: u.tool, detail: u.detail })),
      // Decision 4: what approved commands changed still counts above; they are listed for context.
      commands: mine
        .filter((a) => a.state === "done" && a.request.kind === "command")
        .map((a) => a.request.command ?? a.request.tool ?? "a command"),
    }
  }

  /** Plan 2.4 steps 2 to 4: records a delivered task's worktree. The `CheckScope` intent. */
  const record = Effect.fnUntraced(function* (teamId: string, taskId: string) {
    const team = yield* load(teamId)
    const g = team.git
    const worker = workerOf(team, taskId)
    const contract = team.approved?.plan.tasks.find((t) => t.taskId === taskId)
    const worktree = worker === undefined ? undefined : own(team.worktrees, worker.id)
    if (
      repo === undefined ||
      g?.base == null ||
      worker === undefined ||
      contract === undefined ||
      worktree === undefined
    ) {
      return false
    }
    const task = taskGit(g, taskId)
    if (!hasEnded(worker.process) || own(team.results, taskId) === undefined || task.record !== null) return false
    if (task.prepare !== null || g.blocked !== null) return false
    // Decision 2: checked again here, not only when the launch ended.
    const gone = yield* processesGone(processes, team, [worker.id])
    if (gone !== null) {
      yield* blocked(teamId, "record", gone, [taskId])
      return true
    }
    const ref = teamRef(teamId, `tasks/${taskId}`)
    const previous = yield* refValue(ref)
    const base = g.base
    const parents = [...new Set([...(task.conflictBase === null ? [] : [task.conflictBase]), previous ?? base])]
    const author = yield* promise(() => git.identity(repo))
    const made = yield* promise(() =>
      git.recordWorktree(worktree.path, {
        parents,
        message: `C3Code: task ${taskId}, attempt ${task.attempt}\n\nC3Code-Task: ${taskId}`,
        exclude: task.startupFiles,
        author,
        scratch: scratch(teamId),
      }),
    )
    if (made === null || made === "timeout") {
      // A timeout is not retried by itself: the user decides, and is told why (checkpoint budget).
      const why =
        made === "timeout"
          ? `recording task ${taskId}'s worktree took longer than git's time limit`
          : `could not record task ${taskId}'s worktree`
      yield* blocked(teamId, "record", why, [taskId])
      return true
    }
    if (!(yield* promise(() => git.moveRef(repo, ref, made.commit, previous)))) {
      yield* blocked(teamId, "record", `could not move ${ref}`, [taskId])
      return true
    }
    const changed = (yield* promise(() => git.changedBetween(repo, base, made.commit))) ?? []
    const ignored = yield* promise(() => git.ignoredFingerprint(worktree.path, budget))
    const unapproved = withoutApproval(team, worker, worktree.path, changed)
    const markers = task.conflictBase === null ? [] : git.conflictMarkers(worktree.path, changed)
    yield* system(teamId, {
      _tag: "RecordTask",
      taskId,
      attempt: task.attempt,
      commit: made.commit,
      changed,
      outside: outsideScope(changed, contract.scope),
      unapproved,
      ignoredHash: ignored?.hash ?? "",
      ignoredComplete: ignored?.complete ?? false,
      markers,
    })
    if (ignored?.skipped != null) yield* skipped(teamId, taskId, task.attempt, "record", ignored.skipped)
    return true
  })

  /** Plan 2.5: merges every ready task again from the start commit, in order. */
  const merge = Effect.fnUntraced(function* (teamId: string) {
    const team = yield* load(teamId)
    const g = team.git
    if (repo === undefined || g?.base == null || g.blocked !== null || g.merge.conflict !== null) return false
    const wanted = wantedMerge(team, g)
    if (wanted.length === 0) return false
    const reason = yield* recheck(
      teamId,
      team,
      wanted.map((w) => w.taskId),
      false,
    )
    if (reason !== null) {
      yield* blocked(
        teamId,
        "merge",
        reason,
        wanted.map((w) => w.taskId),
      )
      return true
    }
    const author = yield* promise(() => git.identity(repo))
    const outcome = yield* promise(() => git.mergeAll(repo, g.base!, wanted, author))
    const ref = teamRef(teamId, "merge")
    switch (outcome._tag) {
      case "Failed":
        yield* blocked(
          teamId,
          "merge",
          outcome.reason,
          wanted.map((w) => w.taskId),
        )
        return true
      case "Conflict": {
        // The merge ref stays at the last result without a conflict.
        yield* promise(() => git.moveRef(repo, ref, outcome.at, null))
        const { entries, at, taskId, files } = outcome
        yield* system(teamId, { _tag: "RecordConflict", entries, at, taskId, files })
        return true
      }
      case "Merged": {
        yield* promise(() => git.moveRef(repo, ref, outcome.commit, null))
        const { entries, commit } = outcome
        // Started from a direct task: its new files are saved too, and nobody has confirmed them yet.
        const all = team.from === undefined ? null : yield* promise(() => git.newFiles(repo, team.from!.base, commit))
        if (team.from !== undefined && all === null) {
          const ids = wanted.map((w) => w.taskId)
          yield* blocked(teamId, "merge", "could not list the new files", ids)
          return true
        }
        const { newFiles, newFilesComplete } =
          all === null ? outcome : { newFiles: all.files, newFilesComplete: all.complete }
        yield* system(teamId, { _tag: "RecordMerge", entries, commit, newFiles, newFilesComplete })
        return true
      }
    }
  })

  /** The conflicting merge again, as a commit whose files hold the conflict markers. */
  const conflictCommit = (teamId: string, at: string, theirs: string, taskId: string) =>
    promise(async () => {
      const merged = await git.mergeTree(repo!, at, theirs)
      if (merged === null) return null
      const author = await git.identity(repo!)
      const commit = await git.mergeCommit(
        repo!,
        merged.tree,
        [at, theirs],
        `C3Code: conflict in task ${taskId}, not resolved`,
        author,
      )
      if (commit !== null) await git.moveRef(repo!, teamRef(teamId, "conflict"), commit, null)
      return commit === null ? null : { commit, tree: merged.tree }
    })

  /** Decision 8, by the agent: the worker's worktree gets the conflicting merge, markers and all. */
  const prepareRework = Effect.fnUntraced(function* (teamId: string, taskId: string) {
    const team = yield* load(teamId)
    const g = team.git
    const task = g === null ? null : taskGit(g, taskId)
    const worker = workerOf(team, taskId)
    const worktree = worker === undefined ? undefined : own(team.worktrees, worker.id)
    if (repo === undefined || task?.prepare !== "conflict" || task.conflictBase === null || worktree === undefined) {
      return false
    }
    const theirs = yield* refValue(teamRef(teamId, `tasks/${taskId}`))
    if (theirs === null) return false
    const made = yield* conflictCommit(teamId, task.conflictBase, theirs, taskId)
    if (made === null) return false
    const ok = yield* promise(() => git.out(worktree.path, ["read-tree", "-u", "--reset", made.tree]))
    if (ok === null) return false
    yield* system(teamId, { _tag: "RecordReworkPrepared", taskId, attempt: task.attempt })
    return true
  })

  /** Decision 8, by the user: a worktree of the conflicting merge for them to fix. */
  const prepareConflict = Effect.fnUntraced(function* (teamId: string) {
    const team = yield* load(teamId)
    const conflict = team.git?.merge.conflict ?? null
    if (repo === undefined || conflict === null || conflict.by !== "user" || conflict.path !== null) return false
    const theirs = mergeable(team.git!, conflict.taskId)
    if (theirs === null) return false
    const made = yield* conflictCommit(teamId, conflict.at, theirs, conflict.taskId)
    if (made === null) return false
    const path = join(options.workRoot, teamId, `conflict-${conflict.taskId}-${short(conflict.at)}`)
    if (!existsSync(path)) {
      mkdirSync(join(options.workRoot, teamId), { recursive: true, mode: 0o700 })
      if ((yield* promise(() => git.out(repo, ["worktree", "add", "--detach", path, made.commit]))) === null)
        return false
    }
    yield* system(teamId, { _tag: "RecordConflictWorktree", at: conflict.at, path })
    return true
  })

  /** Decision 8: records the user's resolution, unless conflict markers are left. */
  const recordResolution = Effect.fnUntraced(function* (teamId: string, request: number) {
    const team = yield* load(teamId)
    const conflict = team.git?.merge.conflict ?? null
    if (repo === undefined || conflict?.request !== request || conflict.path === null) return false
    const theirs = mergeable(team.git!, conflict.taskId)
    if (theirs === null) return false
    const markers = git.conflictMarkers(conflict.path, conflict.files)
    if (markers.length > 0) {
      yield* system(teamId, { _tag: "RecordResolution", request, commit: null, markers })
      return true
    }
    const author = yield* promise(() => git.identity(repo))
    const made = yield* promise(() =>
      git.recordWorktree(conflict.path!, {
        parents: [conflict.at, theirs],
        message: `C3Code: conflict in task ${conflict.taskId}, resolved by the user\n\nC3Code-Task: ${conflict.taskId}`,
        exclude: [],
        author,
        scratch: scratch(teamId),
      }),
    )
    if (made === null) return false
    if (made === "timeout") {
      const why = "recording your resolution took longer than git's time limit"
      yield* blocked(teamId, "merge", why, [conflict.taskId])
      return true
    }
    yield* system(teamId, { _tag: "RecordResolution", request, commit: made.commit, markers: [] })
    return true
  })

  /** Plan 2.6: a detached worktree of the merged result for the reviewer. */
  const prepareReview = Effect.fnUntraced(function* (teamId: string, commit: string) {
    const team = yield* load(teamId)
    if (repo === undefined || team.git?.merge.commit !== commit || team.git.review?.commit === commit) return false
    const reviewer = own(team.agents, "reviewer")
    if (reviewer !== undefined && reviewer.process !== "requested" && !hasEnded(reviewer.process)) return false
    // One review worktree per team, moved to each new result. It is the reviewer's folder,
    // named after it like every agent's, and the same in every run (and in the replays).
    const path = join(options.workRoot, teamId, "reviewer")
    const ready = yield* promise(async () => {
      if (!existsSync(path)) {
        mkdirSync(join(options.workRoot, teamId), { recursive: true, mode: 0o700 })
        return (await git.out(repo, ["worktree", "add", "--detach", path, commit])) !== null
      }
      if ((await git.out(path, ["checkout", "--detach", "--force", commit])) === null) return false
      return (await git.out(path, ["clean", "-fdxq"])) !== null
    })
    if (!ready) return false
    yield* promise(() => git.moveRef(repo, teamRef(teamId, "review"), commit, null))
    yield* system(teamId, { _tag: "RecordReviewWorktree", commit, path })
    return true
  })

  /** Plan 2.6: anything changed in the review worktree voids the review. */
  const checkReview = Effect.fnUntraced(function* (teamId: string, commit: string) {
    const team = yield* load(teamId)
    const review = team.git?.review ?? null
    const reviewer = own(team.agents, "reviewer")
    if (repo === undefined || review?.commit !== commit || review.status !== "ready" || reviewer === undefined) {
      return false
    }
    const gone = yield* processesGone(processes, team, ["reviewer"])
    if (gone !== null) {
      yield* blocked(teamId, "review", gone, [])
      return true
    }
    const changed = yield* promise(async () => {
      const now = await git.worktreeTree(review.path, [], scratch(teamId))
      if (now === null) return null
      return git.changedBetween(repo, commit, now)
    })
    if (changed === null) {
      yield* blocked(teamId, "review", "could not read the review worktree", [])
      return true
    }
    yield* system(teamId, { _tag: "RecordReviewCheck", commit, changed })
    return true
  })

  /** Plan 2.8: a new branch at the merged result, only if no branch has that name. */
  const save = Effect.fnUntraced(function* (teamId: string, request: number) {
    const team = yield* load(teamId)
    const g = team.git
    const wanted = g?.save ?? null
    // R3: "uncertain" too, when the user chose to redo a save the server stopped during.
    const open = wanted?.status === "requested" || wanted?.status === "uncertain"
    if (repo === undefined || g?.base == null || wanted?.request !== request || !open) return false
    if (team.mode === "direct") return yield* saveDirect(teamId, team, request)
    const commit = g.merge.commit
    const fail = (reason: string) => system(teamId, { _tag: "RecordSaveFailed", request, reason, uncertain: false })
    if (commit === null) {
      yield* fail("there is no merged result")
      return true
    }
    const tasks = wantedMerge(team, g).map((w) => w.taskId)
    const reason = yield* recheck(teamId, team, tasks, true)
    if (reason !== null) {
      yield* blocked(teamId, "save", reason, tasks)
      yield* fail(reason)
      return true
    }
    const fromBase = yield* promise(
      async () => (await git.run({ cwd: repo, args: ["merge-base", "--is-ancestor", g.base!, commit] })).code === 0,
    )
    if (!fromBase) {
      yield* fail("the merged result does not start from the team's start commit")
      return true
    }
    const valid = yield* promise(() => git.out(repo, ["check-ref-format", "--branch", wanted.branch]))
    if (valid === null) {
      yield* fail(SAVE_BRANCH_REASON.invalid(wanted.branch))
      return true
    }
    const head = yield* refValue("HEAD")
    const written = yield* promise(() =>
      git.run({ cwd: repo, args: ["update-ref", `refs/heads/${wanted.branch}`, commit, ""] }),
    )
    if (written.code !== 0) {
      const existing = yield* refValue(`refs/heads/${wanted.branch}`)
      // Decision 9: a save cut short by a crash may have written it already. Recognized, not written twice.
      if (existing !== commit) {
        yield* fail(existing !== null ? SAVE_BRANCH_REASON.exists(wanted.branch) : SAVE_REASON.noBranch)
        return true
      }
    }
    yield* system(teamId, {
      _tag: "RecordSave",
      request,
      branch: wanted.branch,
      commit,
      moved: head !== (team.from?.base ?? g.base),
    })
    return true
  })

  /** M6 plan 2.8: files the agent's CLI made when it started are not part of its work. */
  const startupFiles = Effect.fnUntraced(function* (teamId: string, agentId: string) {
    const team = yield* load(teamId)
    const agent = own(team.agents, agentId)
    const worktree = own(team.worktrees, agentId)
    if (team.git === null || agent?.taskId == null || worktree === undefined) return
    // Continued after a stop, or sent back: its worktree holds its own new files, which are its work.
    // They were taken for startup files up to v0.1.1 when it had not delivered yet, and left out of its result.
    const events = yield* Effect.orDie(store.events(teamId))
    if (events.some(({ event }) => event._tag === "TurnSending" && event.agentId === agentId)) return
    const listed = yield* promise(() => git.out(worktree.path, ["ls-files", "-o", "--exclude-standard", "-z"]))
    if (listed === null) return
    const files = listed.split("\0").filter((f) => f !== "")
    if (files.length === 0) return
    yield* system(teamId, { _tag: "RecordStartupFiles", agentId, files })
  })

  /**
   * v0.1.2: a direct task's worktree after a turn, as a commit outside the user's branches. The
   * agent may still run, and may start background programs, so saving compares the files again.
   */
  const snapshot = Effect.fnUntraced(function* (teamId: string) {
    const team = yield* load(teamId)
    const g = team.git
    const agent = own(team.agents, SOLO_AGENT)
    const worktree = own(team.worktrees, SOLO_AGENT)
    if (repo === undefined || g?.base == null || agent === undefined || worktree === undefined) return false
    if (!snapshotDue(team) || g.blocked !== null) return false
    const task = taskGit(g, SOLO_TASK)
    const ref = teamRef(teamId, `tasks/${SOLO_TASK}`)
    const previous = yield* refValue(ref)
    const parent = previous ?? g.base
    const author = yield* promise(() => git.identity(repo))
    const made = yield* promise(() =>
      git.recordWorktree(worktree.path, {
        parents: [parent],
        message: "C3Code: snapshot of a direct task",
        exclude: task.startupFiles,
        author,
        scratch: scratch(teamId),
      }),
    )
    const stuck = (reason: string) => Effect.as(blocked(teamId, "record", reason, [SOLO_TASK]), true)
    if (made === "timeout") return yield* stuck("reading the changes took longer than git's time limit")
    if (made === null) return yield* stuck("could not read the worktree's changes")
    // A turn that changed nothing gives no new commit, so what was saved stays saved.
    const same = (yield* refValue(`${parent}^{tree}`)) === made.tree
    const commit = same ? parent : made.commit
    if (!same && !(yield* promise(() => git.moveRef(repo, ref, commit, previous)))) {
      return yield* stuck(`could not move ${ref}`)
    }
    const changed = yield* promise(() => git.changedBetween(repo, g.base!, commit))
    const added = yield* promise(() => git.newFiles(repo, g.base!, commit))
    if (changed === null || added === null) return yield* stuck("could not list the changed files")
    yield* system(teamId, {
      _tag: "RecordSnapshot",
      attempt: task.attempt,
      commit,
      changed,
      unapproved: withoutApproval(team, agent, worktree.path, changed),
      newFiles: added.files,
      newFilesComplete: added.complete,
    })
    return true
  })

  /** Whether some folder has this branch checked out: moving it would show changes there nobody made. */
  const checkedOut = (branch: string) =>
    promise(async () => {
      const listed = await git.out(repo!, ["worktree", "list", "--porcelain"])
      return listed === null || listed.split("\n").includes(`branch refs/heads/${branch}`)
    })

  /**
   * v0.1.2: saves a direct task's snapshot as one commit on top of the last save. Unlike a
   * team's result its agent may still run, so the files are compared before the commit is
   * made and again right before the branch is written.
   */
  const saveDirect = Effect.fnUntraced(function* (teamId: string, team: Team, request: number) {
    const g = team.git!
    const { branch, from, message: given } = g.save!
    const fail = (reason: string, more: { readonly again?: true; readonly configHash?: string } = {}) =>
      Effect.as(system(teamId, { _tag: "RecordSaveFailed", request, reason, uncertain: false, ...more }), true)
    const worktree = own(team.worktrees, SOLO_AGENT)
    const busy = directBusy(team)
    if (busy !== null) return yield* fail(busy)
    if (worktree === undefined || from === undefined || g.merge.commit !== from) {
      return yield* fail(SAVE_REASON.notSeen)
    }
    const tree = yield* refValue(`${from}^{tree}`)
    const unchanged = promise(
      async () =>
        tree !== null &&
        (await git.worktreeTree(worktree.path, taskGit(g, SOLO_TASK).startupFiles, scratch(teamId))) === tree,
    )
    const changed = SAVE_REASON.filesChanged
    if (!(yield* unchanged)) return yield* fail(changed, { again: true })
    const common = yield* promise(() => git.commonDir(repo!))
    const configHash = common === null ? null : git.configHash(common)
    if (configHash === null) return yield* fail(SAVE_REASON.configUnreadable)
    if (configHash !== g.configHash) {
      // You may have changed it yourself over a long task, so it is said once and then accepted.
      const reason = SAVE_REASON.configChanged
      return yield* fail(reason, { configHash })
    }
    if ((yield* promise(() => git.out(repo!, ["check-ref-format", "--branch", branch]))) === null) {
      return yield* fail(SAVE_BRANCH_REASON.invalid(branch))
    }
    // The same inputs give the same commit, so a save cut short by a crash is recognized below.
    const last = g.saved
    const parent = last?.commit ?? g.base!
    const env = yield* promise(async () => {
      const date = await git.commitDate(repo!, from)
      const author = await git.identity(repo!)
      return { ...author, ...(date === null ? {} : { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }) }
    })
    const nothingNew = last !== undefined && (yield* refValue(`${last.commit}^{tree}`)) === tree
    const message = given?.trim() ?? commitSubject(team.goal)
    const made = nothingNew
      ? last.commit
      : ((yield* promise(() => git.out(repo!, ["commit-tree", tree!, "-p", parent, "-m", message], { env })))?.trim() ??
        null)
    if (made === null) return yield* fail(SAVE_REASON.noCommit)
    const ref = `refs/heads/${branch}`
    const existing = yield* refValue(ref)
    if (existing !== made) {
      if (existing !== null && (branch !== last?.branch || existing !== last.commit)) {
        return yield* fail(
          branch === last?.branch ? SAVE_BRANCH_REASON.movedSince(branch) : SAVE_BRANCH_REASON.exists(branch),
        )
      }
      if (existing !== null && (yield* checkedOut(branch))) {
        return yield* fail(SAVE_BRANCH_REASON.checkedOut(branch))
      }
      if (!(yield* unchanged)) return yield* fail(changed, { again: true })
      const written = yield* promise(() => git.run({ cwd: repo!, args: ["update-ref", ref, made, existing ?? ""] }))
      if (written.code !== 0) return yield* fail(SAVE_REASON.noBranch)
    }
    const head = yield* refValue("HEAD")
    yield* system(teamId, { _tag: "RecordSave", request, branch, commit: made, moved: head !== g.base })
    return true
  })

  /** The GetChanges RPC: what the user reads about the merged result. */
  const changes = (teamId: string) =>
    Effect.gen(function* () {
      const team = yield* store.load(teamId).pipe(Effect.orElseSucceed(() => null))
      if (team === null || repo === undefined) return yield* new Rejected({ reason: "no such team with a repository" })
      const view = yield* promise(() => git.changesView(repo, team))
      if (typeof view === "string") return yield* new Rejected({ reason: view })
      return view
    })

  return {
    changes,
    inspect,
    finish,
    record,
    merge,
    snapshot,
    prepareRework,
    prepareConflict,
    recordResolution,
    prepareReview,
    checkReview,
    save,
    startupFiles,
  }
}
