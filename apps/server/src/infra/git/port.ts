/**
 * The application's GitPort (app/ports.ts), served by C3Code's git runner: every call
 * goes through runner.ts (M6 plan 2.3).
 */
import * as Layer from "effect/Layer"
import { GitPort } from "../../app/ports.ts"
import { changedFiles } from "../git.ts"
import { changesView } from "./changes.ts"
import { mergeAll, mergeCommit, mergeTree, moveRef, newFiles } from "./merge.ts"
import {
  changedBetween,
  commitDate,
  conflictMarkers,
  identity,
  ignoredFingerprint,
  recordWorktree,
  worktreeTree,
} from "./record.ts"
import { commonDir, configHash, inspectRepo } from "./repo.ts"
import { type GitOptions, makeGit } from "./runner.ts"

export const gitPort = (options: GitOptions) =>
  Layer.sync(GitPort, () => {
    const git = makeGit(options)
    return {
      run: git.run,
      out: git.out,
      identity: (repo) => identity(git, repo),
      recordWorktree: (worktree, record) => recordWorktree(git, worktree, record),
      worktreeTree: (worktree, exclude, scratch) => worktreeTree(git, worktree, exclude, scratch),
      ignoredFingerprint: (worktree, budgetMs) => ignoredFingerprint(git, worktree, budgetMs),
      changedBetween: (cwd, from, to) => changedBetween(git, cwd, from, to),
      conflictMarkers,
      mergeAll: (repo, base, tasks, author) => mergeAll(git, repo, base, tasks, author),
      mergeTree: (cwd, ours, theirs) => mergeTree(git, cwd, ours, theirs),
      mergeCommit: (cwd, tree, parents, message, author) => mergeCommit(git, cwd, tree, parents, message, author),
      moveRef: (repo, ref, to, from) => moveRef(git, repo, ref, to, from),
      commonDir: (repo) => commonDir(git, repo),
      configHash,
      inspectRepo: (repo, tasks, from) => inspectRepo(git, repo, tasks, from),
      newFiles: (repo, from, to) => newFiles(git, repo, from, to),
      commitDate: (repo, commit) => commitDate(git, repo, commit),
      changesView: (repo, team) => changesView(git, repo, team),
      changedFiles,
    }
  })
