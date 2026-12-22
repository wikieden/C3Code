/**
 * The folder an agent works in, for both runtimes (chat and terminal): a worktree of the
 * repository for a worker with tools, the merged result for a reviewer, otherwise an empty
 * folder of its own. Never the server's folder.
 */
import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import type { Agent, Team } from "@c3code/core"
import { moveRef, teamRef } from "../infra/git/merge.ts"
import type { makeGit } from "../infra/git/runner.ts"

type Git = ReturnType<typeof makeGit>

/** The roles that change files, each in a worktree of its own. */
export const worksInWorktree = (agent: Agent) => agent.role === "worker" || agent.role === "solo"

/**
 * A detached worktree of the repository (M6 decision 7). A relaunch reuses it, with the
 * work so far. With the Git layer, every worktree starts from the team's start commit,
 * recorded once when the plan was approved; C3Code's ref keeps that commit.
 */
export const makeWorktree = async (git: Git, repo: string, teamId: string, team: Team, agent: Agent, path: string) => {
  const base = team.git === null ? (await git.out(repo, ["rev-parse", "HEAD"]))?.trim() : team.git.base
  if (base == null || base === "") return null
  const branch = team.git === null || agent.taskId === null ? "" : teamRef(teamId, `tasks/${agent.taskId}`)
  if (team.git !== null && !(await moveRef(git, repo, teamRef(teamId, "base"), base, null))) return null
  if (existsSync(path)) {
    return (await git.out(path, ["rev-parse", "--is-inside-work-tree"]))?.trim() === "true"
      ? { path, branch, base }
      : null
  }
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 })
  const added = await git.out(repo, ["worktree", "add", "--detach", path, base])
  return added === null ? null : { path, branch, base }
}
