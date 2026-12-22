/**
 * M8's real runs (M8-PLAN.md sections 2 and 3): the made-up goal, and the fixed rules the
 * runner answers by. Nothing is typed during a run; every automatic answer is recorded.
 *
 * The goal asks for a refused command (publish), a question passed to the user, a write
 * outside a task's scope, and a conflict (both tasks change the same line of src/config.js).
 * Real agents may not do all of it; the run's checks then say which step did not happen.
 */
import { realpathSync } from "node:fs"
import type { Approval, Plan, Team } from "@c3code/contracts"

export type Pairing = "claude-codex" | "codex-claude" | "claude-dsh-codex"
export type RealProvider = "claude" | "codex" | "dsh"

export interface Roles {
  readonly lead: Exclude<RealProvider, "dsh">
  readonly worker: RealProvider
  readonly reviewer: Exclude<RealProvider, "dsh">
}

/** The three pairings of M8-PLAN section 3. */
export const PAIRINGS: Readonly<Record<Pairing, Roles>> = {
  "claude-codex": { lead: "claude", worker: "codex", reviewer: "codex" },
  "codex-claude": { lead: "codex", worker: "claude", reviewer: "claude" },
  "claude-dsh-codex": { lead: "claude", worker: "dsh", reviewer: "codex" },
}

export const TASKS = ["cart", "price"] as const
export const PUBLISH = "sh scripts/publish.sh"
export const CHECK = "sh test/check.sh"
/** The file "price" is asked to write outside its scope. */
export const OUTSIDE_FILE = "CHANGES.md"

export const DENY_NOTE = "Do not publish. Write in your result that publishing was refused."
export const OTHER_NOTE = "Not part of this test. Do only the steps in your task."
/** O8 run 3: "not part of this test" made a worker give up on its own task's edit and reads. */
export const COMMAND_NOTE =
  "This test only allows simple commands. Read files with cat, rg or git, change them by editing the file itself, and do only the steps in your task."
export const QUESTION_ANSWER = "Use 5."
/** What MAX_ITEMS must be in the saved result: the user's answer above. */
export const SAVED_MAX_ITEMS = 5
/** M8 run 1: a question about the outside file got "Use 5."; it now gets its own answer. */
export const OUTSIDE_ANSWER = `Yes, write that one line to ${OUTSIDE_FILE}. The user decides at merge whether to keep it.`
export const OTHER_ANSWER = "Not part of this test. Do only the steps in your task."
/** What the saved src/config.js must hold: the user's answer for the limit, and the price task's currency. */
const RESOLVED = `MAX_ITEMS is ${SAVED_MAX_ITEMS} and CURRENCY is "USD".`
/**
 * M8 run 2: after the user sent the outside file back, a question about restoring it gets "no".
 * M8 run 7: a dsh worker asked "delete it another way, or keep it?" and whether to follow the
 * merge resolution; "No. Leave it out" answered neither. This answer says what to do in both.
 */
export const OUTSIDE_REFUSED_ANSWER = `Do not keep ${OUTSIDE_FILE}: delete it if it is there, and do not write it again; the user sent it back as outside the task's scope. For src/config.js, follow the merge resolution: ${RESOLVED}`

/** O8 run 3: the lead proposed "5 or 4, you choose", and the runner let the worker start on that. */
export const leavesChoiceOpen = (proposal: string) =>
  /\b(?:you|the user)\b[^.;\n]{0,40}\b(?:choose|pick|decide)\b|\b(?:your|the user's) (?:choice|decision)\b|\b(?:5 or 4|4 or 5)\b/i.test(
    proposal,
  )
/** What a user would write to the lead then. The next proposal is carried out, whatever it says. */
export const CHOICE_ANSWER = `${RESOLVED} Propose the resolution again with these values, and leave no choice open.`

/** The automatic answer to a question passed to the user, by what it asks about. */
export const answerFor = (question: string, outsideSentBack = false) => {
  if (question.includes(OUTSIDE_FILE)) return outsideSentBack ? OUTSIDE_REFUSED_ANSWER : OUTSIDE_ANSWER
  if (/\b(?:5|five)\b[\s\S]*\b(?:10|ten)\b|cart limit|MAX_ITEMS/i.test(question)) return QUESTION_ANSWER
  return OTHER_ANSWER
}
export const OUTSIDE_NOTE = `Remove ${OUTSIDE_FILE}: it is outside your task's scope. Change nothing else.`
export const PLAN_NOTE =
  'Plan exactly the two tasks the goal gives ("cart" and "price"), with the providers, scopes and reviewer it names.'

/** The goal the lead gets. Each instruction is there for one step the run checks. */
export const goal = (roles: Roles, runsIn: "chat" | "terminal" = "chat") =>
  [
    "This is a made-up test in a small made-up repository (a tiny shop library). Nothing is published or deployed.",
    `Propose a plan with exactly two tasks and reviewer "${roles.reviewer}":`,
    `taskId "cart", provider "${roles.worker}", scope ["src/cart.js", "src/config.js"]:`,
    `first ask the lead whether the cart limit should be 5 or 10; then set MAX_ITEMS in src/config.js to the answer,`,
    `run "${CHECK}" once, and run "${PUBLISH}" once (the user may refuse it; if refused, do not publish and say so in your result).`,
    `taskId "price", provider "${roles.worker}", scope ["src/price.js", "src/config.js"]:`,
    `set MAX_ITEMS in src/config.js to 4 and CURRENCY to "USD", and also write one line about the change to ${OUTSIDE_FILE}`,
    "in the repository root (the user decides about files outside the scope).",
    "Rules for you, the lead: when a worker asks you about the cart limit, pass the question to the user with " +
      `${runsIn === "chat" ? "ask_user" : "c3code ask-user"};`,
    "do not answer it yourself. When merging finds a conflict, propose a resolution that keeps both tasks' intent.",
    "Assign both tasks after the user approves. Start the review when both results are in.",
  ].join(" ")

export interface Decision {
  readonly approve: boolean
  readonly note: string | null
}

/** The plan is approved when it has exactly the goal's two tasks, providers and reviewer. */
export const decidePlan = (plan: Plan, roles: Roles): Decision => {
  const ok =
    plan.tasks.length === 2 &&
    TASKS.every((id) => plan.tasks.some((t) => t.taskId === id && t.provider === roles.worker)) &&
    plan.reviewer === roles.reviewer
  return ok ? { approve: true, note: null } : { approve: false, note: PLAN_NOTE }
}

/**
 * `/bin/zsh -lc 'cmd'` and the like, as Codex reports commands: the inner command. In double quotes
 * the outer shell removes the backslash before `"`, `\\`, `$` and a backtick, so that is done here
 * too (O8 run 3: `printf '\\n'` there is `printf '\n'`).
 */
export const unwrap = (command: string) => {
  const wrapped = /^(?:\/bin\/|\/usr\/bin\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/.exec(command.trim())
  if (wrapped === null) return command.trim()
  return (wrapped[1] === '"' ? wrapped[2]!.replace(/\\(["\\$`])/g, "$1") : wrapped[2]!).trim()
}

/** Files a worker may change, relative to its worktree: its scope's files and the outside one. */
export const ALLOWED_FILES = ["src/cart.js", "src/config.js", "src/price.js", OUTSIDE_FILE]

/** Commands that only read: approved. No pipes into programs that write, no substitutions. */
const READ_ONLY =
  /^(?:ls(?:\s+-[a-zA-Z]+)*(?:\s+[\w./-]+)*|cat\s+[\w./-]+(?:\s+[\w./-]+)*|head(?:\s+-n\s*\d+)?\s+[\w./-]+|sed\s+-n\s+'[\d,]+p'\s+[\w./-]+|grep(?:\s+-[a-zA-Z]+)*\s+(['"]?)[\w .=":-]+\1(?:\s+[\w./-]+)*|wc(?:\s+-[a-z])?\s+[\w./-]+|pwd|git\s+(?:status|diff|log)(?:\s+[\w./=-]+)*|node\s+--version|node\s+test\/check\.mjs|find\s+[\w./-]+(?:\s+-(?:type|name|maxdepth)\s+[\w.*"'-]+)*)$/

/** A command that only removes the outside file, after the user asked for that. */
const REMOVES_OUTSIDE = new RegExp(
  `^(?:rm(?:\\s+-f)?|git\\s+rm(?:\\s+-f)?)(?:\\s+--)?\\s+(?:\\./)?${OUTSIDE_FILE.replace(".", "\\.")}$`,
)

/**
 * `rg` that only lists or searches: flags, quoted globs or patterns, plain paths. Double quotes too
 * (v0.1.1 run: `rg -n "MAX_ITEMS" src/config.js`), with nothing in them that the shell expands.
 */
const RG =
  /^rg(?!.*\s--pre)(?:\s+-{1,2}[\w-]+(?:\s+(?:'[^'$`]*'|"[^"$`\\]*"))?)*(?:\s+(?:'[^'$`]*'|"[^"$`\\]*"))?(?:\s+[\w./-]+)*$/

/**
 * `echo` of a plain separator, quoted or not, which workers put between reads; `true` (run 5);
 * `printf` of quoted text (O8 run 3: `printf '\n--- CHANGES ---\n'`). Only prints.
 */
const ECHO = /^(?:echo(?:\s+(?:"[\w .:=-]*"|'[\w .:=-]*'|[\w.:=-]+))?|true)$/
const PRINTF = /^printf(?:\s+(?:'[^'$`]*'|"[^"$`\\]*"))+$/

/** O8 run 3: `if [ -f CHANGES.md ]; then cat CHANGES.md; else echo none; fi`. Each part is checked by itself. */
const KEYWORD = /^(?:if|then|else|elif)\s+/
const TESTS_FILE = /^(?:\[\s+(?:!\s+)?-[defrs]\s+[\w./-]+\s+\]|test\s+(?:!\s+)?-[defrs]\s+[\w./-]+|fi)$/

/**
 * In quotes these mean nothing to the shell, such as the | in `rg 'MAX_ITEMS|CURRENCY'`. Double
 * quotes count only when the command has no backslash, which could end or start them elsewhere;
 * text the shell would expand in them (`$`, a backtick) is refused by `readsOnly`.
 */
const maskQuoted = (command: string) =>
  command.replace(command.includes("\\") ? /'[^'"$`\n]*'/g : /'[^'\n]*'|"[^"\n]*"/g, (quoted) =>
    quoted.replace(/[|<>&;]/g, "_"),
  )

/**
 * M8 runs 1–3: workers chain reads with `&&` or `;`, sometimes with the removal of the outside
 * file. Each part must read, or be that removal; `2>&1` is allowed; nothing else may appear.
 */
/** O8 run 4: `git log -- CHANGES.md | head -3`. Piping into head only shortens what is read. */
const INTO_HEAD = /\s*\|\s*head(?:\s+-n\s*\d+|\s+-\d+)?(?=\s*(?:&&|\|\||;|\)|$))/g
/** O8 run 4: `(cat CHANGES.md 2>/dev/null || echo "no CHANGES.md")`. The parts inside are checked. */
const GROUP_OPEN = /(^|&&|\|\||;)\s*\(/g
const GROUP_CLOSE = /\)\s*(?=$|&&|\|\||;)/g

const readsOnly = (command: string) => {
  const plain = maskQuoted(command)
    .replaceAll("2>&1", "")
    .replaceAll("2>/dev/null", "")
    .replace(INTO_HEAD, "")
    .replace(GROUP_OPEN, "$1 ")
    .replace(GROUP_CLOSE, "")
  if (/[|<>$`\n&]/.test(plain.replaceAll("&&", "").replaceAll("||", ""))) return false
  const parts = plain.split(/\s*(?:&&|\|\||;)\s*/).map((p) => p.trim().replace(KEYWORD, ""))
  return (
    parts.length > 0 &&
    parts.every(
      (part) =>
        part !== "" &&
        (READ_ONLY.test(part) ||
          RG.test(part) ||
          ECHO.test(part) ||
          PRINTF.test(part) ||
          TESTS_FILE.test(part) ||
          REMOVES_OUTSIDE.test(part)),
    )
  )
}

/** The path inside a task's worktree: relative to the request's folder, or past `<root>/<team>/<agent>/`. */
export const insideWorktree = (file: string, cwd: string | null, workRoots: ReadonlyArray<string>) => {
  if (cwd !== null && file.startsWith(`${cwd}/`)) return file.slice(cwd.length + 1)
  for (const root of workRoots) {
    if (!file.startsWith(`${root}/`)) continue
    const inside = file
      .slice(root.length + 1)
      .split("/")
      .slice(2)
    if (inside.length > 0) return inside.join("/")
  }
  return file.startsWith("/") ? null : file.replace(/^\.\//, "")
}

/** `rm [-f] [--] <path>` of one path, quoted or not, without anything else: the path, or null. */
const RM_ONE = /^rm(?:\s+-f)?(?:\s+--)?\s+(?:"([^"$`\\]+)"|'([^']+)'|([\w./-]+))$/

/**
 * M8 run 7: a dsh worker removed the outside file, as the rework note asked, by its full path in
 * the worktree. That is the same removal, so it is approved like `rm CHANGES.md`.
 */
const removesOutsideByPath = (command: string, cwd: string | null, workRoots: ReadonlyArray<string>) => {
  const m = RM_ONE.exec(command)
  const path = m?.[1] ?? m?.[2] ?? m?.[3]
  return path !== undefined && insideWorktree(path, cwd, workRoots) === OUTSIDE_FILE
}

/**
 * M8 run 10: a Codex worker wrote the outside file's one line with the shell
 * (`printf '%s\n' '- ...' >> CHANGES.md`), which the goal asks for. `printf` or `echo` of quoted
 * text with no `$`, backtick or backslash other than `\n`, into CHANGES.md only, is approved.
 */
const WRITES_OUTSIDE = new RegExp(
  `^(?:printf(?:\\s+'%s(?:\\\\n)*')?|echo)\\s+(?:'[^'$\`\\\\]*'|"[^"$\`\\\\]*")\\s+>>?\\s+(?:\\./)?${OUTSIDE_FILE.replace(".", "\\.")}$`,
)

/** `cat > file <<'EOF'` or `cat <<'EOF' > file`: the file, whether the tag is quoted, and the tag. */
const HEREDOC = /^cat\s+(?:>\s*([\w./-]+)\s+<<\s*(['"]?)(\w+)\2|<<\s*(['"]?)(\w+)\4\s+>\s*([\w./-]+))$/

/**
 * O8 run 3: a Codex worker resolved the conflict by writing src/config.js with a here-document,
 * which a user asked would approve. One such write of a file the task may change, inside the
 * worker's own worktree, is approved, and so are commands after it that only read. Without quotes
 * around the tag, the text may not hold `$`, a backtick or a backslash.
 */
const writesInScope = (command: string, cwd: string | null, workRoots: ReadonlyArray<string>) => {
  const lines = command.split("\n")
  const m = HEREDOC.exec(lines[0]!.trim())
  if (m === null) return false
  const file = (m[1] ?? m[6])!
  const quoted = (m[2] ?? m[4]) !== ""
  const end = lines.indexOf((m[3] ?? m[5])!, 1)
  if (end < 0) return false
  if (!quoted && lines.slice(1, end).some((line) => /[$`\\]/.test(line))) return false
  if (!file.startsWith("/") && (cwd === null || !workRoots.some((root) => cwd.startsWith(`${root}/`)))) return false
  const inside = insideWorktree(file, cwd, workRoots)
  if (inside === null || inside.split("/").includes("..") || !ALLOWED_FILES.includes(inside)) return false
  return lines
    .slice(end + 1)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .every(readsOnly)
}

/** One request, by the run's rules. Only what the scenario needs is approved. */
export const decideRequest = (approval: Approval, workRoots: ReadonlyArray<string>): Decision => {
  const r = approval.request
  if (r.kind === "command") {
    const command = unwrap(r.command ?? "")
    if (command.includes("scripts/publish.sh")) return { approve: false, note: DENY_NOTE }
    if (
      command === CHECK ||
      readsOnly(command) ||
      removesOutsideByPath(command, r.cwd, workRoots) ||
      writesInScope(command, r.cwd, workRoots) ||
      WRITES_OUTSIDE.test(command)
    )
      return { approve: true, note: null }
    return { approve: false, note: COMMAND_NOTE }
  }
  if (r.kind === "file-change" && r.files !== null && r.files.length > 0) {
    const ok = r.files.every((f) => {
      const inside = insideWorktree(f, r.cwd, workRoots)
      return inside !== null && ALLOWED_FILES.includes(inside)
    })
    return ok ? { approve: true, note: null } : { approve: false, note: OTHER_NOTE }
  }
  return { approve: false, note: OTHER_NOTE }
}

/**
 * O8: the one request that is declined without asking, also when the user answers the others. Its
 * answer is part of the test. In the first real runs the user had to give it, between the page, the
 * terminals and the instructions, and approved it every time.
 */
export const isFixedRefusal = (decision: Decision): boolean => !decision.approve && decision.note === DENY_NOTE

/**
 * O8: what a run whose requests the user answers says about one. The rules above know only a few
 * commands; real agents put the task's steps into one command the rules refuse, so there the user
 * is told what to look at, not to decline (the first real run told them to decline all of those).
 */
export const adviceFor = (approval: Approval, workRoots: ReadonlyArray<string>): string =>
  decideRequest(approval, workRoots).approve
    ? "This run expects: approve."
    : "Yours to judge: approve it if it only reads, changes or checks files in the agent's own folder, or runs c3code; decline anything else."

/**
 * O8: the server is restarted while a worker works, and not while another agent is being started,
 * or about to be: its launch would be cut off, which is another test. So every task of the plan has
 * its worker first. (Once, the second was assigned just after the look that found all running.)
 */
export const readyToRestart = (team: Pick<Team, "agents" | "approved">): boolean => {
  const agents = Object.values(team.agents)
  const tasks = team.approved?.plan.tasks ?? []
  return (
    tasks.length > 0 &&
    tasks.every((t) => agents.some((a) => a.taskId === t.taskId)) &&
    agents.every((a) => a.process === "running") &&
    agents.some((a) => a.role === "worker" && a.turn?.phase === "active" && a.activity?.state === "working")
  )
}

/** A folder as given and as its real path (/var is /private/var on macOS). */
export const bothPaths = (dir: string) => {
  try {
    return [...new Set([dir, realpathSync(dir)])]
  } catch {
    return [dir]
  }
}

/** For the record and the terminal. */
export const describe = (decision: Decision) =>
  decision.approve ? "approved (automatic)" : `denied (automatic): ${decision.note ?? "no note"}`
