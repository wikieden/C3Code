/**
 * M6: a World on a real repository in Git mode (worker tools), with the user's Git steps
 * the tests repeat. Agents are simulated; git is real.
 */
import * as Effect from "effect/Effect"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Capabilities, Plan, Provider, Team } from "@c3code/contracts"
import { ADAPTERS } from "../src/runtime/providers/index.ts"
import type { Behavior, Script } from "../sim/script.ts"
import { pause, plan, type ServerOptions, World } from "./harness.ts"
import { rpcClient } from "./rpcClient.ts"

export const gitIn = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    },
  }).trim()

/** A repository with one commit: `src/<task>/a.txt` for each name, a shared file, and ignored output. */
export const makeRepo = (
  dirs: Array<string>,
  options: { readonly dirty?: boolean; readonly commit?: boolean; readonly areas?: ReadonlyArray<string> } = {},
) => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "m6-repo-")))
  dirs.push(repo)
  for (const area of options.areas ?? ["api", "web"]) {
    mkdirSync(join(repo, "src", area), { recursive: true })
    writeFileSync(join(repo, "src", area, "a.txt"), "committed\n")
  }
  writeFileSync(join(repo, "src", "shared.txt"), "one\ntwo\nthree\n")
  writeFileSync(join(repo, ".gitignore"), "*.log\n")
  gitIn(repo, "init", "-q", "-b", "main")
  if (options.commit !== false) {
    gitIn(repo, "add", ".")
    gitIn(repo, "commit", "-q", "-m", "start")
  }
  if (options.dirty === true) {
    writeFileSync(join(repo, "src", "api", "a.txt"), "the user's unsaved change\n")
    writeFileSync(join(repo, "src", "api", "new.txt"), "the user's new file\n")
  }
  return repo
}

/** A task whose scope is `src/<taskId>`, or the scope given. */
export const gitTask = (taskId: string, provider: "sim-a" | "sim-b" = "sim-b", scope = [`src/${taskId}`]) => ({
  taskId,
  goal: `goal of ${taskId}`,
  scope,
  doneWhen: `${taskId} works`,
  provider,
})

/** sim-b, declared as a CLI that only cooperates: it may change files without asking. */
export const cooperative = (): Readonly<Partial<Record<Provider, Capabilities>>> => ({
  "sim-b": { ...ADAPTERS["sim-b"].capabilities, gateStrength: "cooperative" },
})

/**
 * A `ps` the test can switch: "fail" makes listing processes fail; extra lines are added to
 * the real list (a process C3Code cannot tell is the agent's).
 */
export const fakePs = (dir: string) => {
  const mode = join(dir, "ps-mode")
  const extra = join(dir, "ps-extra")
  const path = join(dir, "ps")
  writeFileSync(mode, "")
  writeFileSync(
    path,
    `#!/bin/sh\nif [ "$(cat "${mode}")" = fail ]; then exit 1; fi\n/bin/ps "$@" || exit $?\n[ -f "${extra}" ] && cat "${extra}"\nexit 0\n`,
  )
  chmodSync(path, 0o755)
  return {
    path,
    fail: () => writeFileSync(mode, "fail"),
    normal: () => {
      writeFileSync(mode, "")
      rmSync(extra, { force: true })
    },
    /** A process in this process group that C3Code cannot match to the launch. */
    stranger: (pgid: number) => writeFileSync(extra, `99999 1 ${pgid} S Sun Dec  6 06:00:00 2026 /bin/sleep 60\n`),
  }
}

export interface GitWorldOptions {
  readonly tasks: Plan["tasks"]
  readonly reviewer?: Plan["reviewer"]
  readonly behavior?: Script["behavior"]
  readonly repo: string
  readonly capabilityOverrides?: Readonly<Partial<Record<Provider, Capabilities>>>
  readonly env?: Readonly<Record<string, string>>
  readonly gitHome?: string
  readonly gitLog?: string
  readonly lifetimeMs?: number
}

export const startGitWorld = async (options: GitWorldOptions) => {
  const world = new World({
    plan: plan(options.tasks, options.reviewer ?? null),
    behavior: options.behavior ?? {},
    lifetimeMs: options.lifetimeMs ?? 120_000,
  })
  const server: ServerOptions = {
    access: "worker-tools",
    repo: options.repo,
    ...(options.capabilityOverrides === undefined ? {} : { capabilityOverrides: options.capabilityOverrides }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.gitHome === undefined ? {} : { gitHome: options.gitHome }),
    ...(options.gitLog === undefined ? {} : { gitLog: options.gitLog }),
  }
  await world.start(server)
  const begun = await world.begin()
  if (begun.status !== 200)
    throw new Error(`approving the plan returned ${begun.status}: ${JSON.stringify(begun.body)}`)
  return world
}

/** Approves every request that waits for the user, until stopped. Returns the ids it approved. */
export const autoApprove = (world: World) => {
  const approved = new Set<string>()
  const state = { running: true }
  const loop = (async () => {
    while (state.running) {
      const team = await world.team().catch(() => null)
      for (const a of team?.approvals ?? []) {
        if (a.state !== "pending" || approved.has(a.id)) continue
        approved.add(a.id)
        await world.user({ _tag: "DecideApproval", approvalId: a.id, approve: true, note: null })
      }
      await pause(50)
    }
  })()
  return {
    approved,
    stop: async () => {
      state.running = false
      await loop
    },
  }
}

/** Waits for the saved team to match, for longer than the harness's default. */
export const untilTeam = <A>(
  world: World,
  what: string,
  check: (team: Team) => A | null | undefined | false,
  ms = 45_000,
) =>
  world.until(
    what,
    async () => {
      const team = await world.team()
      return check(team) || null
    },
    ms,
  )

/** The merged result's tree, file by file: path -> content. */
export const filesAt = (repo: string, commit: string) => {
  const out: Record<string, string> = {}
  for (const path of gitIn(repo, "ls-tree", "-r", "--name-only", commit).split("\n").filter(Boolean)) {
    out[path] = gitIn(repo, "cat-file", "blob", `${commit}:${path}`)
  }
  return out
}

/** The behavior of a worker that writes these files, each with approval. */
export const writes = (files: Readonly<Record<string, string>>, extra: Behavior = {}): Behavior => ({
  ...extra,
  work: [
    ...Object.entries(files).map(([path, content]) => ({ kind: "file" as const, path, content })),
    ...(extra.work ?? []),
  ],
})

/** The GetChanges RPC, over WebSocket as the UI reads it. */
export const getChanges = (world: World, teamId = "team") =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* rpcClient(world.port, world.userToken)
        return yield* client.GetChanges({ teamId })
      }),
    ),
  )
