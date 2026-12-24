import { describe, expect, it } from "vitest"
import { type Capabilities, PROCESS_DETAIL } from "@c3code/contracts"
import { PROVIDERS } from "../fixtures/providers.ts"
import { T } from "../src/text/zh.ts"
import { BRANCH } from "../src/components/SaveFields.tsx"
import { TEAM, buildScene } from "../fixtures/scenes.ts"
import {
  agentStatus,
  branchName,
  canSendNow,
  choices,
  commitMessage,
  diffFiles,
  diffPartEnd,
  lastChangeRequest,
  leadNotices,
  pendingItems,
  planNotices,
  streamItems,
  stripRows,
  terminalChoice,
  withChoices,
  gateOf,
} from "../src/model/team.ts"

/** Any time after the scenes' own. */
const NOW = Date.UTC(2026, 11, 7)

const at = (scene: Parameters<typeof buildScene>[0]) => {
  const world = buildScene(scene)
  return { team: world.snapshot(TEAM).team, entries: world.entries(TEAM) }
}

const row = (scene: Parameters<typeof at>[0], id: string) => {
  const s = at(scene)
  return agentStatus(s.team, s.team.agents[id]!, NOW)
}

const gate = (access: "full" | "auto" | "ask") => ({ access, guarded: ["git push main"] })

describe("agent states (ui-design 4.2)", () => {
  it("maps each scene to the states it should show", () => {
    expect(row("working", "w-backend")).toBe("working")
    expect(row("needs", "w-backend")).toBe("needs-you")
    expect(row("waiting-lead", "w-tests")).toBe("waiting-lead")
    expect(row("ready", "w-backend")).toBe("delivered")
    expect(row("stopped", "w-backend")).toBe("stopped")
    expect(row("stopping", "w-backend")).toBe("stopping")
    expect(row("interrupted", "w-backend")).toBe("unknown")
    expect(row("interrupted", "w-tests")).toBe("interrupted")
    expect(row("failed", "w-tests")).toBe("failed")
    expect(row("conflict", "w-tests")).toBe("conflict")
    expect(row("conflict", "w-backend")).toBe("delivered")
    expect(row("agent-stopped", "w-backend")).toBe("stopped")
  })

  it("puts agents that need the user first in the strip", () => {
    const s = at("interrupted")
    expect(stripRows(s.team, s.entries, NOW)[0]?.status).toBe("unknown")
  })
})

describe("pending items (one at a time, ui-design 2 and 5)", () => {
  it("keeps the order they arrived in", () => {
    const s = at("needs")
    expect(pendingItems(s.team, s.entries, NOW).map((i) => i.kind)).toEqual(["approval", "question"])
  })

  it("puts an agent whose process state is unknown first", () => {
    const s = at("interrupted")
    const items = pendingItems(s.team, s.entries, NOW)
    expect(items[0]?.kind).toBe("unknown")
  })

  it("drops approvals of a stopped team (they were voided) and lists git items", () => {
    expect(pendingItems(at("stopped").team, at("stopped").entries, NOW)).toEqual([])
    const kinds = (scene: Parameters<typeof at>[0]) => {
      const s = at(scene)
      return pendingItems(s.team, s.entries, NOW).map((i) => i.kind)
    }
    expect(kinds("conflict")).toEqual(["conflict"])
    expect(kinds("conflict-user")).toEqual(["conflict"])
    expect(kinds("outside")).toEqual(["outside"])
    expect(kinds("unconfirmed")).toEqual(["unconfirmed"])
    expect(kinds("blocked")).toEqual(["blocked"])
    // R2, R3: a held step, with what C3Code knows about it.
    expect(kinds("effect")).toEqual(["effect"])
    const held = pendingItems(at("effect").team, at("effect").entries, NOW)[0]
    expect(held?.kind === "effect" && [held.id, held.effect.state, held.effect.attempts]).toEqual([
      "effect:41",
      "failed",
      3,
    ])
    expect(kinds("agent-stopped")).toEqual(["agent-stopped"])
    // M8: a process that ended on its own gets the same card, worded for it.
    const e = at("agent-exited")
    expect(pendingItems(e.team, e.entries, NOW)).toMatchObject([
      { kind: "agent-stopped", id: "exited:w-backend", why: "exited" },
    ])
    const l = at("agent-limit")
    expect(pendingItems(l.team, l.entries, NOW)).toMatchObject([
      { kind: "agent-stopped", id: "stopped:w-backend", why: "limit", agent: { workLimit: 30 * 60_000 } },
    ])
    expect(streamItems(l.team, l.entries).filter((i) => i.kind === "limit")).toMatchObject([{ agentId: "w-backend" }])
    expect(kinds("ready")).toEqual([])
    const o = at("outside")
    const item = pendingItems(o.team, o.entries, NOW)[0]
    expect(item?.kind === "outside" && item.accept).toBe(true)
  })
})

describe("capabilities, not names (M7 plan 2.2)", () => {
  it("offers send-now to no v0.1 agent", () => {
    for (const p of PROVIDERS) expect(canSendNow(p.capabilities)).toBe(false)
  })

  it("lead choices follow the declared roles and availability", () => {
    const lead = choices(PROVIDERS, "lead")
    expect(lead.filter((c) => c.allowed).map((c) => c.entry.provider)).toEqual(["claude", "codex"])
    expect(lead.find((c) => c.entry.provider === "dsh")?.why).toBe("role")
    expect(lead.find((c) => c.entry.provider === "sim-a")?.why).toBe("unavailable")
  })

  it("a provider renamed but declaring cooperative gets the cooperative notice", () => {
    const caps: Capabilities = { ...PROVIDERS[0]!.capabilities, gateStrength: "cooperative" }
    const notices = planNotices(
      { tasks: [{ taskId: "x", goal: "g", scope: [], doneWhen: "d", provider: "claude" }], reviewer: null },
      [{ ...PROVIDERS[0]!, capabilities: caps }],
    )
    expect(notices.map((n) => n.id)).toContain("cooperative-gate")
  })
})

describe("pre-start notices (M7 plan 2.5)", () => {
  it("a plan with dsh lists its five notices; one without does not", () => {
    const dsh = at("plan-dsh").team.pending!.plan
    const ids = planNotices(dsh, PROVIDERS)
      .filter((n) => n.provider === "dsh")
      .map((n) => n.id)
    expect(ids.toSorted()).toEqual(
      ["content-to-deepseek", "cooperative-gate", "every-action-asks", "network-not-sandboxed", "no-resume"].toSorted(),
    )
    const plain = at("plan").team.pending!.plan
    expect(planNotices(plain, PROVIDERS).some((n) => n.provider === "dsh")).toBe(false)
  })

  it("follows the agents the user chose for the tasks", () => {
    const plain = at("plan").team.pending!.plan
    const chosen = withChoices(plain, { backend: "dsh" })
    expect(chosen.tasks.find((t) => t.taskId === "backend")?.provider).toBe("dsh")
    expect(planNotices(chosen, PROVIDERS).some((n) => n.provider === "dsh" && n.id === "content-to-deepseek")).toBe(
      true,
    )
  })

  it("the new-task page always warns that limits are not a spending cap", () => {
    expect(leadNotices(PROVIDERS[0]).map((n) => n.id)).toContain("cost")
  })

  it("O5-3: what a terminal means is told only for an agent the user chose to run in one", () => {
    const claude = { ...PROVIDERS[0]!, terminal: true, notices: ["terminal-workers" as const] }
    const providers = [claude, ...PROVIDERS.slice(1)]
    expect(leadNotices(claude).map((n) => n.id)).not.toContain("terminal-workers")
    expect(leadNotices(claude, true).map((n) => n.id)).toContain("terminal-workers")
    const plain = at("plan").team.pending!.plan
    const onClaude = withChoices(plain, Object.fromEntries(plain.tasks.map((t) => [t.taskId, "claude" as const])))
    const taskId = onClaude.tasks[0]!.taskId
    expect(planNotices(onClaude, providers).some((n) => n.id === "terminal-workers")).toBe(false)
    const picked = terminalChoice(onClaude, { tasks: new Set([taskId]), reviewer: false }, providers)
    expect(picked).toEqual({ tasks: [taskId], reviewer: false })
    // O6: with what C3Code holds back there.
    expect(planNotices(onClaude, providers, picked).filter((n) => n.id === "terminal-workers")).toEqual([
      { id: "terminal-workers", provider: "claude", gate: claude.terminalGate },
    ])
  })

  it("an agent's panel goes by the mode it was started in, not by the server's present one", () => {
    const providers = [{ ...PROVIDERS[0]!, terminalGate: gate("auto") }, ...PROVIDERS.slice(1)]
    expect(gateOf({ provider: "claude", access: "ask" }, providers)).toEqual(gate("ask"))
    expect(gateOf({ provider: "claude" }, providers)).toEqual(gate("auto"))
    expect(gateOf({ provider: "dsh", access: "ask" }, providers)).toBe(null)
  })

  it("says who approves in a terminal, for each access mode", () => {
    const says = { full: "完全访问", auto: "自动审批", ask: "它自己决定什么时候问你" }
    for (const access of ["full", "auto", "ask"] as const)
      for (const text of [
        T.notice["terminal-workers"]("Claude", gate(access)),
        T.terminalAgent.gate(gate(access), true),
      ]) {
        expect(text).toContain(says[access])
        // The list counts in every mode.
        expect(text).toContain("这些命令要你批准才会运行：git push main")
        for (const other of Object.values(says)) if (other !== says[access]) expect(text).not.toContain(other)
      }
    expect(T.terminalAgent.gate(gate("auto"), false)).toContain("要问你时只在「终端」里问")
  })

  it("O5-3: a terminal chosen for a task is dropped when its agent cannot run in one", () => {
    const plain = at("plan").team.pending!.plan
    const taskId = plain.tasks[0]!.taskId
    const claude = { ...PROVIDERS[0]!, terminal: true }
    const onDsh = withChoices(plain, { [taskId]: "dsh" })
    expect(
      terminalChoice(onDsh, { tasks: new Set([taskId]), reviewer: true }, [claude, ...PROVIDERS.slice(1)]),
    ).toEqual({
      tasks: [],
      reviewer: plain.reviewer === "claude",
    })
  })
})

describe("the conversation", () => {
  it("records each decision once, with the command an approval was for", () => {
    const world = buildScene("needs")
    const team = world.snapshot(TEAM).team
    const approval = team.approvals[0]!
    world.user({
      teamId: TEAM,
      requestId: "r1",
      command: { _tag: "DecideApproval", approvalId: approval.id, approve: false, note: "先别跑" },
    })
    const items = streamItems(world.snapshot(TEAM).team, world.entries(TEAM))
    const decisions = items.filter((i) => i.kind === "decision")
    expect(decisions.map((d) => d.kind === "decision" && d.text)).toEqual(["plan:1:true", "approval:false:w-backend"])
    const last = decisions.at(-1)
    expect(last?.kind === "decision" && last.detail).toBe("pnpm test -- test/auth/login.test.ts")
    expect(last?.kind === "decision" && last.note).toBe("先别跑")
  })

  it("shows a checkpoint whose ignored files were skipped, as a line in the record", () => {
    const world = buildScene("ready")
    const taskId = Object.keys(world.snapshot(TEAM).team.git!.tasks)[0]!
    world.system(TEAM, { _tag: "RecordCheckpointSkipped", taskId, attempt: 0, stage: "record", reason: "over-budget" })
    const items = streamItems(world.snapshot(TEAM).team, world.entries(TEAM)).filter((i) => i.kind === "checkpoint")
    expect(items).toMatchObject([{ kind: "checkpoint", taskId, stage: "record", reason: "over-budget" }])
    expect(T.stream.checkpointSkipped("x", "record", "over-budget")).toContain("时间预算")
  })
})

describe("messages the user changed (M7 3.3)", () => {
  it("shows the edited text, hides a deleted message, and marks one sent to an agent", () => {
    const world = buildScene("working")
    const send = (text: string) => world.user({ teamId: TEAM, requestId: text, command: { _tag: "SendToLead", text } })
    send("first")
    send("second")
    const [first, second] = world
      .snapshot(TEAM)
      .team.messages.filter((m) => m.kind === "user")
      .slice(-2)
    world.user({
      teamId: TEAM,
      requestId: "e",
      command: { _tag: "EditQueuedMessage", messageId: first!.id, text: "first, edited" },
    })
    world.user({ teamId: TEAM, requestId: "d", command: { _tag: "DeleteQueuedMessage", messageId: second!.id } })
    world.user({ teamId: TEAM, requestId: "a", command: { _tag: "SendToAgent", agentId: "w-tests", text: "hi" } })
    const users = streamItems(world.snapshot(TEAM).team, world.entries(TEAM)).filter((i) => i.kind === "user")
    expect(users.map((u) => u.kind === "user" && [u.text, u.to])).toEqual([
      ["first, edited", null],
      ["hi", "w-tests"],
    ])
  })
})

describe("the merged changes (M6 GetChanges)", () => {
  it("splits a git diff into files of marked lines", () => {
    const world = buildScene("ready")
    const changes = world.changes(TEAM)!
    const files = diffFiles(changes.diff)
    expect(files.map((f) => f.path)).toEqual(changes.files.map((f) => f.path))
    const login = files.find((f) => f.path === "src/auth/login.ts")!
    expect(login.lines.map((l) => l.kind)).toEqual(["hunk", "ctx", "add", "ctx"])
    expect(login.lines[2]?.text).toBe("  await limitLogin(input.account, request.ip)")
  })

  it("keeps a removed line that looks like a header once the file has started", () => {
    const diff = ["diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1,2 +1,1 @@", "--- not a header", " kept"].join("\n")
    expect(diffFiles(diff)[0]?.lines).toEqual([
      { kind: "hunk", text: "@@ -1,2 +1,1 @@" },
      { kind: "del", text: "-- not a header" },
      { kind: "ctx", text: "kept" },
    ])
  })
})

const sized = (...n: ReadonlyArray<number>) => n.map((k) => ({ lines: Array.from({ length: k }) }))

describe("the merged changes in parts (M7 report 4, choice B)", () => {
  it("takes whole files up to the line budget, at least one file", () => {
    const files = sized(100, 100, 100, 300, 700, 50)
    expect(diffPartEnd(files, 0, 500)).toBe(3)
    expect(diffPartEnd(files, 3, 500)).toBe(4)
    // A file larger than the budget is still shown whole, on its own.
    expect(diffPartEnd(files, 4, 500)).toBe(5)
    expect(diffPartEnd(files, 5, 500)).toBe(6)
    expect(diffPartEnd(files, 6, 500)).toBe(6)
  })
  it("draws the long scene's 50 files in parts of 5", () => {
    expect(diffPartEnd(sized(...Array.from({ length: 50 }, () => 100)), 0)).toBe(5)
  })
})

describe("the server's process reasons", () => {
  it("each fixed reason has its own Chinese text; any other detail is shown as it is", () => {
    const shown = Object.values(PROCESS_DETAIL).map((d) => T.processDetail(d))
    expect(new Set(shown).size).toBe(shown.length)
    for (const [i, d] of Object.values(PROCESS_DETAIL).entries()) expect(shown[i]).not.toBe(d)
    expect(T.processDetail("dsh: plugin missing")).toBe("dsh: plugin missing")
  })
})

const DAY = new Date(2026, 11, 3)
const name = (asked: string, changed: ReadonlyArray<string> = [], taken: ReadonlyArray<string> = []) =>
  branchName(asked, changed, DAY, taken)

describe("what a direct task's save suggests", () => {
  it("the message is the last request that changed files, not a question after it", () => {
    const world = buildScene("direct")
    const now = () => ({ team: world.snapshot(TEAM).team, entries: world.entries(TEAM) })
    const asked = () => lastChangeRequest(now().team, now().entries)?.text ?? null
    expect(asked()).toBe(now().team.goal)
    const send = (text: string) => {
      world.user({
        teamId: TEAM,
        requestId: `r-${text.length}`,
        command: { _tag: "SendToAgent", agentId: "agent", text },
      })
      world.runUntilIdle()
    }
    send("再加一个测试。")
    const commit = now().team.git!.merge.commit
    expect(asked()).toBe("再加一个测试。")
    // A turn with nothing changed: as when the user only asked something.
    const { entries, team } = now()
    const sent = entries.findLast((e) => e.event._tag === "TurnSending")!
    expect(
      lastChangeRequest(team, [...entries, { ...sent, event: { ...sent.event, messageIds: ["other"] } as never }])
        ?.text,
    ).toBe("再加一个测试。")
    expect(commit).not.toBeNull()
    expect(lastChangeRequest(team, [])).toBeNull()
  })

  it("a long or many-line request keeps a short first line", () => {
    expect(commitMessage("  Fix the typo \n")).toBe("Fix the typo")
    expect(commitMessage("Fix it\r\n- a\n- b")).toBe("Fix it\n\n- a\n- b")
    const long = "字".repeat(100)
    const [first, blank, rest] = commitMessage(long).split("\n")
    expect([first!.length, blank, rest]).toEqual([72, "", long])
    expect(commitMessage(`${"x".repeat(3990)}\u001b`)).toHaveLength(4000)
  })

  it("the branch is the day and the request's plain words, or a changed file", () => {
    expect(name("只在 crates/types/src/lib.rs 里给 truncate_for_preview 加文档注释")).toBe(
      "c3code/1203-truncate_for_preview",
    )
    expect(name("Fix the login limit in the API")).toBe("c3code/1203-fix-the-login-limit")
    expect(name("登录失败时写一行日志。", ["src/auth/log.ts"])).toBe("c3code/1203-log")
    expect(name("改一下", ["文档/说明.md"])).toBe("c3code/1203-changes")
    expect(name("改一下", ["a/log.ts"], ["c3code/1203-log", "c3code/1203-log-2"])).toBe("c3code/1203-log-3")
    for (const asked of ["-- x.. y", "a".repeat(200), "x_ y- zz.lock"]) expect(name(asked)).toMatch(BRANCH)
  })
})
