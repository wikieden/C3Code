/**
 * O7, the server's part: what the desktop app asks before it quits, ending the terminals when no
 * server runs, and installing the hook from the interface. Always temporary settings folders.
 */
import { execFile } from "node:child_process"
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import type { HookAction, Provider } from "@c3code/contracts"
import { listProcesses } from "../src/infra/processes.ts"
import { plan, task, World } from "./harness.ts"
import { setup } from "./hookWorld.ts"
import { rpcClient } from "./rpcClient.ts"
import { ptydSocket } from "./terminalWorld.ts"

const END = resolve(import.meta.dirname, "../src/endTerminals.ts")

const endTerminals = (socket: string, action: string) =>
  new Promise<{ readonly code: number | null; readonly out: string }>((done) => {
    const child = execFile(process.execPath, [END, socket, action], (_error, stdout) =>
      done({ code: child.exitCode, out: stdout.trim() }),
    )
  })

const running = async (w: World) => {
  const response = await fetch(w.url("/user/running"), { headers: { authorization: `Bearer ${w.userToken}` } })
  return [response.status, await response.json()]
}

/** Processes started for these launches that still exist, by the marker in their environment. */
const left = async (launches: ReadonlyArray<string | null>) =>
  (await listProcesses())!.filter((p) => p.marker !== null && launches.includes(p.marker))

describe("O7: what still runs", () => {
  it("counts chat and terminal agents for the user only, and ends the terminals without a server", async () => {
    const t = await setup("claude")
    await t.w.begin()
    await t.w.untilTeam("the worker's program", (x) => x.agents["w-api"]?.process === "running")
    await t.w.until("the worker to have started", () => t.cli().some((e) => e.event === "start"))
    expect(await running(t.w)).toEqual([200, { chat: 1, terminal: 1 }])
    expect((await fetch(t.w.url("/user/running"))).status).toBe(401)

    const launches = Object.values((await t.w.team()).agents).map((a) => a.launchId)
    // A program of the agent's own that left its terminal and its group.
    const pidFile = join(t.w.dir, "left.pid")
    await t.call({
      run: `${process.execPath} -e '
      const c = require("child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
      require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); c.unref()'`,
    })
    await t.w.until("the detached program", () => existsSync(pidFile))

    t.w.server!.kill("SIGTERM")
    await t.w.serverExit()
    const socket = ptydSocket(t.w)
    expect(await endTerminals(socket, "count")).toEqual({ code: 0, out: '{"running":1}' })
    expect((await left(launches)).length).toBeGreaterThan(0)
    expect(await endTerminals(socket, "stop")).toEqual({ code: 0, out: '{"left":0}' })
    expect(await left(launches)).toEqual([])
    expect(t.cli().some((e) => e.event === "hup")).toBe(true)
    // ptyd is gone too, and asking again starts nothing.
    expect(await endTerminals(socket, "count")).toEqual({ code: 0, out: '{"running":0}' })

    // The next server finds them gone, and the user can go on with the team.
    await t.w.start(t.server)
    const team = await t.w.untilTeam("the team to be interrupted", (x) => x.status === "interrupted")
    expect(Object.values(team.agents).map((a) => a.process)).not.toContain("running")
    expect(await running(t.w)).toEqual([200, { chat: 0, terminal: 0 }])
  })

  it("counts only chat agents without ptyd, and does not start one", async () => {
    const w = new World({ plan: plan([task("api")]), behavior: { api: { hang: true } }, lifetimeMs: 60_000 })
    try {
      await w.start()
      await w.begin()
      await w.untilTeam("the worker", (x) =>
        Object.values(x.agents).some((a) => a.role === "worker" && a.turn !== null),
      )
      expect(await running(w)).toEqual([200, { chat: 2, terminal: 0 }])
      expect(existsSync(ptydSocket(w))).toBe(false)
    } finally {
      await w.cleanup()
    }
  })
})

const withHooks = async (install: boolean) => {
  const t = await setup("claude", { install })
  const call = <A>(
    f: (client: Effect.Success<ReturnType<typeof rpcClient>>) => Effect.Effect<A, unknown>,
  ): Promise<A> =>
    Effect.runPromise(Effect.scoped(Effect.flatMap(rpcClient(t.w.port, t.w.userToken), f)) as Effect.Effect<A>)
  return {
    ...t,
    settings: join(t.w.dir, "claude-config", "settings.json"),
    hooksJson: join(realpathSync(t.w.dir), "codex-home", "hooks.json"),
    toml: join(realpathSync(t.w.dir), "codex-home", "config.toml"),
    script: join(t.w.dir, "c3code", "agent-hooks", "hook.sh"),
    list: () => call((c) => c.ListHooks({})),
    look: (provider: Provider, action: HookAction) => call((c) => c.PlanHooks({ provider, action })),
    apply: (provider: Provider, action: HookAction, seen: string) =>
      call((c) => c.ApplyHooks({ provider, action, seen })),
  }
}

describe("O7: the hook from the interface", () => {
  it("shows the files first, writes only what was shown, and puts them back", async () => {
    const t = await withHooks(false)
    const mine = '{\n  "model": "opus"\n}\n'
    writeFileSync(t.settings, mine)
    expect(await t.list()).toEqual([
      { provider: "claude", setup: "not-installed", file: t.settings },
      { provider: "codex", setup: "not-installed", file: t.hooksJson },
    ])
    const shown = await t.look("claude", "install")
    expect(shown.files).toEqual([
      { path: t.settings, change: "changed", copy: `${t.settings}.pre-c3code` },
      { path: t.script, change: "created", copy: null },
    ])
    expect(shown.events).toContain("PermissionRequest")
    expect([readFileSync(t.settings, "utf8"), existsSync(t.script)]).toEqual([mine, false])

    // The user edits the file after looking: nothing is written.
    const edited = '{\n  "model": "sonnet"\n}\n'
    writeFileSync(t.settings, edited)
    await expect(t.apply("claude", "install", shown.seen)).rejects.toMatchObject({
      reason: expect.stringContaining("changed since you looked"),
    })
    expect([readFileSync(t.settings, "utf8"), existsSync(t.script)]).toEqual([edited, false])

    const again = await t.look("claude", "install")
    expect((await t.apply("claude", "install", again.seen)).info.setup).toBe("installed")
    expect((await t.look("claude", "install")).files).toEqual([])
    const codex = await t.look("codex", "install")
    expect(codex.files.map((f) => [f.path, f.change])).toEqual([
      [t.toml, "created"],
      [t.hooksJson, "created"],
    ])
    expect((await t.apply("codex", "install", codex.seen)).info.setup).toBe("installed")

    // The script goes only with the last CLI that runs it.
    const first = await t.look("claude", "uninstall")
    expect(first.files).toEqual([{ path: t.settings, change: "changed", copy: null }])
    expect(await t.apply("claude", "uninstall", first.seen)).toMatchObject({
      kept: [],
      info: { setup: "not-installed" },
    })
    expect(readFileSync(t.settings, "utf8")).toBe(edited)
    const last = await t.look("codex", "uninstall")
    expect(last.files.map((f) => [f.path, f.change])).toEqual([
      [t.hooksJson, "removed"],
      [t.toml, "removed"],
      [t.script, "removed"],
    ])
    await t.apply("codex", "uninstall", last.seen)
    expect([t.hooksJson, t.toml, t.script].filter((p) => existsSync(p))).toEqual([])
  })

  it("refuses a CLI that is too old, a file it cannot read, and an agent with no terminal here", async () => {
    const t = await withHooks(false)
    await expect(t.look("dsh", "install")).rejects.toMatchObject({
      reason: expect.stringContaining("does not run in a terminal here"),
    })
    writeFileSync(t.hooksJson, "{ not json")
    await expect(t.look("codex", "install")).rejects.toMatchObject({
      reason: expect.stringContaining("is not valid JSON"),
    })
    expect((await t.list())[1]!.setup).toBe("unreadable")
    await t.w.killServer()
    const old = { ...t.server.providerEnv.claude, FAKE_CLI_VERSION: "2.1.300 (Claude Code)" }
    await t.w.start({ ...t.server, providerEnv: { ...t.server.providerEnv, claude: old } })
    await expect(t.look("claude", "install")).rejects.toMatchObject({ reason: expect.stringContaining("too old") })
    expect(existsSync(t.settings)).toBe(false)
  })
})
