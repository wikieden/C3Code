/**
 * M6 pass criteria 2, 3 and 4 over the whole flow: a repository full of traps (every hook,
 * filters, merge and diff drivers, textconv, fsmonitor, in the repository's config and the
 * global one), a modified tracked file, a staged change, untracked and ignored files, a
 * stash and an `origin`. Two tasks run to the end: files outside their scope, a conflict in
 * a file with a custom merge driver, a rework that resolves it, and a save. Afterwards the
 * user's repository is the same byte for byte, no trap ran, and every git call C3Code made
 * was on the allowlist.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ALLOWED } from "../src/infra/git/runner.ts"
import { makeTrapRepo, snapshotUserRepo, type TrapRepo } from "./gitFixture.ts"
import type { World } from "./harness.ts"
import { autoApprove, filesAt, gitTask, startGitWorld, untilTeam, writes } from "./m6World.ts"

vi.setConfig({ testTimeout: 180_000 })

let world: World | undefined
let trap: TrapRepo | undefined
const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  await world?.cleanup()
  world = undefined
  trap?.cleanup()
  trap = undefined
})

const SAVED = "c3code-trap-result"

describe("M6 criteria 2 to 4: the whole flow on a repository full of traps", () => {
  it("leaves the user's repository as it was, runs no hook, filter or driver, and calls only allowed git commands", async () => {
    trap = makeTrapRepo()
    const before = snapshotUserRepo(trap)
    const gitLog = join(trap.root, "git-calls.jsonl")
    world = await startGitWorld({
      repo: trap.repo,
      gitHome: trap.home,
      gitLog,
      tasks: [gitTask("api"), gitTask("web")],
      behavior: {
        // Both change the file with a custom merge driver, outside their scopes: a conflict.
        api: {
          ...writes({
            "src/api/data.f": "changed, through the repo's filter\n",
            "src/api/notes.d": "changed, with the repo's diff driver\n",
            "src/shared.m": "one\nAPI\nthree\n",
          }),
          rework: [],
        },
        web: {
          ...writes({
            "src/web/data.gf": "changed, through the global filter\n",
            "src/web/notes.gd": "changed, with the global diff driver\n",
            "src/shared.m": "one\nWEB\nthree\n",
          }),
          rework: [],
        },
      },
    })
    const approver = autoApprove(world)
    stops.push(approver.stop)

    // The warnings named the replaced config (criterion 4).
    const first = await world.team()
    const replaced = first.git!.inspection!.warnings.find((w) => w.kind === "replaced-config")
    expect(replaced).toBeDefined()
    for (const name of ["repotrap", "globaltrap", "fsmonitor"]) expect(JSON.stringify(replaced)).toContain(name)

    // Outside their scopes: the user accepts both.
    for (const taskId of ["api", "web"]) {
      await untilTeam(world, `${taskId}'s record`, (t) => t.git?.tasks[taskId]?.record ?? null)
      expect((await world.user({ _tag: "AcceptOutOfScope", taskId })).status).toBe(200)
    }
    // The custom merge driver did not "merge" it: a conflict (criterion 4).
    const conflicted = await untilTeam(world, "the conflict", (t) => t.git?.merge.conflict ?? null)
    expect(conflicted.files).toEqual(["src/shared.m"])
    // No proposal from the lead in this run, so no agent can resolve it: the user does, in C3Code's worktree.
    expect((await world.user({ _tag: "ResolveConflict", by: "agent" })).body.rejected).toMatch(/not proposed/)
    expect((await world.user({ _tag: "ResolveConflict", by: "user" })).status).toBe(200)
    const path = await untilTeam(world, "the conflict worktree", (t) => t.git?.merge.conflict?.path ?? null)
    writeFileSync(join(path, "src", "shared.m"), "one\nAPI and WEB\nthree\n")
    expect((await world.user({ _tag: "MarkResolved" })).status).toBe(200)
    const merged = await untilTeam(world, "the merged result", (t) =>
      t.git?.merge.conflict === null && t.git.merge.entries.length === 2 ? t : null,
    )

    // A rework of one task, then the result is merged again.
    expect((await world.user({ _tag: "ReworkTask", taskId: "api", note: "once more" })).status).toBe(200)
    await untilTeam(world, "the reworked record", (t) => (t.git?.tasks.api?.record?.attempt === 1 ? t : null))
    expect((await world.user({ _tag: "AcceptOutOfScope", taskId: "api" })).status).toBe(200)
    const final = await untilTeam(world, "the merged result again", (t) =>
      t.git?.merge.conflict === null &&
      t.git.merge.entries.length === 2 &&
      t.git.merge.commit !== merged.git!.merge.commit
        ? t
        : null,
    )
    const files = filesAt(trap.repo, final.git!.merge.commit!)
    expect(files["src/shared.m"]).toBe("one\nAPI and WEB\nthree")
    expect(files["src/api/data.f"]).toBe("changed, through the repo's filter")
    expect(files["src/web/notes.gd"]).toBe("changed, with the global diff driver")
    expect(Object.values(files).some((text) => /^(<{7}|>{7}) /m.test(text))).toBe(false)

    // Saved to a new branch.
    const save = await world.user({ _tag: "SaveResult", branch: SAVED, newFiles: final.git!.merge.newFiles })
    expect(save.status).toBe(200)
    await untilTeam(world, "the save", (t) => (t.git?.save?.status === "saved" ? t : null))
    await approver.stop()
    await world.user({ _tag: "StopTeam" })
    await untilTeam(world, "the stop", (t) => (t.status === "stopped" ? t : null))

    // Criterion 2: the same, byte for byte, except the new branch.
    expect(snapshotUserRepo(trap, (ref) => ref === `refs/heads/${SAVED}`)).toEqual(before)
    // Criteria 3 and 4: no hook, filter, driver, textconv or fsmonitor ran.
    expect(trap.markers()).toEqual([])
    // Every call was on the allowlist.
    expect(existsSync(gitLog)).toBe(true)
    const calls = readFileSync(gitLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { readonly args: ReadonlyArray<string> })
    expect(calls.length).toBeGreaterThan(20)
    const subcommands = new Set(calls.map((c) => c.args[0] ?? ""))
    for (const sub of subcommands) expect([sub, ALLOWED.has(sub)]).toEqual([sub, true])
  })
})
