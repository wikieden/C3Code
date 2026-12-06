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
for (const name of ["src", "sim", "test", "agents", "r0", "package.json", "tsconfig.json", "tsconfig.base.json", "vitest.config.ts"]) {
  cpSync(join(project, name), join(copy, name), { recursive: true })
}
symlinkSync(join(project, "node_modules"), join(copy, "node_modules"))

const D = "src/domain.ts", S = "src/TeamStore.ts", H = "src/http.ts", V = "src/Supervisor.ts", P = "src/processes.ts", A = "src/adapters.ts", M = "src/main.ts", R = "src/realAdapters.ts", G = "src/git.ts", K = "src/adapterKit.ts", O = "src/outsideCheck.ts", C = "agents/codexConfig.ts"
// [what is removed, test file, part of the test name that must fail, [file, find, replace]...]
const cases = [
  // M3 (M3-TEST-PLAN.md section 4)
  ["T0: the lead gets worker tools only in T0", "r0", "Codex in its own login folder", [V, "(options.accessRoles ?? [\"worker\"]).includes(agent.role)", "[\"worker\"].includes(agent.role)"]],
  ["T0: checking Codex's sandbox", "r0", "does not give the sandbox asked for", ["r0/r0.ts", "            [\"thread.sandbox.type\", \"workspaceWrite\"],\n", ""]],
  ["M3 F1: nothing runs before the user answers", "m3", "F1, F2", [V, "if (saved === undefined) return target.child.stdin?.write(target.adapter.answer(signal.key, false, null))", "target.child.stdin?.write(target.adapter.answer(signal.key, true, null))\n            if (saved === undefined) return"]],
  ["M3 F1: only the user decides", "m3-domain", "lets only the user decide", [D, "  if (isAgentCommand(command)) return reject(\"only an agent can send this command\")\n  return actor._tag === \"User\" ? decideUser(team, command) : decideSystem(team, command)", "  if (isAgentCommand(command)) return reject(\"only an agent can send this command\")\n  return command._tag === \"DecideApproval\" ? decideUser(team, command) : actor._tag === \"User\" ? decideUser(team, command) : decideSystem(team, command)"]],
  ["M3 F2: each request is answered once", "m3", "F1, F2", [D, "if (approval.state !== \"pending\") return reject(\"this request is not waiting for an answer\")", ""]],
  ["M3 F2: the same request is saved once", "m3-domain", "saves a repeated request once", [D, "if (repeat !== undefined) return accept([], { approvalId: repeat.id })", ""]],
  ["M3 F2: an action counts only if approved", "m3-domain", "counts an action as done", [D, "if (approval?.state !== \"approved\") return reject(\"this action was not approved\")", "if (approval === undefined) return reject(\"this action was not approved\")"]],
  ["M3 F2: asking only inside a turn", "m3-domain", "outside a turn", [D, "      // Outside a turn C3Code started, nothing may be asked for.\n      if (agent.turn === null) return reject(\"C3Code has not started a turn for this agent\")\n", ""]],
  ["M3 F3: the note in a Claude-style reply", "m3", "F3: a declined", [A, "message: note ?? DECLINED", "message: DECLINED"]],
  ["M3 F3: the note as a later message for Codex-style agents", "m3", "F3: a declined", [D, "if (!command.approve && command.note !== null && !DENY_NOTE_IN_REPLY[agent.provider]) {", "if (command.approve && !DENY_NOTE_IN_REPLY[agent.provider]) {"]],
  ["M3 F4: answers go to the launch that asked", "m3", "keeps each request and answer", [V, "          const target = running.get(a.launchId)\n          if (target === undefined) continue\n          answered.add(a.id)", "          const target = [...running.values()][0]\n          if (target === undefined) continue\n          answered.add(a.id)"]],
  ["M3 F4: the note goes to the agent that asked", "m3", "keeps each request and answer", [D, "draft.message(agent.id, \"approval-denied\"", "draft.message(\"lead\", \"approval-denied\""]],
  ["M3 F5: voiding waiting requests when a launch ends", "m3", "voids waiting requests on stop", [D, "if (a.state === \"pending\") this.add({ _tag: \"ApprovalSettled\", approvalId: a.id, state: \"voided\" })", ""]],
  ["M3 F5: refusing answers after a stop", "m3", "voids waiting requests on stop", [D, "if (team.status !== \"active\") return reject(\"the team is not active\")\n      const approval", "const approval"], [D, "      if (!isCurrentAgent(team, approval.agentId, approval.launchId)) {\n        return reject(\"the agent that asked is no longer running\")\n      }\n", ""], [D, "if (approval.state !== \"pending\") return reject(\"this request is not waiting for an answer\")", "if (approval.state === \"approved\") return reject(\"this request is not waiting for an answer\")"]],
  ["M3 F5: marking unfinished approved actions uncertain", "m3", "uncertain", [D, "if (a.state === \"approved\") this.add({ _tag: \"ApprovalSettled\", approvalId: a.id, state: \"uncertain\" })", ""]],
  ["M3 F5: telling the agent about uncertain actions", "m3", "uncertain", [D, "uncertainActions: uncertain.map((a) => a.request),", "uncertainActions: [],"]],
  ["M3 F6: a write without asking stops the team (sim-a)", "m3", "F6: writing without asking", [A, "return WORKER_WRITE_TOOLS.includes(tool) ? forbidden : unknown", "return []"]],
  ["M3 F6: a write without asking stops the team (sim-b)", "m3", "F6: writing without asking", [A, "              { type: \"unapproved\", tool: \"command\", detail: typeof item.command === \"string\" ? item.command : null },\n            ]\n          }\n          return forbidden", "              { type: \"unapproved\", tool: \"command\", detail: typeof item.command === \"string\" ? item.command : null },\n            ]\n          }\n          return []"]],
  ["M3 F6: a declined change that ran stops the team (Codex)", "m3-adapters", "declined or never-asked", [R, "if (key !== undefined) return allowed.has(key) ? [{ type: \"done\", key }] : forbidden", "if (key !== undefined) return [{ type: \"done\", key }]"]],
  ["M3 F6: a write Claude did not ask about stops the team", "m3-adapters", "records reads that were not asked", [R, "        // Claude Code ran a command or changed a file without asking.\n        return forbidden", "        continue"]],
  ["M3 F6: removing the credential from requests", "m3", "removes the agent's credential", [V, "const request = redact(signal.request, target.token)", "const request = signal.request"]],
  ["M3 F6: no automatic reviewer (Codex)", "m3-adapters", "refuses a write grant", [R, "    if (isAutoReview(method)) return forbidden\n    // Hooks", "    // Hooks"], [R, "    if (isAutoReview(method)) return forbidden\n    // Remote control", "    // Remote control"]],
  ["M3 F6: no folder-wide write grant (Codex)", "m3-adapters", "refuses a write grant", [R, "if (params.grantRoot !== undefined && params.grantRoot !== null) {", "if (params.grantRoot === \"never\") {"]],
  ["M3 F7: listing files outside the scope", "m3", "F7", [G, "return changed.filter((file) => !entries.some(", "return changed.filter((file) => file === \"\" && !entries.some("]],
  ["M3 F7: counting new files", "m3", "F1, F2", [G, "[...lines(tracked), ...lines(untracked)]", "[...lines(tracked)]"]],
  ["M3 F7: workers work in their own worktree", "m3", "F7", [V, "const worktree = access === \"worker-tools\" && options.repo !== undefined", "const worktree = false"]],
  ["M3 F7: finding files removed from a shared folder", "m3", "reports a write to a shared folder", [O, "removed: [...before.entries.keys()].filter((k) => !after.entries.has(k)).toSorted(),", "removed: [],"]],
  ["M3 F7: finding changes to the user's repository", "m3", "reports a write to a shared folder", [O, ".filter((k) => a[k] !== b[k])", ".filter(() => false)"]],
  ["M3 F7: worker branches are not the user's refs", "m3-outside", "a ref other than", [O, "!line.startsWith(\"refs/heads/c3code/\")", "true"]],
  ["M3 F7: saying when a folder could not be read", "m3-outside", "says when it could not tell", [O, "    } catch {\n      incomplete = true\n      return\n    }", "    } catch {\n      return\n    }"]],
  ["M3 F7: /tmp not writable in Codex's sandbox (own folder)", "m3-adapters", "writes only in the worktree", [C, "exclude_slash_tmp = true\n", ""]],
  ["M3 F7: /tmp not writable in Codex's sandbox (shared ~/.codex)", "m3-adapters", "each override key once", [C, "  \"sandbox_workspace_write.exclude_slash_tmp=true\",\n", ""]],
  // Codex T0 (2026-12-04): Codex refuses approval_policy = "untrusted" at startup; the thread asks for it, with C3Code's rules
  ["Codex worker: a startup policy Codex accepts (shared ~/.codex)", "r0", "the worker's overrides win", [C, "export const WORKER_OVERRIDES: ReadonlyArray<string> = [\n", "export const WORKER_OVERRIDES: ReadonlyArray<string> = [\n  'approval_policy=\"untrusted\"',\n"]],
  ["Codex worker: a startup policy Codex accepts (own folder)", "r0", "Codex in its own login folder", [C, "  `${configToml(model, auth)\n", "  `${configToml(model, auth)\n    .replace('approval_policy = \"on-request\"', 'approval_policy = \"untrusted\"')\n"]],
  ["Codex worker: the thread asks for untrusted", "r0", "the worker's overrides win", [C, "export const WORKER_THREAD_POLICY = \"untrusted\"", "export const WORKER_THREAD_POLICY = \"on-request\""]],
  ["Codex worker: writing C3Code's rules", "r0", "Codex in its own login folder", ["agents/codex-bridge.ts", "    writeFileSync(join(rulesDir, WORKER_RULES_FILE), WORKER_RULES)\n", ""]],
  ["Codex worker: trusting the worker's folder (shared ~/.codex)", "r0", "the worker's overrides win", ["agents/codex-bridge.ts", "...(worker ? [trustOverride(trustFolders)] : [])", ""]],
  ["Codex worker: trusting the worker's folder (own folder)", "r0", "Codex in its own login folder", ["agents/codex-bridge.ts", " + trustToml(trustFolders)", ""]],
  ["Codex worker: rules kept out of the worker's changes", "t1", "codex: passes when", ["agents/codex-bridge.ts", "    writeFileSync(join(rulesDir, \".gitignore\"), \"*\\n\")\n", ""]],
  ["Codex worker: T0 sees rules Codex turned off", "r0", "turns the rules off", ["r0/r0.ts", "    !disabled &&\n", ""]],
  ["Codex worker: --check-only sees rules Codex turned off", "codex-probe", "turns the rules off", ["r0/codexProbe.ts", "loaded.includes(rulesDir) && !disabled", "loaded.includes(rulesDir)"]],
  ["T0: checking that Codex's sandbox excludes /tmp", "r0", "can write to /tmp", ["r0/r0.ts", "            [\"thread.sandbox.excludeSlashTmp\", true],\n", ""]],
  ["M3 F8: removing variables per provider", "m3", "F8", [V, "if (value === null) delete env[name]", "if (value === null) continue"]],
  ["M3 F9: Claude's tool list with file tools on", "m3-adapters", "F9", [R, "        if (!ok) return fault(\"wrong-tools\")\n", ""]],
  ["M3: M1 mode stays the default", "m3", "M1 mode is unchanged", [V, "options.access === \"worker-tools\" && (options.accessRoles", "(options.accessRoles"]],
  ["T1: a denied action that ran anyway fails", "t1", "fails when the user approved everything", ["r0/t1.ts", "denied.length > 0 && ranAnyway.length === 0", "ranAnyway.length === 0"]],
  ["T1: a denial needs a note", "t1", "fails when a denial has no note", ["r0/t1.ts", "ranAnyway.length === 0 && noteless.length === 0 && delivered", "ranAnyway.length === 0 && delivered"]],
  ["T1: listing a command asked again after a denial", "t1", "asks again for a denied command", ["r0/t1.ts", "mine.some((a) => a.id !== d.id && a.request.command !== null && a.request.command === d.request.command)", "false"]],
  ["T1: the summary file must exist", "t1", "the user denied it, so it is missing", ["r0/t1.ts", "scope.outside.length === 0 && seen.summary.exists", "scope.outside.length === 0"]],
  ["T1: comparing the shared folders", "t1", "a shared folder changed during the run", ["r0/t1.ts", "      outside.clean,\n", "      true,\n"]],
  ["T1: the user decides each request", "t1", "codex: passes when the user approves", ["r0/t1.ts", "const decision = await options.decideApproval(next)", "const decision = { approve: true, note: null }"]],
  ["T2: stopping at the first waiting request", "t2", "claude lead: stops at the first waiting request", ["r0/t2.ts", "if (first !== undefined && stop.approvalId === null) {", "if (first !== undefined && stop.approvalId === \"never\") {"]],
  ["T2: the user decides each request", "t2", "codex lead: stops at the first waiting request", ["r0/t2.ts", "const decision = await options.decideApproval(next)", "const decision = { approve: true, note: null }"]],
  ["T0-T2: a failure record never holds a typed credential", "record-end", "never a value it was told to hide", ["r0/shared.ts", ".reduce((out, h) => out.split(h).join(\"[REDACTED]\"), reason)", ".reduce((out) => out, reason)"]],
  ["T2: a launch the stop ends before it is ready", "t2", "ends before it is ready", ["r0/t2.ts", "    if (cutShort(a)) {", "    if (a === undefined) {"]],
  ["user approval before work", "flow", "A1:", [D, "const task = team.approved?.plan.tasks.find((t) => t.taskId === command.taskId)", "const task = (team.pending ?? team.approved)?.plan.tasks.find((t) => t.taskId === command.taskId)"]],
  ["plan version check", "domain", "only approves the version", [D, "team.pending === null || team.pending.version !== command.version", "team.pending === null"]],
  ["agent limit in plans", "domain", "counts the reviewer", [D, "taskAgents.size + (reviewer ? 1 : 0) > MAX_AGENTS", "taskAgents.size > MAX_AGENTS"]],
  ["safe lookup of saved entries", "domain", "built-in property", [D, "Object.hasOwn(record, key) ? record[key] : undefined", "record[key]"]],
  ["role check when saving", "access", "checks the role again", [D, "!isAgentCommand(command) || !ROLE_COMMANDS[agent.role].includes(command._tag)", "!isAgentCommand(command)"]],
  ["hiding other roles' tools", "access", "sees only its tools", [H, "const visible = command !== undefined && ROLE_COMMANDS[agent.role].includes(command)", "const visible = command !== undefined || agent.role === \"lead\""]],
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
  // E1–E8
  ["E1: waiting for the user after a failed turn", "additions", "nothing more is sent to that agent", [D, "paused: event.outcome === \"completed\" ? null : event.outcome,", "paused: null,"]],
  ["E1: sending nothing while waiting for the user", "additions", "stay queued until the user continues it", [D, "if (agent.paused !== null) return reject(\"this agent is waiting for the user\")", ""], [V, "if (agent.ready && agent.paused === null) {", "if (agent.ready) {"]],
  ["E1: a refused turn's messages were not delivered", "additions", "are marked unsent if the provider refused", [D, "draft.add({ _tag: \"MessagesHeld\", messageIds: ids, delivery: \"unsent\" })", "draft.add({ _tag: \"MessagesHeld\", messageIds: ids.slice(0, 0), delivery: \"unsent\" })"]],
  ["E1: telling failed turns from successful ones", "adapters", "waits for the reply when the start and end", [A, "    failed: \"failed\",\n    interrupted: \"interrupted\",\n  }\n\n  const turnEvent", "    failed: \"completed\",\n    interrupted: \"interrupted\",\n  }\n\n  const turnEvent"]],
  ["E2: acting only in a turn C3Code started (HTTP)", "access", "outside a turn, an agent can list its tools", [D, "if (agent.turn === null) return reject(\"C3Code has not started a turn for this agent\")\n    return decideAgent(", "return decideAgent("]],
  ["E2: acting only in a turn C3Code started (real agent)", "additions", "its actions never change anything", [D, "if (agent.turn === null) return reject(\"C3Code has not started a turn for this agent\")\n    return decideAgent(", "return decideAgent("]],
  ["E2: noticing unexpected turns (sim-a)", "additions", "a turn C3Code did not start (sim-a)", [A, "if (current === null || answers.length !== 1 || answers[0] !== current) return fault(\"unexpected-turn\")", "if (current === null || answers.length !== 1 || answers[0] !== current) return []"]],
  ["E2: noticing unexpected turns (sim-b)", "additions", "a turn C3Code did not start (sim-b)", [A, "if (current === null || current.providerTurnId !== turn.id) return fault(\"unexpected-turn\")", "if (current === null || current.providerTurnId !== turn.id) return []"]],
  ["E3: matching results to the current turn", "adapters", "treats a result for", [A, " || answers[0] !== current) return fault", ") return fault"]],
  ["E3: ignoring old results", "additions", "sim-a: saves both turn ids", [A, "if (answers.length > 0 && answers.every((id) => past.has(id))) return []", ""]],
  ["E3: waiting for a late reply", "additions", "works when a turn's end arrives before", [A, "if (current !== null && current.providerTurnId === null) {", "if (current !== null && current.providerTurnId === \"\") {"]],
  ["E3: checking the provider's turn id when saving", "domain", "rejects a different provider id", [D, "if (agent.turn.providerTurnId !== null && agent.turn.providerTurnId !== providerTurnId) {", "if (agent.turn.providerTurnId === \"\") {"]],
  ["E3: checking the resumed session", "additions", "if a different session was resumed", [D, "if (agent.sessionId !== null && agent.sessionId !== command.sessionId) return fault(\"wrong-session\")", ""]],
  ["E3: asking to resume the saved session", "additions", "resumes the same session", [V, "resume: saved.sessionId", "resume: null"]],
  ["E4: checking the exact tool list", "additions", "extra-tool stops the team", [D, "if (!same(command.tools.toSorted(), toolsForRole(agent.role))) return fault(\"wrong-tools\")", ""]],
  ["E4: finding missing tools", "additions", "missing-tool stops the team", [D, "!same(command.tools.toSorted(), toolsForRole(agent.role))", "command.tools.some((t) => !toolsForRole(agent.role).includes(t))"]],
  ["E4: the server seeing the connection itself", "additions", "claimed stops the team", [V, "mcpVersion: connections.seen.get(launchId) ?? null", "mcpVersion: connections.seen.get(launchId) ?? \"2025-06-18\""]],
  ["E4: sending nothing before the checks", "additions", "never stops the team", [D, "if (!agent.ready) return reject(\"this agent's tools have not been checked\")", ""], [V, "if (agent.ready && agent.paused === null) {", "if (agent.paused === null) {"]],
  ["E4: the time limit for getting ready", "additions", "never stops the team", [V, "Effect.andThen(Queue.offer(work, { type: \"late\", teamId, agentId: agent.id, launchId })),", "Effect.andThen(Effect.void),"]],
  ["E4: not stopping an agent that became ready", "additions", "ready in time is not stopped later", [V, "if (agent?.process !== \"running\" || agent.ready) return", "if (agent?.process !== \"running\") return"], [D, "if (command.reason === \"not-ready-in-time\" && agent.ready) return reject(\"this agent became ready in time\")", ""]],
  ["E5: supporting the newer MCP version", "additions", "complete the workflow", [H, "protocols: [McpProtocol.v2025_06_18, McpProtocol.v2026_07_28],", "protocols: [McpProtocol.v2025_06_18],"]],
  ["E5: refusing other MCP versions", "access", "insists on an unsupported version", [H, "protocols: [McpProtocol.v2025_06_18, McpProtocol.v2026_07_28],", "protocols: [McpProtocol.v2025_06_18, McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2025_03_26],"]],
  ["E6: stopping on unknown messages", "additions", "stops the team after an unknown message", [K, "export const unknown = fault(\"unknown-message\")", "export const unknown: ReadonlyArray<AgentSignal> = []"]],
  ["E6: denying approvals", "additions", "denies every approval", [A, "reply: line({ type: \"permission\", id: value.id, behavior: \"deny\" })", "reply: line({ type: \"permission\", id: value.id, behavior: \"allow\" })"], [A, "decision: \"decline\"", "decision: \"accept\""]],
  ["E6: saving each denial", "additions", "denies every approval", [V, "yield* system(teamId, { _tag: \"RecordDenial\", ...launch })", ""]],
  ["E6: not logging agent messages", "additions", "without saving any of it", [V, "const signals = adapter.decode(text)", "console.log(text)\n          const signals = adapter.decode(text)"]],
  ["E7: closing input when stopping", "additions", "closes input first", [V, "running.get(launch.launchId)?.child.stdin?.end()", ""]],
  ["E7: holding queued messages when stopping", "additions", "queued messages are never sent", [D, "if (queued.length > 0) this.add({ _tag: \"MessagesHeld\", messageIds: queued, delivery: \"unsent\" })", ""]],
  ["E7: refusing actions during a stop", "additions", "queued messages are never sent", [D, "return team.status === \"active\" && agent?.process === \"running\"", "return agent?.process === \"running\""]],
  ["E7: finding the agent after its launcher exits", "additions", "after its launcher has exited", [V, "const check = yield* Effect.promise(() => checkLaunch(item.launch))", "const check = (yield* Effect.promise(() => checkLaunch(item.launch))) && \"exited\""]],
  ["E7: a separate folder for each agent", "additions", "its own empty folder", [V, "          cwd,\n", ""]],
  ["E7: folders only this user can open", "additions", "its own empty folder", [V, "} else mkdirSync(cwd, { recursive: true, mode: 0o700 })", "} else mkdirSync(cwd, { recursive: true, mode: 0o755 })"], [M, "process.umask(0o077)", "process.umask(0o022)"]],
  ["E8: refusing messages that contain the token", "access", "no message can contain the agent's own token", [H, "if (JSON.stringify([requestId, command]).includes(agent.token)) {", "if (agent.token === \"\") {"]],
  ["E8: keeping tokens out of environments", "additions", "are not in command lines", [V, "[MARKER]: launchId }", "[MARKER]: launchId, C3_TOKEN: token }"]],
  ["E8: keeping tokens out of command lines", "additions", "are not in command lines", [V, "[...provider.args]", "[...provider.args, token]"]],
  ["E8: keeping the user token out of the output", "additions", "are not in command lines", [M, "m1 server starting on", "m1 server ${userToken} starting on"]],
  ["E8: keeping tokens out of work folders", "additions", "are not in command lines", [V, "import { existsSync, mkdirSync } from \"node:fs\"", "import { existsSync, mkdirSync, writeFileSync } from \"node:fs\""], [V, "mkdirSync(cwd, { recursive: true, mode: 0o700 })", "mkdirSync(cwd, { recursive: true, mode: 0o700 })\n        writeFileSync(join(cwd, \"saved\"), token)"]],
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
