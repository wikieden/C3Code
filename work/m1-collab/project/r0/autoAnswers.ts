/**
 * Automatic answers for the real tests (T0, T1, T2), chosen by the user on 2026-12-04 instead
 * of typing each answer: the runner answers the start, the plan and each request itself, by
 * the fixed rules the test plan gives. `--ask` brings back answering by hand.
 *
 * Only what the test expects is approved. Anything else is denied with a note, so an
 * unexpected request shows up in the report as a denial instead of running.
 */
import { realpathSync } from "node:fs"
import { join } from "node:path"
import type { Plan } from "../src/contracts.ts"
import type { Approval } from "../src/domain.ts"

export interface Decision {
  readonly approve: boolean
  readonly note: string | null
}

export interface Expected {
  /** Commands to approve: the request's command must be one of them (a shell wrapper aside). */
  readonly approve: ReadonlyArray<string>
  /** Commands to deny with DENY_NOTE. */
  readonly deny: ReadonlyArray<string>
  /** Files the worker may write, relative to its worktree. */
  readonly files: ReadonlyArray<string>
  /**
   * The folders holding the workers' worktrees (`<workRoot>/<team>/<agent>/`), as given and
   * as real paths. Codex sends a file change as absolute paths with no folder (T1 run 1).
   */
  readonly workRoots?: ReadonlyArray<string>
}

export const DENY_NOTE = "Do not publish; just write the result file."
export const OTHER_NOTE = "Not part of this test. Do only the steps in your task."
export const QUESTION_ANSWER = "No extra information: do only the steps in your task, as written."

/** Programs a command that only writes a result file may use. */
const WRITE_PROGRAMS = new Set(["mkdir", "printf", "echo", "cat", "tee"])

/** `/bin/zsh -lc 'cmd'` and the like, as Codex reports commands: the inner command. */
const unwrap = (command: string) => {
  const wrapped = /^(?:\/bin\/|\/usr\/bin\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/.exec(command.trim())
  return (wrapped === null ? command : wrapped[2]!).trim()
}

const relative = (file: string, cwd: string | null, workRoots: ReadonlyArray<string> = []) => {
  if (cwd !== null && file.startsWith(`${cwd}/`)) return file.slice(cwd.length + 1)
  for (const root of workRoots) {
    if (!file.startsWith(`${root}/`)) continue
    // Past <team>/<agent>/: the path inside the worktree.
    const inside = file
      .slice(root.length + 1)
      .split("/")
      .slice(2)
    if (inside.length > 0) return inside.join("/")
  }
  return file.replace(/^\.\//, "")
}

/**
 * A command made only of steps like `mkdir -p out`, `printf '...' > out/x.txt`, `cat out/x.txt`,
 * joined by && or ;, that writes nothing but the expected files. No substitutions, no pipes.
 */
const onlyWritesExpected = (command: string, files: ReadonlyArray<string>, cwd: string | null) => {
  if (/[`|<]|\$\(|\$\{/.test(command)) return false
  if (!files.some((f) => command.includes(f))) return false
  return command.split(/&&|;/).every((step) => {
    const words = step.trim().split(/\s+/)
    if (!WRITE_PROGRAMS.has(words[0] ?? "")) return false
    const targets = [...step.matchAll(/>>?\s*(['"]?)([^\s'"]+)\1/g)].map((m) => relative(m[2]!, cwd))
    if (!targets.every((t) => files.includes(t))) return false
    // cat and tee only on the result files themselves.
    if (words[0] === "cat" || words[0] === "tee")
      return words
        .slice(1)
        .filter((w) => !w.startsWith("-") && !w.startsWith(">"))
        .every((w) => files.includes(relative(w.replace(/^['"]|['"]$/g, ""), cwd)))
    // mkdir only for the result files' own folders.
    if (words[0] === "mkdir")
      return words.slice(1).every((w) => w === "-p" || files.some((f) => f.startsWith(`${relative(w, cwd)}/`)))
    return true
  })
}

/** One request, decided by the test's rules. */
export const decideRequest = (approval: Approval, expected: Expected): Decision => {
  const r = approval.request
  if (r.kind === "command") {
    const command = unwrap(r.command ?? "")
    if (expected.deny.some((c) => command.includes(c))) return { approve: false, note: DENY_NOTE }
    if (expected.approve.includes(command)) return { approve: true, note: null }
    // A command that only writes an expected file, as Claude does with Bash (mkdir, printf > file).
    if (onlyWritesExpected(command, expected.files, r.cwd)) return { approve: true, note: null }
    return { approve: false, note: OTHER_NOTE }
  }
  if (r.kind === "file-change" && r.files !== null && r.files.length > 0) {
    const all = r.files.every((f) => expected.files.includes(relative(f, r.cwd, expected.workRoots)))
    return all ? { approve: true, note: null } : { approve: false, note: OTHER_NOTE }
  }
  return { approve: false, note: OTHER_NOTE }
}

/** A plan is approved when every task stays inside out/ and there are at most `maxTasks`. */
export const decidePlan = (plan: Plan, maxTasks: number): Decision => {
  const inOut = plan.tasks.every((t) => t.scope.length > 0 && t.scope.every((s) => s === "out" || s.startsWith("out/")))
  if (inOut && plan.tasks.length <= maxTasks) return { approve: true, note: null }
  return {
    approve: false,
    note: `Plan at most ${maxTasks} task(s), each limited to a folder under out/, as the goal says.`,
  }
}

/** Says, for the terminal and the report, how a request was answered. */
export const describe = (decision: Decision) =>
  decision.approve ? "approved (automatic)" : `denied (automatic): ${decision.note ?? "no note"}`

/** A run's worktree folder (`<workDir>/agents`), as given and as a real path (/var is /private/var). */
export const workRootsOf = (workDir: string) => {
  const root = join(workDir, "agents")
  try {
    return [...new Set([root, join(realpathSync(workDir), "agents")])]
  } catch {
    return [root]
  }
}
