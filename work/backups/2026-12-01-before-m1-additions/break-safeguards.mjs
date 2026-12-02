/**
 * Breaks one safeguard at a time in a copy of the project. Each change must make
 * the named test fail. The real project is never edited.
 * Usage: node break-safeguards.mjs <project>
 */
import { spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const project = resolve(process.argv[2])
const copy = mkdtempSync(join(tmpdir(), "m1-break-"))
for (const name of ["src", "sim", "test", "package.json", "tsconfig.json", "tsconfig.base.json", "vitest.config.ts"]) {
  cpSync(join(project, name), join(copy, name), { recursive: true })
}
symlinkSync(join(project, "node_modules"), join(copy, "node_modules"))

const D = "src/domain.ts", S = "src/TeamStore.ts", H = "src/http.ts", V = "src/Supervisor.ts", P = "src/processes.ts"
// [what is removed, test file, part of the test name that must fail, [file, find, replace]...]
const cases = [
  ["user approval before work", "flow", "A1:", [D, "const task = team.approved?.plan.tasks.find((t) => t.taskId === command.taskId)", "const task = (team.pending ?? team.approved)?.plan.tasks.find((t) => t.taskId === command.taskId)"]],
  ["plan version check", "domain", "only approves the version", [D, "team.pending === null || team.pending.version !== command.version", "team.pending === null"]],
  ["agent limit in plans", "domain", "counts the reviewer", [D, "taskAgents.size + (reviewer ? 1 : 0) > MAX_AGENTS", "taskAgents.size > MAX_AGENTS"]],
  ["safe lookup of saved entries", "domain", "built-in property", [D, "Object.hasOwn(record, key) ? record[key] : undefined", "record[key]"]],
  ["role check when saving", "access", "checks the role again", [D, "!isAgentCommand(command) || !ROLE_COMMANDS[agent.role].includes(command._tag)", "!isAgentCommand(command)"]],
  ["hiding other roles' tools", "access", "sees only its tools", [H, "return command !== undefined && ROLE_COMMANDS[agent.role].includes(command)", "return command !== undefined || agent.role === \"lead\""]],
  ["only the user answers escalated questions", "access", "C4:", [D, "if (question.status !== \"lead\") return reject(\"this question is not waiting for the lead\")\n      draft.add({ _tag: \"QuestionAnswered\"", "draft.add({ _tag: \"QuestionAnswered\""]],
  ["answers go to the agent that asked", "flow", "B4:", [D, "draft.message(question.agentId, \"answer\", body)", "draft.message(\"w-api\", \"answer\", body)"]],
  ["current-launch check at login", "access", "old tokens stop working", [S, "return isCurrentAgent(team, row.agent_id, row.launch_id)\n", "return row.launch_id !== \"\"\n"]],
  ["current-launch check when saving", "access", "ended after login", [S, "if (actor._tag === \"Agent\" && !isCurrentAgent(team, actor.agentId, actor.launchId))", "if (actor._tag === \"Nobody\")"]],
  ["user login", "access", "do not work for each other", [H, "return token !== null && timingSafeEqual(digest(token), expected)", "return token !== null || expected.length === 0"]],
  ["Origin check", "access", "requests from web pages", [H, " && origin === undefined", ""]],
  ["Host check", "access", "requests from web pages", [H, "(host === `127.0.0.1:${port}` || host === `localhost:${port}`)", "(host !== undefined)"]],
  ["saving only token hashes", "access", "only token hashes", [S, "createHash(\"sha256\").update(token).digest(\"hex\")", "token"]],
  ["rejecting a reused request id", "access", "runs a request once", [S, "if (receipt.command_hash !== hash)", "if (receipt.command_hash === \"\")"]],
  ["request receipts", "flow", "D1:", [S, "if (receipt !== undefined) {", "if (receipt !== undefined && receipt.result === \"\") {"]],
  ["one agent per task", "access", "runs a request once", [D, "if (own(team.agents, agentId) !== undefined) return accept([], { agentId })", ""]],
  ["one turn at a time", "flow", "B3:", [D, "if (agent.turn !== null) return reject(\"this agent is still working\")", ""], [V, "agent.turn === null && launch !== null", "launch !== null"]],
  ["holding messages for ended agents", "domain", "holds messages for an agent", [D, "delivery: held ? \"unsent\" : \"queued\"", "delivery: held ? \"queued\" : \"queued\""]],
  ["never resending an uncertain message", "restart", "never sent again automatically", [D, "messageIds: sending, delivery: \"unknown\"", "messageIds: sending, delivery: \"unsent\""]],
  ["no automatic start after a restart", "restart", "requested: nothing was started", [D, "if (!team.exists || team.status === \"stopped\" || team.status === \"interrupted\") return accept([])", "if (team.exists || !team.exists) return accept([])"], [V, "      // First, mark everything", "      for (const id of yield* Effect.orDie(store.teamIds)) yield* Queue.offer(work, { type: \"changed\", teamId: id })\n      // First, mark everything"]],
  ["a missing PID stays unknown after a restart", "restart", "before-spawn:", [V, " || launch.pid === null) continue", ") continue"]],
  ["continuing only after exit is confirmed", "processes", "cannot continue", [D, "if (agents.some((a) => a.process === \"unknown\" || a.process === \"starting\")) {", "if (agents.length === 0) {"]],
  ["confirming exit before showing stopped", "processes", "if processes cannot be listed", [V, "confirmed: check === \"exited\"", "confirmed: check !== \"alive\""]],
  ["checking for children after an agent exits", "processes", "leaves a child running", [V, "const check = yield* Effect.promise(() => checkLaunch(item.launch))", "const check = (yield* Effect.promise(() => checkLaunch(item.launch))) && \"exited\""]],
  ["forcing a stop when the signal is ignored", "processes", "ignores the stop signal", [P, "    force = true\n", ""]],
  ["finding children outside the group", "processes", "child in a new process group", [P, "const marked = list.filter((p) => p.marker === launch.launchId)", "const marked: Array<Proc> = []"], [P, "for (let added = true; added;)", "for (let added = false; added;)"]],
  ["start-time check before stopping", "processes", "does not stop a different process", [P, "samePid?.start === launch.startTime ? samePid : undefined", "samePid"]],
]

const run = (file, name) => {
  const out = join(copy, "result.json")
  rmSync(out, { force: true })
  const args = ["vitest/vitest.mjs", "run", `test/${file}.test.ts`, "--reporter=json", `--outputFile=${out}`]
  if (name !== null) args.push("-t", name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  args[0] = join(copy, "node_modules", args[0])
  spawnSync(process.execPath, args, { cwd: copy, stdio: "ignore", timeout: 170_000 })
  try {
    const tests = JSON.parse(readFileSync(out, "utf8")).testResults.flatMap((f) => f.assertionResults)
    const ran = tests.filter((t) => t.status === "passed" || t.status === "failed")
    return { ran: ran.length, failed: ran.filter((t) => t.status === "failed"), message: "" }
  } catch (error) {
    return { ran: 0, failed: [], message: String(error) }
  }
}

let problems = 0
const only = process.argv[3]
try {
  for (const [what, file, name, ...edits] of cases) {
    if (only !== undefined && !what.includes(only)) continue
    // The test must pass first. Otherwise a failure would prove nothing.
    const before = run(file, name)
    const originals = new Map()
    let missing = ""
    for (const [path, find, replace] of edits) {
      const full = join(copy, path)
      const text = readFileSync(full, "utf8")
      if (!originals.has(full)) originals.set(full, text)
      if (text.split(find).length !== 2) missing = `${path}: expected exactly one match for: ${find.slice(0, 60)}`
      writeFileSync(full, text.replace(find, () => replace))
    }
    const after = missing === "" ? run(file, name) : null
    for (const [full, text] of originals) writeFileSync(full, text)
    const ok = before.ran > 0 && before.failed.length === 0 && after !== null && after.failed.length > 0
    if (!ok) problems += 1
    const why = after?.failed[0]?.failureMessages?.[0]?.split("\n")[0]?.slice(0, 110) ?? ""
    console.log(`${ok ? "CAUGHT" : "MISSED"}  ${what}  [${file}: ${name}]  ${ok ? why : missing || JSON.stringify({ before, after }).slice(0, 300)}`)
  }
} finally {
  rmSync(copy, { recursive: true, force: true })
}
console.log(problems === 0 ? "ALL CAUGHT" : `${problems} NOT CAUGHT`)
process.exit(problems === 0 ? 0 : 1)
