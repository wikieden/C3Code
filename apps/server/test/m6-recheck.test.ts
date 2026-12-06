/**
 * M6 pass criterion 9 (plan 2.7): before each merge and each save, C3Code checks again. Each
 * kind of change after the record, once before a merge and once before a save, stops the
 * operation with the reason. And a change made after the check never reaches the result,
 * because merging reads only the recorded commits.
 */
import { type ChildProcess, spawn } from "node:child_process"
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Team } from "@c3code/contracts"
import type { World } from "./harness.ts"
import { autoApprove, fakePs, filesAt, gitIn, gitTask, makeRepo, startGitWorld, untilTeam, writes } from "./m6World.ts"

vi.setConfig({ testTimeout: 120_000 })

let world: World | undefined
const dirs: Array<string> = []
const stops: Array<() => Promise<void>> = []
const children: Array<ChildProcess> = []
afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL")
  for (const stop of stops.splice(0)) await stop()
  await world?.cleanup()
  world = undefined
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Context {
  readonly team: Team
  readonly repo: string
  readonly worktree: string
  readonly ps: ReturnType<typeof fakePs>
}

/** Each kind of change after the record (ui-design 4.3.1), and the reason C3Code gives. */
const KINDS: ReadonlyArray<{ readonly name: string; readonly make: (c: Context) => void; readonly reason: RegExp }> = [
  {
    name: "a process from the worker's launch is running",
    make: ({ team }) => {
      // Not a system program, so `ps` can read its environment even with SIP on.
      const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
        env: { PATH: process.env.PATH ?? "", C3_LAUNCH_ID: team.agents["w-api"]!.launchId! },
        stdio: "ignore",
      })
      children.push(child)
    },
    reason: /still running/,
  },
  {
    name: "a process C3Code cannot tell is the worker's",
    make: ({ team, ps }) => ps.stranger(team.agents["w-api"]!.pid!),
    reason: /could not check/,
  },
  { name: "processes cannot be listed", make: ({ ps }) => ps.fail(), reason: /could not check/ },
  {
    name: "a tracked file was changed",
    make: ({ worktree }) => appendFileSync(join(worktree, "src", "web", "a.txt"), "changed later\n"),
    reason: /changed after it was recorded/,
  },
  {
    name: "a new untracked file",
    make: ({ worktree }) => writeFileSync(join(worktree, "src", "api", "later.txt"), "new\n"),
    reason: /changed after it was recorded/,
  },
  {
    name: "a file was deleted",
    make: ({ worktree }) => rmSync(join(worktree, "src", "web", "a.txt")),
    reason: /changed after it was recorded/,
  },
  {
    name: "an ignored file changed",
    make: ({ worktree }) => writeFileSync(join(worktree, "later.log"), "ignored\n"),
    reason: /ignored files/,
  },
  {
    name: "the repository's hooks changed",
    make: ({ repo }) => writeFileSync(join(repo, ".git", "hooks", "post-commit"), "#!/bin/sh\nexit 0\n"),
    reason: /config or hooks changed/,
  },
]

/** One task, recorded; `outside` keeps it waiting for the user, so the check runs when the test says. */
const recorded = async (outside: boolean) => {
  const repo = makeRepo(dirs)
  const psDir = mkdtempSync(join(tmpdir(), "m6-ps-"))
  dirs.push(psDir)
  const ps = fakePs(psDir)
  const files: Record<string, string> = { "src/api/a.txt": "by api\n", ...(outside ? { "docs/out.txt": "x\n" } : {}) }
  world = await startGitWorld({
    repo,
    tasks: [gitTask("api")],
    env: { M1_PS_PATH: ps.path },
    behavior: { api: writes(files) },
  })
  const approver = autoApprove(world)
  stops.push(approver.stop)
  const team = await untilTeam(world, "the record", (t) =>
    t.git?.tasks.api?.record != null && (outside || t.git.merge.commit !== null) ? t : null,
  )
  return { team, repo, worktree: team.worktrees["w-api"]!.path, ps }
}

describe("M6 criterion 9: checked again before merging", () => {
  it.each(KINDS.map((k) => [k.name, k] as const))("%s: the merge is refused", async (_, kind) => {
    const context = await recorded(true)
    kind.make(context)
    expect((await world!.user({ _tag: "AcceptOutOfScope", taskId: "api" })).status).toBe(200)
    const team = await untilTeam(world!, "the refusal", (t) => (t.git?.blocked != null ? t : null))
    context.ps.normal()
    expect(team.git!.blocked).toMatchObject({ operation: "merge", tasks: ["api"] })
    expect(team.git!.blocked!.reason).toMatch(kind.reason)
    expect(team.git!.merge.commit).toBeNull()
    expect(() => gitIn(context.repo, "rev-parse", "--verify", "--quiet", "refs/c3code/team/merge")).toThrow()
  })
})

describe("M6 criterion 9: checked again before saving", () => {
  it.each(KINDS.map((k) => [k.name, k] as const))("%s: the save is refused", async (_, kind) => {
    const context = await recorded(false)
    kind.make(context)
    const { newFiles } = context.team.git!.merge
    expect((await world!.user({ _tag: "SaveResult", branch: "saved", newFiles })).status).toBe(200)
    const team = await untilTeam(world!, "the refusal", (t) => (t.git?.save?.status === "failed" ? t : null))
    context.ps.normal()
    expect(team.git!.blocked).toMatchObject({ operation: "save" })
    expect(team.git!.save!.detail).toMatch(kind.reason)
    expect(() => gitIn(context.repo, "rev-parse", "--verify", "--quiet", "refs/heads/saved")).toThrow()
  })

  it("a change made after the check does not reach the result", async () => {
    const { team, repo, worktree } = await recorded(false)
    const commit = team.git!.merge.commit!
    writeFileSync(join(worktree, "src", "api", "a.txt"), "changed after the merge\n")
    expect(filesAt(repo, commit)["src/api/a.txt"]).toBe("by api")
    // Saving checks again and finds the change.
    const save = await world!.user({ _tag: "SaveResult", branch: "saved", newFiles: team.git!.merge.newFiles })
    expect(save.status).toBe(200)
    const failed = await untilTeam(world!, "the refusal", (t) => (t.git?.save?.status === "failed" ? t : null))
    expect(failed.git!.save!.detail).toMatch(/changed after it was recorded/)
  })
})
