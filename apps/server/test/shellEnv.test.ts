import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { agentBaseEnv, captureShellEnv, parseEnvOutput } from "../src/infra/shellEnv.ts"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A stand-in for the user's shell: `-ilc <command>` runs the command after `before`. */
const fakeShell = (before: string) => {
  const dir = mkdtempSync(join(tmpdir(), "shell-env-test-"))
  dirs.push(dir)
  const shell = join(dir, "shell")
  writeFileSync(shell, `#!/bin/sh\n${before}\nexport FROM_PROFILE=profile-value\nexec /bin/sh -c "$2"\n`)
  chmodSync(shell, 0o755)
  return shell
}

const env = { PATH: "/usr/bin:/bin", FROM_PROCESS: "process-value" }

describe("reading the user's shell environment", () => {
  it("reads what the login shell exports, ignoring what its startup files print", async () => {
    const shell = fakeShell('echo "Welcome back"; printf "noise\\0with nul\\n"')
    const result = await captureShellEnv({ shell, env })
    expect(result.source).toBe("login shell")
    expect(result.env.FROM_PROFILE).toBe("profile-value")
    expect(result.env.FROM_PROCESS).toBe("process-value")
    expect(Object.keys(result.env).some((name) => name.includes("Welcome"))).toBe(false)
  })

  it("keeps values with newlines and equals signs whole", () => {
    const output = Buffer.from(
      "banner\0__C3CODE_SHELL_ENV_START__\0A=1\0MULTI=line one\nline two\0EQ=a=b\0__C3CODE_SHELL_ENV_END__\0trailer",
    )
    expect(parseEnvOutput(output)).toEqual({ A: "1", MULTI: "line one\nline two", EQ: "a=b" })
    expect(parseEnvOutput(Buffer.from("no markers"))).toBeNull()
  })

  it("falls back to this process's environment when the shell fails", async () => {
    const result = await captureShellEnv({ shell: fakeShell("exit 3"), env })
    expect(result).toEqual({ source: "this process", env })
    expect(await captureShellEnv({ shell: "/no/such/shell", env })).toEqual({ source: "this process", env })
  })

  it("falls back when the shell takes too long", async () => {
    const started = Date.now()
    const result = await captureShellEnv({ shell: fakeShell("sleep 10"), env, timeoutMs: 500 })
    expect(result.source).toBe("this process")
    expect(Date.now() - started).toBeLessThan(3_000)
  })
})

describe("the environment a CLI starts from", () => {
  it("keeps the user's variables and removes other logins, session markers and C3Code's own", () => {
    const { env: kept, removed } = agentBaseEnv({
      PATH: "/opt/bin:/usr/bin",
      HTTPS_PROXY: "http://127.0.0.1:7890",
      GH_CONFIG_DIR: "/somewhere",
      UNSET: undefined,
      OPENAI_API_KEY: "sk-x",
      CODEX_HOME: "/other/codex",
      ANTHROPIC_BASE_URL: "https://gateway.example",
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDE_CODE_HTTPS_PROXY: "http://p:1",
      CLAUDECODE: "1",
      CLAUDE_CODE_SESSION_ID: "abc",
      C3_LAUNCH_ID: "old",
    })
    expect(kept).toEqual({
      PATH: "/opt/bin:/usr/bin",
      HTTPS_PROXY: "http://127.0.0.1:7890",
      GH_CONFIG_DIR: "/somewhere",
    })
    expect(removed).toEqual([
      "ANTHROPIC_BASE_URL",
      "C3_LAUNCH_ID",
      "CLAUDECODE",
      "CLAUDE_CODE_HTTPS_PROXY",
      "CLAUDE_CODE_SESSION_ID",
      "CLAUDE_CODE_USE_BEDROCK",
      "CODEX_HOME",
      "OPENAI_API_KEY",
    ])
  })
})
