/**
 * M3 F7, the outside check by itself (src/outsideCheck.ts): refs and what it cannot read.
 * test/m3.test.ts runs it around a team with simulated agents.
 */
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { compareOutside, snapshotFolder, snapshotRepo } from "../src/outsideCheck.ts"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const gitIn = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim()

const makeRepo = () => {
  const repo = mkdtempSync(join(tmpdir(), "m3-outside-"))
  dirs.push(repo)
  writeFileSync(join(repo, "a.txt"), "a\n")
  gitIn(repo, "init", "-q", "-b", "main")
  gitIn(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", ".")
  gitIn(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "start")
  return repo
}

describe("F7: the outside check", () => {
  it("reports a change to a ref other than C3Code's worker branches", async () => {
    const repo = makeRepo()
    const before = await snapshotRepo(repo)
    gitIn(repo, "branch", "c3code/team/w-api")
    expect(compareOutside({ folders: [], repo: before }, { folders: [], repo: await snapshotRepo(repo) }).clean).toBe(
      true,
    )
    gitIn(repo, "branch", "someone-else")
    expect(compareOutside({ folders: [], repo: before }, { folders: [], repo: await snapshotRepo(repo) }).repo).toEqual(
      {
        repo,
        changed: ["refs"],
        unknown: false,
      },
    )
  })

  it("says when it could not tell", async () => {
    const before = {
      folders: [snapshotFolder(join(tmpdir(), "m3-missing-folder"))],
      repo: await snapshotRepo(tmpdir()),
    }
    const changes = compareOutside(before, before)
    expect(changes.clean).toBe(false)
    expect(changes.folders[0]!.incomplete).toBe(true)
    expect(changes.repo!.unknown).toBe(true)
  })
})
