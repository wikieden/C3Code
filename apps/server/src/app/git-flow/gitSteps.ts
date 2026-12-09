/**
 * M6: the outbox intents of the Git layer (plan 2.4 to 2.8). Each step reads the state
 * again, does its git work through the runner, and reports what it found as a system
 * command. `decide` makes every decision; this file only looks and writes commits and refs.
 */
import * as Effect from "effect/Effect"
import { existsSync, mkdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { Rejected, type Team, type Unapproved } from "@c3code/contracts"
import { capabilitiesOf } from "../../runtime/chat/adapters.ts"
import { hasEnded, own } from "../../domain/index.ts"
import { mergeable, taskGit, wantedMerge, workerOf } from "../../domain/git.ts"
import { outsideScope } from "../../infra/git.ts"
import { changesView } from "../../infra/git/changes.ts"
import { mergeAll, mergeCommit, mergeTree, moveRef, teamRef } from "../../infra/git/merge.ts"
import {
  changedBetween,
  conflictMarkers,
  identity,
  ignoredFingerprint,
  recordWorktree,
  worktreeTree,
} from "../../infra/git/record.ts"
import { commonDir, configHash, inspectRepo } from "../../infra/git/repo.ts"
import { makeGit } from "../../infra/git/runner.ts"
import { checkLaunch } from "../../infra/processes.ts"
import type { makeLaunches } from "../../runtime/launches.ts"
import { launchOf, type Runtime } from "../../runtime/runtime.ts"

type Launches = ReturnType<typeof makeLaunches>

const promise = <A>(f: () => Promise<A>) => Effect.promise(f)

const short = (commit: string) => commit.slice(0, 12)

/** Plan 2.7 step 1: no process left from the launches whose worktrees are used. */
const processesGone = (team: Team, agentIds: ReadonlyArray<string>) =>
  promise(async () => {
    for (const id of agentIds) {
      const agent = own(team.agents, id)
      if (agent === undefined) continue
      // Waiting to start: only an earlier launch of it could still be running.
      if (agent.process !== "requested" && !hasEnded(agent.process)) return `${id} is still running`
      const launch = launchOf(agent)
      if (launch === null) continue
      const check = await checkLaunch(launch)
      if (check === "alive") return `processes from ${id}'s launch are still running`
      if (check === "unknown") return `could not check ${id}'s processes`
    }
    return null
  })

export const makeGitSteps = (rt: Runtime, steps: { readonly stop: Launches["stop"] }) => {
  const { options, store, system } = rt
  const repo = options.repo
  const git = makeGit({ workRoot: options.workRoot, home: options.gitHome, log: options.gitLog })
  const scratch = (teamId: string) => join(options.workRoot, teamId, ".c3code-index")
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
    if (repo === undefined || team.pending?.version !== version) return false
    const found = yield* promise(() => inspectRepo(git, repo, team.pending!.plan.tasks))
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
      const gone = yield* processesGone(team, [...workers, ...reviewer])
      if (gone !== null) return gone
      return yield* promise(async () => {
        for (const taskId of taskIds) {
          const worker = workerOf(team, taskId)
          const record = taskGit(g, taskId).record
          const worktree = worker === undefined ? undefined : own(team.worktrees, worker.id)
          if (record === null || worktree === undefined) return `task ${taskId} has no record`
          const recorded = (await git.out(repo!, ["rev-parse", `${record.commit}^{tree}`]))?.trim()
          const now = await worktreeTree(git, worktree.path, taskGit(g, taskId).startupFiles, scratch(teamId))
          if (now === null) return `could not read task ${taskId}'s worktree`
          if (now !== recorded) return `files in task ${taskId}'s worktree changed after it was recorded`
          if (record.ignoredComplete) {
            const ignored = await ignoredFingerprint(git, worktree.path)
            if (ignored === null) return `could not read task ${taskId}'s ignored files`
            if (ignored.hash !== record.ignoredHash) return `ignored files in task ${taskId}'s worktree changed`
          }
        }
        const common = await commonDir(git, repo!)
        if (common === null || configHash(common) !== g.configHash) return "the repository's config or hooks changed"
        return null
      })
    })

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
    const gone = yield* processesGone(team, [worker.id])
    if (gone !== null) {
      yield* blocked(teamId, "record", gone, [taskId])
      return true
    }
    const ref = teamRef(teamId, `tasks/${taskId}`)
    const previous = yield* refValue(ref)
    const base = g.base
    const parents = [...new Set([...(task.conflictBase === null ? [] : [task.conflictBase]), previous ?? base])]
    const author = yield* promise(() => identity(git, repo))
    const made = yield* promise(() =>
      recordWorktree(git, worktree.path, {
        parents,
        message: `C3Code: task ${taskId}, attempt ${task.attempt}\n\nC3Code-Task: ${taskId}`,
        exclude: task.startupFiles,
        author,
        scratch: scratch(teamId),
      }),
    )
    if (made === null) {
      yield* blocked(teamId, "record", `could not record task ${taskId}'s worktree`, [taskId])
      return true
    }
    if (!(yield* promise(() => moveRef(git, repo, ref, made.commit, previous)))) {
      yield* blocked(teamId, "record", `could not move ${ref}`, [taskId])
      return true
    }
    const changed = (yield* promise(() => changedBetween(git, repo, base, made.commit))) ?? []
    const ignored = yield* promise(() => ignoredFingerprint(git, worktree.path))
    // Plan 2.4 step 4: only for agents whose CLI may change files without asking.
    let unapproved: Unapproved | null = null
    if ((options.capabilities ?? capabilitiesOf())(worker.provider).gateStrength === "cooperative") {
      const mine = team.approvals.filter((a) => a.agentId === worker.id)
      const approved = new Set(
        mine
          .filter((a) => a.state === "done" && a.request.kind === "file-change")
          .flatMap((a) => a.request.files ?? [])
          .map((f) => relative(worktree.path, resolve(worktree.path, f))),
      )
      unapproved = {
        files: changed.filter((f) => !approved.has(f)),
        tools: team.unapproved.filter((u) => u.agentId === worker.id).map((u) => ({ tool: u.tool, detail: u.detail })),
        // Decision 4: what approved commands changed still counts above; they are listed for context.
        commands: mine
          .filter((a) => a.state === "done" && a.request.kind === "command")
          .map((a) => a.request.command ?? a.request.tool ?? "a command"),
      }
    }
    const markers = task.conflictBase === null ? [] : conflictMarkers(worktree.path, changed)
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
    const author = yield* promise(() => identity(git, repo))
    const outcome = yield* promise(() => mergeAll(git, repo, g.base!, wanted, author))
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
        yield* promise(() => moveRef(git, repo, ref, outcome.at, null))
        const { entries, at, taskId, files } = outcome
        yield* system(teamId, { _tag: "RecordConflict", entries, at, taskId, files })
        return true
      }
      case "Merged": {
        yield* promise(() => moveRef(git, repo, ref, outcome.commit, null))
        const { entries, commit, newFiles, newFilesComplete } = outcome
        yield* system(teamId, { _tag: "RecordMerge", entries, commit, newFiles, newFilesComplete })
        return true
      }
    }
  })

  /** The conflicting merge again, as a commit whose files hold the conflict markers. */
  const conflictCommit = (teamId: string, at: string, theirs: string, taskId: string) =>
    promise(async () => {
      const merged = await mergeTree(git, repo!, at, theirs)
      if (merged === null) return null
      const author = await identity(git, repo!)
      const commit = await mergeCommit(
        git,
        repo!,
        merged.tree,
        [at, theirs],
        `C3Code: conflict in task ${taskId}, not resolved`,
        author,
      )
      if (commit !== null) await moveRef(git, repo!, teamRef(teamId, "conflict"), commit, null)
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
    const markers = conflictMarkers(conflict.path, conflict.files)
    if (markers.length > 0) {
      yield* system(teamId, { _tag: "RecordResolution", request, commit: null, markers })
      return true
    }
    const author = yield* promise(() => identity(git, repo))
    const made = yield* promise(() =>
      recordWorktree(git, conflict.path!, {
        parents: [conflict.at, theirs],
        message: `C3Code: conflict in task ${conflict.taskId}, resolved by the user\n\nC3Code-Task: ${conflict.taskId}`,
        exclude: [],
        author,
        scratch: scratch(teamId),
      }),
    )
    if (made === null) return false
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
    yield* promise(() => moveRef(git, repo, teamRef(teamId, "review"), commit, null))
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
    const gone = yield* processesGone(team, ["reviewer"])
    if (gone !== null) {
      yield* blocked(teamId, "review", gone, [])
      return true
    }
    const changed = yield* promise(async () => {
      const now = await worktreeTree(git, review.path, [], scratch(teamId))
      if (now === null) return null
      return changedBetween(git, repo, commit, now)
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
    if (repo === undefined || g?.base == null || wanted?.request !== request || wanted.status !== "requested")
      return false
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
      yield* fail(`"${wanted.branch}" is not a valid branch name`)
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
        yield* fail(
          existing !== null
            ? `a branch named "${wanted.branch}" already exists; it was not changed`
            : "could not write the branch",
        )
        return true
      }
    }
    yield* system(teamId, { _tag: "RecordSave", request, branch: wanted.branch, commit, moved: head !== g.base })
    return true
  })

  /** M6 plan 2.8: files the agent's CLI made when it started are not part of its work. */
  const startupFiles = Effect.fnUntraced(function* (teamId: string, agentId: string) {
    const team = yield* load(teamId)
    const agent = own(team.agents, agentId)
    const worktree = own(team.worktrees, agentId)
    if (team.git === null || agent?.taskId == null || worktree === undefined) return
    const listed = yield* promise(() => git.out(worktree.path, ["ls-files", "-o", "--exclude-standard", "-z"]))
    if (listed === null) return
    const files = listed.split("\0").filter((f) => f !== "")
    // A relaunch (rework) finds the worker's own new files: only those the record does not hold yet count.
    const recorded = taskGit(team.git, agent.taskId).attempt > 0
    if (files.length === 0 || recorded) return
    yield* system(teamId, { _tag: "RecordStartupFiles", agentId, files })
  })

  /** The GetChanges RPC: what the user reads about the merged result. */
  const changes = (teamId: string) =>
    Effect.gen(function* () {
      const team = yield* store.load(teamId).pipe(Effect.orElseSucceed(() => null))
      if (team === null || repo === undefined) return yield* new Rejected({ reason: "no such team with a repository" })
      const view = yield* promise(() => changesView(git, repo, team))
      if (typeof view === "string") return yield* new Rejected({ reason: view })
      return view
    })

  return {
    git,
    changes,
    inspect,
    finish,
    record,
    merge,
    prepareRework,
    prepareConflict,
    recordResolution,
    prepareReview,
    checkReview,
    save,
    startupFiles,
  }
}
