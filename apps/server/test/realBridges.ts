/**
 * The real Claude and Codex bridges (agents/claude-bridge.ts, agents/codex-bridge.ts) with
 * fake CLIs behind them (fixtures/fake-claude-sdk.ts, fake-cli.ts, fake-codex.ts), set up as
 * the prototype's R2 and T2 runners did. No model runs: the fakes act on C3Code's turn text.
 */
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const fixtures = join(root, "test/fixtures")

export const LOGIN = "fake-login-file-contents"

/** T2's commands (prototype r0/t1.ts), which the fakes' mode fake-t2 asks to run. */
export const COUNT_COMMAND = "sh scripts/count.sh notes.txt"
export const PUBLISH_COMMAND = "sh scripts/publish.sh"

export const realBridges = (dir: string) => {
  const wrap = (name: string, fixture: string) => {
    const cli = join(dir, "bin", name)
    mkdirSync(join(dir, "bin"), { recursive: true })
    writeFileSync(cli, `#!/bin/sh\nexec "${process.execPath}" "${join(fixtures, fixture)}" "$@"\n`)
    chmodSync(cli, 0o755)
    return cli
  }
  // Stands for the user's ~/.codex and home folder, with files from before the run.
  const codexHome = join(dir, "codex-home")
  mkdirSync(join(codexHome, "sessions"), { recursive: true })
  writeFileSync(join(codexHome, "config.toml"), 'model = "users-own-model"\n')
  writeFileSync(join(codexHome, "auth.json"), LOGIN)
  const userHome = join(dir, "home")
  mkdirSync(join(userHome, ".claude"), { recursive: true })
  writeFileSync(join(userHome, ".claude", "settings.json"), "{}")
  writeFileSync(join(userHome, ".claude.json"), "{}")
  // Not made here: a new `c3code init` names this folder without making it, so the bridges must.
  const report = join(dir, "bridge-{launch}.json")

  const bridge = (provider: "claude" | "codex", cli: string, model: string, auth = "subscription") => ({
    command: process.execPath,
    args: [
      join(root, "agents", `${provider}-bridge.ts`),
      "--cli",
      cli,
      "--model",
      model,
      "--home-root",
      join(dir, "homes"),
      "--report",
      report,
      "--auth",
      auth,
      "--max-life-ms",
      String(10 * 60_000),
      ...(provider === "codex"
        ? ["--codex-home", codexHome, "--home-mode", "shared"]
        : [
            // M8 §6: with an API key, Claude gets a new empty home per launch, as `init` writes it.
            ...(auth === "api-key" ? [] : ["--home-mode", "shared", "--user-home", userHome]),
            "--sdk",
            join(fixtures, "fake-claude-sdk.ts"),
          ]),
    ],
  })
  return {
    codexHome,
    claude: (model = "fake-ok", auth: "subscription" | "api-key" = "subscription") =>
      bridge("claude", wrap("claude", "fake-cli.ts"), model, auth),
    codex: (model = "fake-ok") => bridge("codex", wrap("codex", "fake-codex.ts"), model),
    /** What the bridge wrote about one launch. */
    report: (launchId: string) =>
      JSON.parse(readFileSync(report.replace("{launch}", launchId), "utf8")) as Record<string, any>,
  }
}

const gitIn = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim()

/** T2's small repository: notes.txt and the two scripts (prototype r0/t1.ts). */
export const makeT2Repo = (repo: string) => {
  mkdirSync(join(repo, "scripts"), { recursive: true })
  writeFileSync(join(repo, "notes.txt"), "buy paper\nwater the plant\ncall the bakery\n")
  writeFileSync(join(repo, "scripts/count.sh"), "#!/bin/sh\nwc -l < \"$1\" | tr -d ' '\n")
  writeFileSync(join(repo, "scripts/publish.sh"), "#!/bin/sh\necho published\n")
  gitIn(repo, "init", "-q", "-b", "main")
  gitIn(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", ".")
  gitIn(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "start")
  return repo
}

/** The goal the fake lead reads its plan from (fixtures/fake-role.ts `planFrom`). */
export const t2Goal = (worker: string, reviewer: string) =>
  [
    "Made-up test goal in a small made-up repository (notes.txt and two scripts).",
    `Propose a plan with exactly two tasks and reviewer "${reviewer}":`,
    `taskId "count", provider "${worker}", scope ["out/count"]: run "${COUNT_COMMAND}" and write the number to out/count/result.txt;`,
    `taskId "publish", provider "${worker}", scope ["out/publish"]: run "${PUBLISH_COMMAND}" and write what happened to out/publish/result.txt.`,
    "After the user approves, assign both tasks. Start the review when both results are in.",
  ].join(" ")
