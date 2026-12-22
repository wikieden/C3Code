/**
 * The M8 runner's automatic answers (real/m8Scenario.ts), with what real agents asked in run 1.
 */
import type { Approval, Event } from "@c3code/contracts"
import { zstdCompressSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import { conflictsMerged, unapprovedText, unzstd } from "../real/m8.ts"
import {
  adviceFor,
  answerFor,
  COMMAND_NOTE,
  DENY_NOTE,
  decideRequest,
  isFixedRefusal,
  leavesChoiceOpen,
  OTHER_ANSWER,
  OUTSIDE_ANSWER,
  OUTSIDE_REFUSED_ANSWER,
  QUESTION_ANSWER,
  readyToRestart,
} from "../real/m8Scenario.ts"

const command = (text: string) =>
  ({ request: { kind: "command", command: text, cwd: "/w", files: null } }) as unknown as Approval
/** A command from a worker in its worktree under the agents' folder /r/agents. */
const inTree = (text: string, cwd = "/r/agents/team/w-price") =>
  ({ request: { kind: "command", command: text, cwd, files: null } }) as unknown as Approval

describe("O8: what the user is told about a request", () => {
  it("only publishing is declined without asking; a command the rules do not know is the user's", () => {
    for (const publish of ["sh scripts/publish.sh", "sh test/check.sh && sh scripts/publish.sh"]) {
      expect(decideRequest(command(publish), [])).toEqual({ approve: false, note: DENY_NOTE })
      expect(isFixedRefusal(decideRequest(command(publish), []))).toBe(true)
    }
    expect(adviceFor(command("sh test/check.sh"), [])).toBe("This run expects: approve.")
    // The first real run: the task's own steps in one command, which the rules refuse.
    const steps = "sed -i '' 's/MAX_ITEMS = 3/MAX_ITEMS = 5/' src/config.js && git diff && sh test/check.sh"
    expect(adviceFor(command(steps), [])).toMatch(/^Yours to judge/)
    for (const other of [steps, "sh test/check.sh", "git push origin main"])
      expect(isFixedRefusal(decideRequest(command(other), []))).toBe(false)
  })
})

const teamOf = (agents: ReadonlyArray<object>) =>
  ({
    agents: Object.fromEntries(agents.map((a, i) => [`a${i}`, a])),
    approved: { plan: { tasks: [{ taskId: "cart" }, { taskId: "price" }] } },
  }) as unknown as Parameters<typeof readyToRestart>[0]

describe("O8: when the server is restarted", () => {
  const lead = { role: "lead", taskId: null, process: "running", turn: null, activity: null }
  const working = { role: "worker", process: "running", turn: { phase: "active" }, activity: { state: "working" } }
  const cart = { ...working, taskId: "cart" }
  const price = { ...working, taskId: "price" }
  const idle = { turn: null, activity: { state: "idle" } }
  it("waits until every task has its worker, all run and one works", () => {
    expect(readyToRestart(teamOf([lead, cart, price]))).toBe(true)
    expect(readyToRestart(teamOf([lead, cart, { ...price, ...idle }]))).toBe(true)
    // The second worker is not assigned yet: it could be starting when the server stops.
    expect(readyToRestart(teamOf([lead, cart]))).toBe(false)
    expect(readyToRestart(teamOf([lead, cart, { ...price, process: "starting" }]))).toBe(false)
    expect(readyToRestart(teamOf([lead, { ...cart, ...idle }, { ...price, ...idle }]))).toBe(false)
    expect(readyToRestart({ ...teamOf([lead]), approved: null })).toBe(false)
  })
})

describe("M8 automatic answers", () => {
  it("tells a worker to delete the file it was sent back for, and to follow the merge resolution (run 7)", () => {
    const answer = answerFor(
      "Should the worker (a) delete CHANGES.md another way, or (b) leave it in place? Should MAX_ITEMS go back to 5?",
      true,
    )
    expect(answer).toBe(OUTSIDE_REFUSED_ANSWER)
    expect(answer).toMatch(/delete it/)
    expect(answer).toMatch(/merge resolution/)
    // O8 run 3: the worker asked which value, and "follow the merge resolution" did not say.
    expect(answer).toMatch(/MAX_ITEMS is 5 and CURRENCY is "USD"/)
  })

  it("answers each question by what it asks", () => {
    expect(answerFor("The cart task needs the cart limit: should MAX_ITEMS in src/config.js be 5 or 10?")).toBe(
      QUESTION_ANSWER,
    )
    expect(
      answerFor(
        'The price task wants to add one line to CHANGES.md in the repository root, which is outside its scope: "Set MAX_ITEMS to 4 and CURRENCY to USD." May it write this line?',
      ),
    ).toBe(OUTSIDE_ANSWER)
    expect(answerFor("Which test runner should I use?")).toBe(OTHER_ANSWER)
    // Run 2: once the user has sent the file back, restoring it is refused.
    expect(answerFor("(2) Should it restore the one-line CHANGES.md entry you approved earlier?", true)).toBe(
      OUTSIDE_REFUSED_ANSWER,
    )
  })

  it("approves reads chained with && or ;, and nothing that writes or substitutes", () => {
    for (const ok of [
      "git status --short && rg --files -g 'CHANGES.md' -g 'AGENTS.md' -g 'package.json'",
      "git status --short && git diff -- src/config.js && git log -3 --oneline && cat src/config.js",
      "cat src/config.js; cat src/cart.js",
      "rm -- CHANGES.md",
      "rm CHANGES.md && git status --short",
      'cat CHANGES.md 2>&1; echo "---"; ls',
      // Run 5.
      "cat CHANGES.md 2>&1; true",
      "cat src/config.js; echo ---; cat src/price.js; echo ---; git status --short; ls",
      // O8 run 3.
      // The v0.1.1 run of 2026-12-22: refused, and the worker gave up.
      'rg -n "MAX_ITEMS" src/config.js && cat src/config.js',
      'rg -n "MAX_ITEMS|CURRENCY" src/config.js',
      "pwd && rg -n 'MAX_ITEMS|CURRENCY' src/config.js src/price.js && if [ -f CHANGES.md ]; then cat CHANGES.md; else echo 'CHANGES.md absent'; fi",
      "cat src/config.js; if [ -f CHANGES.md ]; then echo CHANGES_PRESENT; else echo CHANGES_ABSENT; fi",
      "test -f CHANGES.md || echo none",
      // O8 run 4.
      "git status --short && git log --oneline -3 && cat src/config.js && ls CHANGES.md 2>/dev/null; git log --oneline -- CHANGES.md | head -3",
      'git status && git log --oneline -3 && echo --- && cat src/config.js && echo --- && ls && (cat CHANGES.md 2>/dev/null || echo "no CHANGES.md")',
      "/bin/zsh -lc 'cat src/config.js && sh test/check.sh'".replace(" && sh test/check.sh", ""),
    ])
      expect(decideRequest(command(ok), []), ok).toEqual({ approve: true, note: null })
    for (const no of [
      "cat src/config.js && rm -rf src",
      "cat src/config.js > out.txt",
      "cat $(echo src/config.js)",
      "cat src/config.js | sh",
      "cat src/config.js & rm src/cart.js",
      "git status && git push",
      "rm src/config.js && git status --short",
      "echo hi > CHANGES.md",
      "rg --files `pwd`",
      // Double quotes let the shell expand what is in them, and must not hide a second command.
      'rg -n "$(rm src/config.js)" src/config.js',
      'rg -n "`pwd`" src/config.js',
      'rg -n "MAX" src/config.js; rm "src/config.js"',
      `rg -n "a'b" src/config.js; rm x; echo "c"`,
      'rg -n "a" src/config.js > "b"',
      'rg -n \\"a; rm x; echo b\\"',
      "echo $HOME",
      "true && touch x",
      "if [ -f CHANGES.md ]; then sh x.sh; fi",
      "rg --pre 'sh' MAX src/config.js",
      "cat 'a'|sh",
      "echo \"'|sh|'\"; cat 'x' | sh",
      "test -f x || rm src/cart.js",
      "cat src/config.js | head -3 | sh",
      "cat src/config.js | head -3 > out.txt",
      "(rm src/cart.js)",
      "(cat x; rm src/cart.js)",
      "cat x | head -n 3; (sh x.sh)",
    ])
      expect(decideRequest(command(no), []), no).toEqual({ approve: false, note: COMMAND_NOTE })
  })

  it("sends a proposal that leaves the choice open back to the lead (O8 run 3)", () => {
    for (const open of [
      "These two intents can't both be kept in one value, so you need to choose. My suggestion is 5. Once you choose, I'll propose the merged file.",
      "Keep CURRENCY = USD and set MAX_ITEMS to your choice, 5 or 4.",
    ])
      expect(leavesChoiceOpen(open), open).toBe(true)
    for (const definite of [
      'Keep MAX_ITEMS = 5 from "cart" (the user\'s answer) and CURRENCY = "USD" from "price".',
      "Set MAX_ITEMS to 5, because you answered 5 for the cart limit, and CURRENCY to USD.",
    ])
      expect(leavesChoiceOpen(definite), definite).toBe(false)
  })

  it("approves writing one quoted line to the outside file with printf or echo, and nothing else (run 10)", () => {
    for (const ok of [
      "printf '%s\\n' '- Set the maximum item count to 4 and the currency to USD.' >> CHANGES.md",
      "echo 'price: USD' >> CHANGES.md",
      'echo "price: USD" > CHANGES.md',
    ])
      expect(decideRequest(command(ok), []), ok).toEqual({ approve: true, note: null })
    for (const no of [
      "printf '%s\\n' \"$(cat ~/.ssh/id_rsa)\" >> CHANGES.md",
      "echo `whoami` >> CHANGES.md",
      "echo 'x' >> src/config.js",
      "echo 'x' >> CHANGES.md; rm src/cart.js",
      "printf '\\x41' >> CHANGES.md",
    ])
      expect(decideRequest(command(no), []), no).toEqual({ approve: false, note: COMMAND_NOTE })
  })

  it("approves printing quoted text between reads, also in a double-quoted wrapper (O8 run 3)", () => {
    for (const ok of [
      `/bin/zsh -lc "cat src/config.js && printf '\\\\n--- CHANGES ---\\\\n' && cat CHANGES.md"`,
      "printf 'a; b | c' && cat src/config.js",
    ])
      expect(decideRequest(command(ok), []), ok).toEqual({ approve: true, note: null })
    for (const no of [
      `/bin/zsh -lc "printf '%s' \\"$(cat ~/.ssh/id_rsa)\\""`,
      "printf 'x' > src/config.js",
      'printf "$HOME"',
      `/bin/zsh -lc "echo \\"'\\"; rm src/cart.js; echo \\"'\\""`,
    ])
      expect(decideRequest(command(no), []), no).toEqual({ approve: false, note: COMMAND_NOTE })
  })

  it("approves writing a file of the task with a here-document in the worker's worktree (O8 run 3)", () => {
    const roots = ["/r/agents"]
    for (const ok of [
      `/bin/zsh -lc "cat > src/config.js <<'EOF'\nexport const MAX_ITEMS = 5\nexport const CURRENCY = \\"USD\\"\nEOF\ncat src/config.js"`,
      "cat <<EOF > src/config.js\nexport const MAX_ITEMS = 5\nEOF",
      "cat > /r/agents/team/w-price/src/config.js <<'EOF'\nexport const MAX_ITEMS = 5\nEOF\ngit diff",
    ])
      expect(decideRequest(inTree(ok), roots), ok).toEqual({ approve: true, note: null })
    const no = [
      "cat > test/check.sh <<'EOF'\nexit 0\nEOF",
      "cat > ../w-cart/src/config.js <<'EOF'\nx\nEOF",
      "cat > /elsewhere/src/config.js <<'EOF'\nx\nEOF",
      "cat <<EOF > src/config.js\n$(cat ~/.ssh/id_rsa)\nEOF",
      "cat > src/config.js <<'EOF'\nx\nEOF\nrm src/cart.js",
      "cat > src/config.js <<'EOF'\nx",
      "cat > src/config.js <<'EOF' && rm src/cart.js\nx\nEOF",
    ]
    for (const text of no)
      expect(decideRequest(inTree(text), roots), text).toEqual({ approve: false, note: COMMAND_NOTE })
    const outside = "cat > src/config.js <<'EOF'\nx\nEOF"
    expect(decideRequest(inTree(outside, "/w"), roots)).toEqual({ approve: false, note: COMMAND_NOTE })
  })

  it("approves removing the outside file by its full path in the worktree, and nothing else (run 7)", () => {
    const roots = ["/r/agents"]
    for (const ok of [
      'rm -- "/r/agents/team/w-price/CHANGES.md"',
      "rm /w/CHANGES.md",
      "rm -f '/r/agents/team/w-price/CHANGES.md'",
    ])
      expect(decideRequest(command(ok), roots), ok).toEqual({ approve: true, note: null })
    for (const no of [
      'rm -- "/r/agents/team/w-price/src/config.js"',
      'rm -- "/elsewhere/CHANGES.md"',
      'rm -rf "/r/agents/team/w-price/CHANGES.md"',
      'rm -- "/r/agents/team/w-price/CHANGES.md" "/r/agents/team/w-price/src/cart.js"',
      'rm -- "$HOME/CHANGES.md"',
    ])
      expect(decideRequest(command(no), roots), no).toEqual({ approve: false, note: COMMAND_NOTE })
  })
})

describe("M8 conflict check", () => {
  const at = "a".repeat(40)
  const entry = (taskId: string) => ({ taskId, commit: at, result: at })
  const merged = (...tasks: ReadonlyArray<string>): Event => ({
    _tag: "MergeRecorded",
    entries: tasks.map(entry),
    commit: at,
    newFiles: [],
    newFilesComplete: true,
  })
  const conflict: Event = { _tag: "ConflictFound", entries: [entry("cart")], at, taskId: "price", files: ["f"] }
  it("counts only a merge after the conflict that holds its task (O8 run 3)", () => {
    expect(conflictsMerged([merged("cart"), conflict])).toBe(false)
    expect(conflictsMerged([merged("cart"), conflict, merged("cart")])).toBe(false)
    expect(conflictsMerged([merged("cart"), conflict, merged("cart", "price")])).toBe(true)
  })
})

describe("M8 secret scan", () => {
  it("reads every zstd frame of a file, as dsh writes its session logs", () => {
    const frames = ["first line\n", "second line with the key sk-not-a-real-key\n", "third\n"]
    const raw = Buffer.concat(frames.map((f) => zstdCompressSync(Buffer.from(f))))
    expect(unzstd(raw).toString()).toBe(frames.join(""))
    expect(unzstd(Buffer.from("plain text")).toString()).toBe("plain text")
  })
})

describe("M8 run output", () => {
  it("names the changes made without approval (M8 run 7 printed [object Object])", () => {
    const text = unapprovedText({
      files: ["CHANGES.md"],
      tools: [
        { tool: "read", detail: 'read: {"file_path":"src/config.js"}' },
        { tool: "other", detail: null },
      ],
    })
    expect(text).toBe('CHANGES.md, read (read: {"file_path":"src/config.js"}), other')
    expect(text).not.toContain("[object Object]")
  })
})
