/**
 * M3 F7, the outside check by itself (src/outsideCheck.ts): refs and what it cannot read.
 * test/m3.test.ts runs it around a team with simulated agents.
 */
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { compareOutside, snapshotFolder, snapshotRepo } from "../src/infra/outsideCheck.ts"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o700)
    rmSync(dir, { recursive: true, force: true })
  }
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
  // M6 decision 7: C3Code's refs are under refs/c3code/, not worker branches (PORTING.md).
  it("reports a change to a ref other than C3Code's own", async () => {
    const repo = makeRepo()
    const before = await snapshotRepo(repo)
    gitIn(repo, "update-ref", "refs/c3code/team/tasks/api", "HEAD")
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

  it("M6 plan 3: reports a file changed twice, and a change to the index", async () => {
    const repo = makeRepo()
    writeFileSync(join(repo, "a.txt"), "changed once\n")
    const before = await snapshotRepo(repo)
    writeFileSync(join(repo, "a.txt"), "changed twice\n")
    expect(compareOutside({ folders: [], repo: before }, { folders: [], repo: await snapshotRepo(repo) }).repo).toEqual(
      { repo, changed: ["files"], unknown: false },
    )
    const middle = await snapshotRepo(repo)
    gitIn(repo, "add", "a.txt")
    expect(
      compareOutside({ folders: [], repo: middle }, { folders: [], repo: await snapshotRepo(repo) }).repo!.changed,
    ).toContain("index")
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

  it("leaves out an ignored folder given by a path through a link, as $TMPDIR is on macOS", () => {
    const real = realpathSync(mkdtempSync(join(tmpdir(), "m3-outside-real-")))
    dirs.push(real)
    const shared = join(real, "shared")
    mkdirSync(join(shared, "run"), { recursive: true })
    // The run's own folder, named through a link, while the snapshot walks the real path.
    symlinkSync(real, join(real, "alias"))
    const runByLink = join(real, "alias", "shared", "run")
    const before = { folders: [snapshotFolder(shared, [runByLink])], repo: null }
    writeFileSync(join(shared, "run", "own-file.txt"), "x")
    const after = { folders: [snapshotFolder(shared, [runByLink])], repo: null }
    expect(compareOutside(before, after).clean).toBe(true)
  })

  it("records a folder it cannot read instead of giving up, and sees when that changes", () => {
    const shared = mkdtempSync(join(tmpdir(), "m3-outside-locked-"))
    dirs.push(shared)
    // Not named TemporaryItems: macOS itself keeps a folder of that name in $TMPDIR unreadable.
    const locked = join(shared, "locked")
    mkdirSync(locked)
    chmodSync(locked, 0o000)
    const before = { folders: [snapshotFolder(shared)], repo: null }
    const same = compareOutside(before, { folders: [snapshotFolder(shared)], repo: null })
    expect(same.clean).toBe(true)
    expect(same.folders[0]!.incomplete).toBe(false)
    chmodSync(locked, 0o700)
    writeFileSync(join(locked, "new.txt"), "x")
    const changed = compareOutside(before, { folders: [snapshotFolder(shared)], repo: null })
    expect(changed.clean).toBe(false)
    expect(changed.folders[0]!.changed).toContain("locked")
  })
})
