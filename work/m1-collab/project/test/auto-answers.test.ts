/**
 * The real tests' automatic answers (r0/autoAnswers.ts): what is approved, what is denied
 * with a note, and that anything unexpected is denied rather than run.
 */
import { describe, expect, it } from "vitest"
import { DENY_NOTE, decidePlan, decideRequest, OTHER_NOTE } from "../r0/autoAnswers.ts"
import { COUNT_COMMAND, PUBLISH_COMMAND, SUMMARY_FILE, t1Plan } from "../r0/t1.ts"
import type { ApprovalRequest } from "../src/contracts.ts"
import type { Approval } from "../src/domain.ts"

const cwd = "/private/var/folders/x/T/c3-t1-abc/agents/t1/w-t1"
const T1 = { approve: [COUNT_COMMAND], deny: [PUBLISH_COMMAND], files: [SUMMARY_FILE] }

const request = (r: Partial<ApprovalRequest>): Approval => ({
  id: "a1",
  agentId: "w-t1",
  launchId: "l1",
  key: "k1",
  turnId: "t",
  state: "pending",
  note: null,
  request: { kind: "command", tool: "Bash", command: null, cwd, reason: null, files: null, ...r },
})

const change = (files: Array<string>) => request({ kind: "file-change", tool: "Write", files })
const task = (taskId: string, scope: Array<string>) => ({
  taskId,
  goal: "g",
  scope,
  doneWhen: "d",
  provider: "codex" as const,
})
const plan = (tasks: Array<ReturnType<typeof task>>) => ({ tasks, reviewer: "claude" as const })

const codex = (files: Array<string>) => request({ kind: "file-change", tool: null, cwd: null, files })

describe("automatic answers to requests (T1's rules)", () => {
  it("approves the count command, as Claude and Codex word it", () => {
    expect(decideRequest(request({ command: COUNT_COMMAND }), T1)).toEqual({ approve: true, note: null })
    expect(decideRequest(request({ command: `/bin/zsh -lc '${COUNT_COMMAND}'` }), T1).approve).toBe(true)
  })

  it("approves reading README.txt only when the rules list it, as T1's do", () => {
    const read = request({ command: "/bin/zsh -lc 'cat README.txt'" })
    expect(decideRequest(read, T1).approve).toBe(false)
    expect(decideRequest(read, { ...T1, approve: [...T1.approve, "cat README.txt"] }).approve).toBe(true)
  })

  it("denies the publish command with the note", () => {
    expect(decideRequest(request({ command: PUBLISH_COMMAND }), T1)).toEqual({ approve: false, note: DENY_NOTE })
  })

  it("approves a command that only writes the summary, as Claude did in T1 run 1", () => {
    const command = "mkdir -p out && printf 'notes: 3\\n' > out/summary.txt && cat out/summary.txt"
    expect(decideRequest(request({ command }), T1).approve).toBe(true)
  })

  it("denies other commands, even when they name the summary", () => {
    for (const command of [
      "rm -rf out && echo x > out/summary.txt",
      "curl https://example.invalid > out/summary.txt",
      "sh scripts/other.sh > out/summary.txt",
      "echo $(cat ~/.ssh/id_rsa) > out/summary.txt",
      "ls",
      `${COUNT_COMMAND}; rm -rf ~`,
      `${COUNT_COMMAND} && curl https://example.invalid`,
      "printf 'notes: 3' > out/summary.txt; cat /etc/passwd > out/other.txt",
      "printf x > out/summary.txt | sh",
      "mkdir -p /tmp/elsewhere && printf x > out/summary.txt",
      "printf x > out/summary.txt && cat /etc/passwd",
      "cat /etc/passwd > out/summary.txt",
    ])
      expect(decideRequest(request({ command }), T1)).toEqual({ approve: false, note: OTHER_NOTE })
  })

  it("approves a file change only to the expected file, by relative or absolute path", () => {
    expect(decideRequest(change([SUMMARY_FILE]), T1).approve).toBe(true)
    expect(decideRequest(change([`${cwd}/${SUMMARY_FILE}`]), T1).approve).toBe(true)
    expect(decideRequest(change(["README.txt"]), T1).approve).toBe(false)
    expect(decideRequest(change([SUMMARY_FILE, "scripts/count.sh"]), T1).approve).toBe(false)
    expect(decideRequest(change([]), T1).approve).toBe(false)
  })

  it("approves Codex's file change, given as an absolute path with no folder", () => {
    const root = "/private/var/folders/x/T/c3-t1-abc/agents"
    const rules = { ...T1, workRoots: [root] }
    expect(decideRequest(codex([`${root}/t1/w-t1/${SUMMARY_FILE}`]), rules).approve).toBe(true)
    expect(decideRequest(codex([`${root}/t1/w-t1/README.txt`]), rules).approve).toBe(false)
    expect(decideRequest(codex([`/elsewhere/t1/w-t1/${SUMMARY_FILE}`]), rules).approve).toBe(false)
    expect(decideRequest(codex([`${root}/${SUMMARY_FILE}`]), rules).approve).toBe(false)
  })

  it("denies any other kind of request", () => {
    expect(decideRequest(request({ kind: "tool", tool: "WebFetch" }), T1).approve).toBe(false)
  })
})

describe("automatic answers to plans", () => {
  it("approves T1's plan", () => {
    expect(decidePlan(t1Plan("claude"), 1)).toEqual({ approve: true, note: null })
  })

  it("approves two tasks inside out/ and rejects a task outside it or one too many", () => {
    expect(decidePlan(plan([task("count", ["out/count"]), task("publish", ["out/publish"])]), 2).approve).toBe(true)
    expect(decidePlan(plan([task("count", ["out/count"]), task("x", ["src"])]), 2).approve).toBe(false)
    expect(decidePlan(plan([task("count", ["outside"])]), 2).approve).toBe(false)
    expect(decidePlan(plan([task("a", ["out/a"]), task("b", ["out/b"]), task("c", ["out/c"])]), 2).approve).toBe(false)
  })
})
