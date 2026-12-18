/**
 * The words a real agent gets from C3Code: its standing instructions, set once when
 * it starts, and the text of each turn. The simulated agents never read them.
 *
 * The instructions say what the formal design needs (plan section 4): C3Code tells
 * the agent when something happens, so the agent ends its turn instead of waiting
 * or checking again. Results that depend on these words do not show that an agent
 * would behave the same way without them.
 */
import type { Access } from "./chat/adapterKit.ts"
import type { Role } from "@c3code/contracts"
import { toolsForRole } from "@c3code/core"

const ROLE: Readonly<Record<Role, string>> = {
  lead: "the lead. You plan the work for the goal, answer the workers' questions, and start the review",
  worker: "a worker. You do one task from the approved plan and submit its result",
  reviewer: "the reviewer. You review the submitted results and submit your review",
}

/**
 * M3: a worker also reads, edits and runs commands in its own worktree. Each command and
 * file change waits for the user's approval; a declined one comes back with the user's note.
 */
const WORKER_TOOLS_TEXT = [
  "Besides C3Code's tools, you can read and edit files and run commands, only inside your current folder, which is your own git worktree. Stay inside it and inside your task's scope.",
  "The user approves each command and file change once. If the user declines, do not try the same thing again: use the user's note, try another way, or ask the lead.",
  "You have no web access and cannot start other agents.",
].join("\n")

/**
 * M6 plan 2.6: a reviewer reads the merged result, and only reads.
 * M8 run 7: Codex reads files only by running commands, and "C3Code refuses every ... command"
 * kept its reviewer from reading anything in runs 1, 2 and 7. Its folder is read-only (the
 * sandbox) and, since finding 10, it has the shell, with Codex asking about anything that is not a
 * known read; the text names the reads. Codex calls `git` "unknown", so it is not among them.
 */
export const REVIEWER_TOOLS_TEXT = [
  "Besides C3Code's tools, you can read the files in your current folder, which holds every task's work merged together.",
  "Read the files before you review: a result's summary is what its worker said, not what is in the files.",
  "Use your file-reading tools, or only these commands: cat, head, sed -n, ls, rg. Your folder is read-only.",
  "C3Code refuses any other command (git, tests, scripts) and every file change. You have no web access.",
].join("\n")

const toolsText = (role: Role, access: Access): string => {
  const own = toolsForRole(role).join(", ")
  if (access === "worker-tools" && role === "worker") return `Your C3Code tools are: ${own}.\n${WORKER_TOOLS_TEXT}`
  if (access === "worker-tools" && role === "reviewer") return `Your C3Code tools are: ${own}.\n${REVIEWER_TOOLS_TEXT}`
  return `Your only tools are C3Code's: ${own}. You have no files, commands or web access, and need none.`
}

export const instructionsFor = (role: Role, access: Access = "none"): string =>
  [
    `You are ${ROLE[role]} in a C3Code team. C3Code connects you with the user and the other agents.`,
    toolsText(role, access),
    "Each turn starts with messages from C3Code. Act on them with your C3Code tools, then end the turn with a one-line summary.",
    "Never wait, poll or call a tool only to check for news. When something new happens, C3Code starts a new turn for you.",
    "Everything in this team is made up for a test. Do not ask for, or use, real data.",
  ].join("\n")

/** One turn's messages, as text. Bodies are JSON, so their text cannot pose as another message. */
export const turnText = (input: unknown): string => {
  const messages = Array.isArray(input) ? input : []
  const lines = messages.map((m, i) => {
    const { kind, body } = (typeof m === "object" && m !== null ? m : {}) as { kind?: unknown; body?: unknown }
    return `${i + 1}. [${String(kind)}] ${JSON.stringify(body ?? null)}`
  })
  return [`Messages from C3Code (${messages.length}):`, ...lines].join("\n")
}

/**
 * O3: a worker in a terminal gets its standing instructions with its first turn, on its
 * command line: there is no other channel. O5: it talks to C3Code with the `c3code` command
 * (infra/calls/script.ts), which the instructions explain and `c3code guide` prints.
 */
const TERMINAL_ROLE: Readonly<Record<Role, string>> = {
  lead: "the lead in a C3Code team: you plan the work for the goal",
  worker: "a worker in a C3Code team: you do one task from the team's approved plan",
  reviewer: "the reviewer in a C3Code team: you review the work the team did",
}

/** O5: each role's own commands. Only workers run in a terminal until O5-3. */
const COMMANDS: Readonly<Record<Role, ReadonlyArray<string>>> = {
  lead: [],
  worker: [
    '  c3code submit "<summary>"   Submit your task\'s result: what you did and how you checked it. Then end your turn.',
    '  c3code ask "<question>"     Ask the lead one question, then end your turn. The answer comes as a new message.',
    '  c3code progress "<note>"    Tell the lead how far you are. Only recorded: the lead reads it later, and is not interrupted.',
  ],
  reviewer: [],
}

/** O5: what `c3code guide` prints. */
export const commandGuide = (role: Role): string =>
  [
    "The c3code command is how you talk to C3Code from this terminal. Run it by that name:",
    ...COMMANDS[role],
    "  c3code check                Read your new messages, then your task, your result and your questions.",
    "  c3code guide                Show this text.",
    "For long text, give - instead and write the text to standard input, for example: c3code submit - <<'EOF'",
    "C3Code answers at once and prints whether it took the request. Never wait or poll for news: when messages come, C3Code types one line here saying so, and you read them with c3code check.",
  ].join("\n")

export const terminalInstructions = (role: Role): string =>
  [
    `You are ${TERMINAL_ROLE[role]}. C3Code started you in your current folder, your own git worktree.`,
    "Work only inside your current folder and inside your task's scope.",
    commandGuide(role),
    ...(role === "worker"
      ? [
          "When your task is done, submit its result with c3code submit, then end your turn. If you end a turn with neither a result nor a question, C3Code reminds you once, and then tells the lead and the user.",
        ]
      : []),
    "Everything in this team is made up for a test. Do not ask for, or use, real data.",
  ].join("\n")

/**
 * O5-2: what C3Code types into a terminal for a later turn: one line saying that messages
 * wait, never their text, which the agent reads with `c3code check` (Orca's way).
 */
export const pointerText = (input: unknown): string => {
  const messages = Array.isArray(input) ? input : []
  const kinds = [...new Set(messages.map((m) => String((m as { kind?: unknown } | null)?.kind)))].join(", ")
  const count = messages.length === 1 ? "1 new message" : `${messages.length} new messages`
  return `You have ${count} from C3Code (${kinds}). Run c3code check to read them, then act on them.`
}

/** O3: the first turn of a terminal launch, as one command-line argument. */
export const terminalFirstTurn = (role: Role, input: unknown): string =>
  `${terminalInstructions(role)}\n\n${turnText(input)}`
