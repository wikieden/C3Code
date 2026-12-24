/**
 * v0.1.2 (DIRECT-TASK-DESIGN.md, 3c): a direct task's changes after each turn, and saving them
 * to a branch, again and again. Real git; the agent is simulated: a message that is a JSON list
 * of steps makes it do them.
 */
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Team } from "@c3code/core"
import type { WorkStep } from "../sim/script.ts"
import { type ServerOptions, World } from "./harness.ts"
import { autoApprove, cooperative, filesAt, getChanges, gitIn, gitTask, makeRepo } from "./m6World.ts"

vi.setConfig({ testTimeout: 120_000 })

const worlds: Array<World> = []
const dirs: Array<string> = []
const approvers: Array<ReturnType<typeof autoApprove>> = []
afterEach(async () => {
  for (const a of approvers.splice(0)) await a.stop()
  for (const w of worlds.splice(0)) await w.cleanup()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const file = (path: string, content: string): WorkStep => ({ kind: "file", path, content })
const silent = (content: string): WorkStep => ({ kind: "silent", path: "src/api/a.txt", content })
/** Its turn is over and the changes were read after it. */
const settled = (t: Team) =>
  t.agents.agent?.turn === null &&
  !t.messages.some((m) => m.delivery === "queued" || m.delivery === "sending") &&
  t.git?.tasks.task !== undefined &&
  t.git.tasks.task.record?.attempt === t.git.tasks.task.attempt

/** A direct task on a new repository, after the first turn, which did `work`. */
const begin = async (work: ReadonlyArray<WorkStep>, options: ServerOptions = {}, approve = true) => {
  const repo = makeRepo(dirs)
  const w = new World({ plan: { tasks: [], reviewer: null }, behavior: { solo: { work } } })
  worlds.push(w)
  const settings: ServerOptions = { access: "worker-tools", repo, ...options }
  await w.start(settings)
  if (approve) approvers.push(autoApprove(w))
  await w.user({ _tag: "StartDirect", task: "fix the typo\nand nothing else", provider: "sim-b" })
  return { w, repo, settings }
}
const more = async (w: World, ...work: ReadonlyArray<WorkStep>) => {
  const before = (await w.team()).git!.tasks.task!.attempt
  await w.user({ _tag: "SendToAgent", agentId: "agent", text: JSON.stringify(work) })
  return w.untilTeam("the next turn's changes", (t) => settled(t) && t.git!.tasks.task!.attempt > before)
}
const ask = async (w: World, branch: string, message?: string) =>
  w.user({
    _tag: "SaveResult",
    branch,
    newFiles: (await w.team()).git!.merge.newFiles,
    ...(message === undefined ? {} : { message }),
  })
/** Saves, and returns the finished save. */
const save = async (w: World, branch: string, message?: string) => {
  const reply = await ask(w, branch, message)
  expect(reply.status, JSON.stringify(reply.body)).toBe(200)
  const team = await w.untilTeam("the save's end", (t) => t.git?.save != null && t.git.save.status !== "requested")
  return team.git!.save!
}
const log = (repo: string, branch: string) => gitIn(repo, "log", "--format=%s", `main..${branch}`).split("\n")

describe("a direct task's changes and saving them", () => {
  it("change, look, save, change, look, save to the same branch: one commit each, the agent still there", async () => {
    const { w, repo } = await begin([file("src/api/a.txt", "one\n"), file("src/api/new.txt", "new\n")])
    const team = await w.untilTeam("the changes", settled)
    const seen = await getChanges(w)
    expect(seen.files.map((f) => [f.path, f.status])).toEqual([
      ["src/api/a.txt", "M"],
      ["src/api/new.txt", "A"],
    ])
    expect(seen.diff).toContain("+one")
    expect(team.git!.merge.newFiles).toEqual(["src/api/new.txt"])

    // New files have to be confirmed, as in a team.
    expect((await w.user({ _tag: "SaveResult", branch: "work", newFiles: [] })).status).toBe(409)
    const first = await save(w, "work")
    expect(first).toMatchObject({ status: "saved", branch: "work", moved: false })
    expect(gitIn(repo, "rev-parse", "work")).toBe(first.commit)
    expect(log(repo, "work")).toEqual(["fix the typo"])

    // A turn that changes nothing leaves nothing to save.
    const quiet = await more(w)
    expect(quiet.git!.merge.commit).toBe(team.git!.merge.commit)
    expect((await save(w, "work")).commit).toBe(first.commit)
    // Unless the user deleted the branch: then it is written again.
    gitIn(repo, "branch", "-D", "work")
    expect((await save(w, "work")).commit).toBe(first.commit)
    expect(gitIn(repo, "rev-parse", "work")).toBe(first.commit)

    await more(w, file("src/api/a.txt", "two\n"))
    expect((await getChanges(w)).diff).toContain("+two")
    const second = await save(w, "work")
    expect(second.status).toBe("saved")
    expect(log(repo, "work")).toEqual(["fix the typo", "fix the typo"])
    expect(gitIn(repo, "rev-parse", "work^")).toBe(first.commit)
    expect(filesAt(repo, "work")).toMatchObject({ "src/api/a.txt": "two", "src/api/new.txt": "new" })

    // The user's checkout is as it was, and the same session goes on.
    expect(gitIn(repo, "status", "--porcelain")).toBe("")
    expect(gitIn(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main")
    const after = await w.team()
    expect(after.agents.agent!.process).toBe("running")
    expect(after.agents.agent!.launchId).toBe(team.agents.agent!.launchId)
    expect(after.faults).toEqual([])
  })

  it("each save has the commit message the user gave, as written", async () => {
    const { w, repo } = await begin([file("src/api/a.txt", "one\n")])
    await w.untilTeam("the changes", settled)
    const body = (branch: string) => gitIn(repo, "log", "-1", "--format=%B", branch).trim()
    await save(w, "work", "-m 写第一行\n\n# not a comment\n$(touch no) `id`\n")
    expect(body("work")).toBe("-m 写第一行\n\n# not a comment\n$(touch no) `id`")
    await more(w, file("src/api/a.txt", "two\n"))
    await save(w, "work", "Write the second line")
    expect(log(repo, "work")).toEqual(["Write the second line", "-m 写第一行"])
    // Nothing new: another branch gets the same commits, whatever message comes with it.
    await save(w, "copy", "ignored")
    expect(gitIn(repo, "rev-parse", "copy")).toBe(gitIn(repo, "rev-parse", "work"))
  })

  it("files that change after the turn are not saved; the user sees them first", async () => {
    const { w, repo } = await begin([file("src/api/a.txt", "one\n")])
    const team = await w.untilTeam("the changes", settled)
    // Like a program the agent left running.
    writeFileSync(join(team.worktrees.agent!.path, "src/api/late.txt"), "late\n")
    expect(await save(w, "work")).toMatchObject({ status: "failed", detail: expect.stringContaining("files changed") })
    expect(gitIn(repo, "branch", "--list", "work")).toBe("")
    const again = await w.untilTeam("the changes again", (t) => settled(t) && t.git!.merge.newFiles.length === 1)
    expect(again.git!.merge.newFiles).toEqual(["src/api/late.txt"])
    expect((await save(w, "work")).status).toBe("saved")
    expect(filesAt(repo, "work")["src/api/late.txt"]).toBe("late")
  })

  it("never moves a branch it did not leave as it is, or one that is checked out", async () => {
    const { w, repo } = await begin([file("src/api/a.txt", "one\n")])
    await w.untilTeam("the changes", settled)
    const main = gitIn(repo, "rev-parse", "main")
    expect((await save(w, "main")).detail).toContain("already exists")
    await save(w, "work")

    // Checked out: moving it would show changes there that nobody made.
    gitIn(repo, "checkout", "-q", "work")
    await more(w, file("src/api/a.txt", "two\n"))
    expect((await save(w, "work")).detail).toContain("checked out")
    // The user's own commit on it stays its last one.
    appendFileSync(join(repo, "src/shared.txt"), "four\n")
    gitIn(repo, "commit", "-qam", "mine")
    gitIn(repo, "checkout", "-q", "main")
    const mine = gitIn(repo, "rev-parse", "work")
    expect((await save(w, "work")).detail).toContain("was changed after the last save")
    expect([gitIn(repo, "rev-parse", "work"), gitIn(repo, "rev-parse", "main")]).toEqual([mine, main])

    // Another name gets both saves; the next one goes there.
    expect((await save(w, "work-2")).status).toBe("saved")
    expect(log(repo, "work-2")).toHaveLength(2)
    await more(w, file("src/api/a.txt", "three\n"))
    expect((await save(w, "work-2")).status).toBe("saved")
    expect(log(repo, "work-2")).toHaveLength(3)
  })

  it("says once that the repository's hooks changed, and saves when the user asks again", async () => {
    const { w, repo } = await begin([file("src/api/a.txt", "one\n")])
    await w.untilTeam("the changes", settled)
    writeFileSync(join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 0\n")
    expect((await save(w, "work")).detail).toContain("config or hooks changed")
    expect(gitIn(repo, "branch", "--list", "work")).toBe("")
    expect((await save(w, "work")).status).toBe("saved")
  })

  it("nothing to save, and nothing saved while the agent works", async () => {
    const { w } = await begin([])
    await w.untilTeam("the first turn", settled)
    expect(JSON.stringify((await ask(w, "work")).body)).toContain("there are no changes to save")
    for (const a of approvers.splice(0)) await a.stop()
    await w.user({ _tag: "SendToAgent", agentId: "agent", text: JSON.stringify([file("src/api/a.txt", "x\n")]) })
    await w.untilTeam("its request", (t) => t.approvals.some((a) => a.state === "pending"))
    expect(JSON.stringify((await ask(w, "work")).body)).toContain("the agent is working")
  })

  it("stopped in the middle of a turn: what it did until then can be seen and saved", async () => {
    const { w, repo } = await begin(
      [{ kind: "silent", path: "src/api/new.txt", content: "half\n" }, file("src/api/a.txt", "never\n")],
      {},
      false,
    )
    await w.untilTeam("its request", (t) => t.approvals.some((a) => a.state === "pending"))
    await w.user({ _tag: "StopTeam" })
    const team = await w.untilTeam("the changes", (t) => t.status === "stopped" && settled(t))
    expect(team.git!.merge.newFiles).toEqual(["src/api/new.txt"])
    expect((await save(w, "work")).status).toBe("saved")
    expect(filesAt(repo, "work")["src/api/new.txt"]).toBe("half")
  })

  it("changes without an approval are listed, and have to be confirmed after each change", async () => {
    const { w } = await begin([silent("one\n")], { capabilityOverrides: cooperative() })
    const team = await w.untilTeam("the changes", settled)
    expect(team.git!.tasks.task!.record!.unapproved!.files).toEqual(["src/api/a.txt"])
    expect(JSON.stringify((await ask(w, "work")).body)).toContain("without a matching approval")
    await w.user({ _tag: "ConfirmUnapproved", taskId: "task" })
    expect((await save(w, "work")).status).toBe("saved")
    await more(w, silent("two\n"))
    expect((await ask(w, "work")).status).toBe(409)
  })

  it("a save cut short by a crash is not repeated by itself, and redone once", async () => {
    const { w, repo, settings } = await begin([file("src/api/a.txt", "one\n")], { crashAt: "intent:SaveBranch:solo" })
    await w.untilTeam("the changes", settled)
    await ask(w, "work").catch(() => null)
    expect(await w.serverExit()).toBe("SIGKILL")
    for (const a of approvers.splice(0)) await a.stop()
    const { crashAt: _, ...normal } = settings
    await w.start(normal)
    const team = await w.untilTeam("the uncertain save", (t) => t.effects.length === 1)
    expect(team.git!.save!.status).toBe("uncertain")
    expect(gitIn(repo, "branch", "--list", "work")).toBe("")
    await w.user({ _tag: "SettleEffect", effectId: team.effects[0]!.id, choice: "redo" })
    await w.untilTeam("the save", (t) => t.git?.save?.status === "saved")
    expect(log(repo, "work")).toEqual(["fix the typo"])
    expect(readFileSync(join(repo, "src/api/a.txt"), "utf8")).toBe("committed\n")
  })

  it("a team starts from its changes: both are shown and saved, and the task stays as it was", async () => {
    const repo = makeRepo(dirs)
    const added: WorkStep = { kind: "silent", path: "src/web/team.txt", content: "team\n" }
    const w = new World({
      plan: { tasks: [gitTask("web")], reviewer: null },
      behavior: { solo: { work: [silent("one\n"), file("src/api/new.txt", "new\n")] }, web: { work: [added] } },
    })
    worlds.push(w)
    await w.start({ access: "worker-tools", repo })
    approvers.push(autoApprove(w))
    await w.user({ _tag: "StartDirect", task: "fix the typo", provider: "sim-b" })
    const before = await w.untilTeam("the changes", settled)
    const crew = { teamId: "crew" }
    const create = (commit: string, team = "team") =>
      w.user({ _tag: "CreateTeam", goal: "finish it", lead: "sim-a", from: { team, commit } }, crew)

    // Only from what the user looked at, and only from a direct task.
    expect(JSON.stringify((await create(before.git!.base!)).body)).toContain("not those you looked at")
    expect(JSON.stringify((await create(before.git!.merge.commit!, "other")).body)).toContain(
      "a team can only start from",
    )
    expect((await create(before.git!.merge.commit!)).status).toBe(200)

    // The user goes on in the checkout meanwhile. That is not in the team's start.
    writeFileSync(join(repo, "src/shared.txt"), "mine\n")
    gitIn(repo, "commit", "-qam", "mine")
    const wait = (what: string, check: (t: Team) => boolean) =>
      w.until(what, async () => {
        const { team } = await w.read("crew")
        return check(team) ? team : null
      })
    const planned = await wait("the checked plan", (t) => t.git?.inspection?.version === 1)
    expect(planned.git!.inspection!.head).toBe(before.git!.merge.commit)
    expect(planned.messages.find((m) => m.kind === "goal")!.body).toMatchObject({
      goal: "finish it",
      earlierWork: { task: "fix the typo", changedFiles: ["src/api/a.txt", "src/api/new.txt"] },
    })
    const approve = { _tag: "DecidePlan", version: 1, approve: true, note: null } as const
    expect((await w.user(approve, crew)).status).toBe(200)
    const merged = await wait("the merged result", (t) => t.git?.merge.commit != null)
    // The task's own new file was never confirmed, so it is on the list too.
    const newFiles = ["src/api/new.txt", "src/web/team.txt"]
    expect(merged.git!.merge.newFiles).toEqual(newFiles)
    expect((await getChanges(w, "crew")).files).toEqual([
      { path: "src/api/a.txt", status: "M", tasks: [] },
      { path: "src/api/new.txt", status: "A", tasks: [] },
      { path: "src/web/team.txt", status: "A", tasks: ["web"] },
    ])
    expect((await w.user({ _tag: "SaveResult", branch: "crew", newFiles }, crew)).status).toBe(200)
    const saved = await wait("the save", (t) => t.git?.save?.status === "saved")
    expect(saved.git!.save!.moved).toBe(true)
    expect(filesAt(repo, "crew")).toMatchObject({
      "src/api/a.txt": "one",
      "src/web/team.txt": "team",
      "src/shared.txt": "one\ntwo\nthree",
    })

    // The task goes on by itself.
    expect((await w.team()).git!.merge.commit).toBe(before.git!.merge.commit)
    await more(w, silent("two\n"))
    expect((await save(w, "work")).status).toBe("saved")
    expect(filesAt(repo, "work")["src/web/team.txt"]).toBeUndefined()
  })

  it("no team starts from changes nobody approved, until the user confirmed them", async () => {
    const { w } = await begin([silent("one\n")], { capabilityOverrides: cooperative() })
    const { git } = await w.untilTeam("the changes", settled)
    const from = { team: "team", commit: git!.merge.commit! }
    const create = () => w.user({ _tag: "CreateTeam", goal: "finish it", lead: "sim-a", from }, { teamId: "crew" })
    expect(JSON.stringify((await create()).body)).toContain("without a matching approval")
    await w.user({ _tag: "ConfirmUnapproved", taskId: "task" })
    expect((await create()).status).toBe(200)
  })
})
