/**
 * O6: approval cards for agents in a terminal, and guarded commands. A real server, ptyd, hook
 * script and installer; the fake CLI does with a hook's answer what Claude Code 2.1.352 and
 * codex-cli 0.174.0 were seen to do (fixtures/fake-terminal-cli.mjs).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import type { Approval, Team } from "@c3code/contracts"
import { type HookWorld, pauseFor, setup, worker } from "./hookWorld.ts"

vi.setConfig({ testTimeout: 90_000 })

const PUSH = "git push origin main"
const ran = (t: HookWorld, name = "ran") => existsSync(join(t.w.dir, name))
/** The program uses Bash; what "really runs" only leaves a file. */
const use = (t: HookWorld, command: string, name = "ran", more = {}) =>
  t.act({ command, description: "why it wants to" }, { run: `touch '${join(t.w.dir, name)}'`, ...more })
const card = async (t: HookWorld, state: Approval["state"] = "pending", at = 0) =>
  (await t.w.untilTeam(`request ${at} to be ${state}`, (x) => x.approvals[at]?.state === state)).approvals[at]!
const decide = async (t: HookWorld, approve: boolean, note: string | null = null, approvalId = "a1") =>
  expect((await t.w.user({ _tag: "DecideApproval", approvalId, approve, note })).status).toBe(200)
const ended = async (t: HookWorld, count = 1) => {
  await t.w.until(`${count} uses to end`, () => t.acts().length >= count, 40_000)
  return t.acts().at(-1)!
}
const begin = async (...args: Parameters<typeof setup>) => {
  const t = await setup(...args)
  await t.w.begin()
  await t.w.untilTeam("the worker to work", (x: Team) => worker(x)?.activity?.state === "working")
  return t
}

describe.each(["claude", "codex"] as const)("O6: %s, guarded commands with full access", (provider) => {
  it("asks first; declined, it does not run and the agent is told why", async () => {
    const t = await begin(provider)
    await use(t, "git status", "plain")
    await ended(t)
    expect(ran(t, "plain")).toBe(true)
    expect((await t.w.team()).approvals).toEqual([])

    await use(t, `make test && ${PUSH}`)
    const asked = await card(t)
    expect(asked).toMatchObject({
      agentId: "w-api",
      ask: { _tag: "Guarded", entry: "git push main" },
      request: { kind: "command", tool: "Bash", command: `make test && ${PUSH}`, reason: "why it wants to" },
    })
    await pauseFor(5_000)
    expect(t.acts()).toHaveLength(1)
    expect((await t.w.team()).approvals[0]!.state).toBe("pending")

    await decide(t, false, "use a branch")
    const end = await ended(t, 2)
    expect(end.result).toBe("refused")
    expect(end.message).toContain("the user declined this one")
    expect(end.message).toContain("The user wrote: use a branch")
    expect(ran(t)).toBe(false)
    const team = await t.w.team()
    expect(team.approvals[0]).toMatchObject({ state: "denied", note: "use a branch" })
    // The hook's answer held the note, so it is not sent again as a message.
    expect(team.messages.filter((m) => m.kind === "approval-denied")).toEqual([])
  })

  it("approved, it runs once, and the next one asks again", async () => {
    const t = await begin(provider)
    await use(t, PUSH)
    await card(t)
    await decide(t, true)
    expect((await ended(t)).result).toBe("ran")
    expect(ran(t)).toBe(true)
    await card(t, "done")
    await use(t, PUSH, "again")
    await card(t, "pending", 1)
    expect(ran(t, "again")).toBe(false)
  })

  it("Esc in the terminal stops it and takes the card away", async () => {
    const t = await begin(provider)
    await use(t, PUSH)
    await card(t)
    await t.type("\x1b")
    await card(t, "voided")
    expect((await ended(t)).result).toBe("interrupted")
    expect((await t.w.user({ _tag: "DecideApproval", approvalId: "a1", approve: true, note: null })).status).not.toBe(
      200,
    )
    expect(ran(t)).toBe(false)
  })

  it("the server restarts while it waits: the card is still there, and the answer arrives", async () => {
    const t = await begin(provider)
    await use(t, PUSH)
    await card(t)
    await t.w.killServer()
    await pauseFor(3_000)
    expect(t.acts()).toEqual([])
    await t.w.start(t.server)
    await card(t)
    // The hook asks the new server, so the card is not withdrawn as one nobody waits for.
    await pauseFor(14_000)
    await card(t)
    // The lead, in chat, ended with the server; nothing is decided before the user goes on.
    expect((await t.w.user({ _tag: "DecideApproval", approvalId: "a1", approve: true, note: null })).status).toBe(409)
    expect((await t.w.user({ _tag: "ResumeTeam" })).status).toBe(200)
    await decide(t, true)
    expect((await ended(t)).result).toBe("ran")
    await card(t, "done")
  })

  it("without a server it is refused, and other commands run", async () => {
    const t = await begin(provider)
    await t.w.killServer()
    await use(t, "git status", "plain")
    expect((await ended(t)).result).toBe("ran")
    await use(t, PUSH)
    // It looks for a server for 20 seconds first.
    await pauseFor(15_000)
    expect(t.acts()).toHaveLength(1)
    const end = await ended(t, 2)
    expect(end.result).toBe("refused")
    expect(end.message).toContain("C3Code is not running")
    expect(ran(t)).toBe(false)
    // Back again, the server takes what waited, and asks about none of it.
    await t.w.start(t.server)
    await pauseFor(3_000)
    expect((await t.w.team()).approvals).toEqual([])
  })
})

describe.each(["claude", "codex"] as const)("O6: %s, its own permission questions (ask mode)", (provider) => {
  const open = provider === "claude"

  it("are cards: approved in C3Code, the command runs", async () => {
    const t = await begin(provider, { access: "ask" })
    await use(t, "make build")
    expect(await card(t)).toMatchObject({ ask: { _tag: "Question", open }, request: { command: "make build" } })
    expect(worker(await t.w.team()).activity).toMatchObject({ state: "waiting", waitingFor: "permission" })
    // Claude asks in the terminal at the same time; Codex waits for C3Code.
    expect(t.cli().some((e) => e.event === "question")).toBe(open)
    await decide(t, true)
    expect((await ended(t)).result).toBe("ran")
    expect(worker(await t.w.team()).activity?.state).toBe("working")
    await card(t, "done")
  })

  it("declined in C3Code with a note, it does not run and the agent reads the note", async () => {
    const t = await begin(provider, { access: "ask" })
    await use(t, "make build")
    await card(t)
    await decide(t, false, "not now")
    const end = await ended(t)
    expect(end).toMatchObject({
      result: "refused",
      message: "The user declined this in C3Code. The user wrote: not now",
    })
    expect(ran(t)).toBe(false)
    const team = await t.w.team()
    expect(team.messages.filter((m) => m.kind === "approval-denied")).toEqual([])
    expect(worker(team).activity?.state).toBe("working")
  })

  it("a guarded command is asked about once", async () => {
    const t = await begin(provider, { access: "ask" })
    await use(t, PUSH)
    expect((await card(t)).ask?._tag).toBe("Guarded")
    await decide(t, true)
    expect((await ended(t)).result).toBe("ran")
    const team = await t.w.team()
    expect(team.approvals).toHaveLength(1)
    expect(t.cli().some((e) => e.event === "question")).toBe(false)
    expect(worker(team).activity?.state).toBe("working")
  })

  it("without a server the question is asked in the terminal", async () => {
    const t = await begin(provider, { access: "ask" })
    await t.w.killServer()
    await use(t, "make build")
    await t.w.until("the question", () => t.cli().some((e) => e.event === "question"))
    expect(t.acts()).toEqual([])
  })

  it("with an older installation of the hook there are no cards", async () => {
    const t = await setup(provider, { access: "ask" })
    const file = provider === "claude" ? join("claude-config", "settings.json") : join("codex-home", "hooks.json")
    const path = join(t.w.dir, file)
    writeFileSync(path, readFileSync(path, "utf8").replaceAll(/"timeout": \d{4,}/g, '"timeout": 5'))
    await t.w.begin()
    const team = await t.w.untilTeam("the worker to work", (x) => worker(x)?.activity?.state === "working")
    expect(worker(team).hooks).toBe("changed")
    await use(t, PUSH)
    await t.w.until("the question", () => t.cli().some((e) => e.event === "question"))
    expect(await t.w.untilTeam("the question", (x) => worker(x).activity?.state === "waiting")).toMatchObject({
      approvals: [],
    })
    expect(t.acts()).toEqual([])
  })
})

describe.each(["claude", "codex"] as const)("%s in auto mode", (provider) => {
  it("its own reviewer decides: no card, and it is never shown as waiting for the user", async () => {
    const t = await begin(provider, { access: "auto" })
    await use(t, "make build", "ran", { review: "allow" })
    expect((await ended(t)).result).toBe("ran")
    await use(t, "make worse", "worse", { review: "deny" })
    expect(await ended(t, 2)).toMatchObject({ result: "refused", message: "denied by the reviewer" })
    expect(ran(t, "worse")).toBe(false)
    expect(t.cli().filter((e) => e.event === "reviewed")).toHaveLength(2)
    expect(t.cli().some((e) => e.event === "question")).toBe(false)
    const team = await t.w.team()
    expect(team.approvals).toEqual([])
    expect(worker(team).activity?.state).toBe("working")
    const states = (await t.w.read()).events.flatMap((e) => (e._tag === "ActivityObserved" ? [e.activity.state] : []))
    expect(states).toContain("working")
    expect(states).not.toContain("waiting")
  })

  it("a guarded command still waits for the user, whatever the reviewer would say", async () => {
    const t = await begin(provider, { access: "auto" })
    await use(t, PUSH, "ran", { review: "allow" })
    expect((await card(t)).ask?._tag).toBe("Guarded")
    await pauseFor(3_000)
    expect(t.acts()).toEqual([])
    await decide(t, false)
    expect((await ended(t)).result).toBe("refused")
    expect(ran(t)).toBe(false)
    expect(t.cli().some((e) => e.event === "reviewed")).toBe(false)
  })

  it("a guarded command the user approved runs, and the reviewer cannot refuse it", async () => {
    const t = await begin(provider, { access: "auto" })
    await use(t, PUSH, "ran", { review: "deny" })
    await card(t)
    await decide(t, true)
    expect((await ended(t)).result).toBe("ran")
    expect((await t.w.team()).approvals).toHaveLength(1)
    expect(t.cli().some((e) => e.event === "reviewed")).toBe(false)
  })
})

const restart = async (t: HookWorld, access: "ask" | "auto") => {
  await t.w.killServer()
  await t.w.start({ ...t.server, terminal: { ...t.server.terminal, access } })
  expect((await t.w.user({ _tag: "ResumeTeam" })).status).toBe(200)
}

describe("the mode changed in the config while an agent runs", () => {
  it("Codex started in ask mode still asks the user, also after the config says auto", async () => {
    const t = await begin("codex", { access: "ask" })
    expect(worker(await t.w.team()).access).toBe("ask")
    await restart(t, "auto")
    await use(t, "make build")
    expect((await card(t)).ask).toEqual({ _tag: "Question", open: false })
    await decide(t, true)
    expect((await ended(t)).result).toBe("ran")
  })

  it("Codex started in auto mode keeps its own reviewer; started again, it takes the new mode", async () => {
    const t = await begin("codex", { access: "auto" })
    await restart(t, "ask")
    await use(t, "make build", "ran", { review: "allow" })
    expect((await ended(t)).result).toBe("ran")
    expect((await t.w.team()).approvals).toEqual([])
    const first = worker(await t.w.team()).launchId
    expect((await t.w.user({ _tag: "StopAgent", agentId: "w-api" })).status).toBe(200)
    await t.w.untilTeam("the worker to stop", (x) => ["stopped", "interrupted"].includes(worker(x).process))
    expect((await t.w.user({ _tag: "ResumeTeam" })).status).toBe(200)
    await t.w.untilTeam(
      "the next launch to work",
      (x) => worker(x).launchId !== first && worker(x).activity?.state === "working",
    )
    expect(worker(await t.w.team()).access).toBe("ask")
    await use(t, "make more", "more")
    expect((await card(t)).ask).toEqual({ _tag: "Question", open: false })
  })
})

describe("auto mode, when Claude asks the user after all", () => {
  it("the question is a card", async () => {
    const t = await begin("claude", { access: "auto" })
    await use(t, "make build")
    expect((await card(t)).ask).toEqual({ _tag: "Question", open: true })
    await decide(t, true)
    expect((await ended(t)).result).toBe("ran")
  })
})

describe("O6: answered in the terminal", () => {
  it("Claude: the key pressed first counts, and the card goes", async () => {
    const t = await begin("claude", { access: "ask" })
    await use(t, "make build")
    await card(t)
    await t.type("1")
    await card(t, "voided")
    expect((await ended(t)).result).toBe("ran")
    const team = await t.w.team()
    expect(team.approvals).toHaveLength(1)
    expect(worker(team).draft).toBe(false)
  })

  it("Codex: the user sends the question there; until then keys are text in its input box", async () => {
    const t = await begin("codex", { access: "ask" })
    await use(t, "make build")
    await card(t)
    expect((await t.w.user({ _tag: "AnswerInTerminal", approvalId: "a1" })).status).toBe(200)
    await card(t, "voided")
    await t.w.until("the question", () => t.cli().some((e) => e.event === "question"))
    expect(worker(await t.w.team()).activity?.state).toBe("waiting")
    await t.type("1")
    expect((await ended(t)).result).toBe("ran")
    await use(t, "make more")
    await card(t, "pending", 1)
    await t.type("note")
    expect(worker(await t.w.team()).draft).toBe(true)
    expect((await t.w.team()).approvals[1]!.state).toBe("pending")
  })

  it("a guarded command cannot be sent to the terminal", async () => {
    const t = await begin("codex")
    await use(t, PUSH)
    await card(t)
    expect((await t.w.user({ _tag: "AnswerInTerminal", approvalId: "a1" })).status).not.toBe(200)
    await card(t)
  })
})

describe("O6: what else", () => {
  it("Codex asks again about a command too long to be told from another", async () => {
    const t = await begin("codex", { access: "ask" })
    await use(t, `${PUSH} && echo ${"x".repeat(5_000)}`)
    expect((await card(t)).request.command).toHaveLength(4_000)
    await decide(t, true)
    expect((await card(t, "pending", 1)).ask).toEqual({ _tag: "Question", open: false })
    await decide(t, true, null, "a2")
    expect((await ended(t)).result).toBe("ran")
  })

  it("without a server, every tool of Claude's that runs a command is checked", async () => {
    const t = await begin("claude")
    await t.w.killServer()
    await t.act({ command: PUSH }, { tool_name: "Monitor", run: `touch '${join(t.w.dir, "ran")}'` })
    expect((await ended(t)).result).toBe("refused")
    expect(ran(t)).toBe(false)
  })

  it("a card whose hook is gone is withdrawn", async () => {
    const t = await begin("claude")
    await use(t, PUSH)
    await card(t)
    const hook = t.cli().findLast((e) => e.event === "asking")!
    process.kill(-hook.child, "SIGKILL")
    await card(t, "voided")
  })

  it("the list is the config's", async () => {
    const t = await begin("claude", { guarded: ["npm publish"] })
    await use(t, PUSH)
    expect((await ended(t)).result).toBe("ran")
    await use(t, "npm publish --access public")
    expect((await card(t)).ask).toEqual({ _tag: "Guarded", entry: "npm publish" })
    const rough = readdirSync(join(t.w.dataDir, "hooks")).find((name) => name.endsWith(".guard"))!
    expect(readFileSync(join(t.w.dataDir, "hooks", rough), "utf8").split("\n")).toHaveLength(2)
  })
})
