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
import { type Role, SCOPE_DESCRIPTION } from "@c3code/contracts"
import { toolsForRole } from "@c3code/core"

const ROLE: Readonly<Record<Role, string>> = {
  lead: "the lead. You plan the work for the goal, answer the workers' questions, and start the review",
  worker: "a worker. You do one task from the approved plan and submit its result",
  reviewer: "the reviewer. You review the submitted results and submit your review",
  // Not a team: soloInstructions, below.
  solo: "",
}

/**
 * M3: a worker also reads, edits and runs commands in its own worktree. Each command and
 * file change waits for the user's approval; a declined one comes back with the user's note.
 */
const WORKER_TOOLS_TEXT = [
  "Besides C3Code's tools, you can read and edit files and run commands, only inside your current folder, which is your own git worktree. Stay inside it and inside your task's scope.",
  "The user approves each command and file change once. If the user declines, do not try the same thing again: use the user's note, try another way, or ask the lead.",
].join("\n")
const NO_WEB = "You have no web access and cannot start other agents."
/** v0.1.2: Claude Code in chat. */
const WEB =
  "You can look things up with WebSearch and WebFetch. The user approves each use. Never put secrets or the project's code in a search or an address. You cannot start other agents."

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

const toolsText = (role: Role, access: Access, web: boolean): string => {
  const own = toolsForRole(role).join(", ")
  if (access === "worker-tools" && role === "worker") {
    return `Your C3Code tools are: ${own}.\n${WORKER_TOOLS_TEXT}\n${web ? WEB : NO_WEB}`
  }
  if (access === "worker-tools" && role === "reviewer") return `Your C3Code tools are: ${own}.\n${REVIEWER_TOOLS_TEXT}`
  return `Your only tools are C3Code's: ${own}. You have no files, commands or web access, and need none.`
}

/** v0.1.2: the agent of a direct task. It has no C3Code tools: it works, says what it did, and ends its turn. */
const SOLO_FOLDER =
  "Work only inside your current folder, which is your own git worktree of the user's project. Files that git ignores, such as installed packages, are not in it. The user keeps your changes from C3Code, so do not commit, push or switch branches unless the user asks."
const SOLO_TURNS =
  "Do what the user's message asks, then end your turn by telling the user briefly what you did and how you checked it. If you need an answer, ask for it and end your turn. The user's next message starts a new turn, so never wait or poll."
const soloInstructions = (access: Access, web: boolean): string =>
  [
    "You work directly with the user on one task. C3Code carries the messages between you and the user.",
    ...(access === "worker-tools"
      ? [
          "You can read and edit files and run commands.",
          SOLO_FOLDER,
          "The user approves each command and file change once. If the user declines, do not try the same thing again: use the user's note, try another way, or ask the user.",
          web ? WEB : NO_WEB,
        ]
      : ["You have no files, commands or web access."]),
    SOLO_TURNS,
  ].join("\n")

export const instructionsFor = (role: Role, access: Access = "none", web = false): string =>
  role === "solo" ? soloInstructions(access, web) : teamInstructions(role, access, web)
const teamInstructions = (role: Role, access: Access, web: boolean): string =>
  [
    `You are ${ROLE[role]} in a C3Code team. C3Code connects you with the user and the other agents.`,
    toolsText(role, access, web),
    "Each turn starts with messages from C3Code. Act on them with your C3Code tools, then end the turn with a one-line summary.",
    "Never wait, poll or call a tool only to check for news. When something new happens, C3Code starts a new turn for you.",
  ].join("\n")

/** One turn's messages, as text. Bodies are JSON, so their text cannot pose as another message. */
export const turnText = (input: unknown, role?: Role): string => {
  const messages = Array.isArray(input) ? input : []
  if (role === "solo") return soloText(messages)
  const lines = messages.map((m, i) => {
    const { kind, body } = (typeof m === "object" && m !== null ? m : {}) as { kind?: unknown; body?: unknown }
    return `${i + 1}. [${String(kind)}] ${JSON.stringify(body ?? null)}`
  })
  return [`Messages from C3Code (${messages.length}):`, ...lines].join("\n")
}

/**
 * A direct task's turn: the user's words as they wrote them. Each has a line before it, so a
 * message that starts with "/" is never taken for one of the CLI's own commands.
 */
const soloText = (messages: ReadonlyArray<unknown>): string =>
  messages
    .map((m) => {
      const { kind, body } = m as { readonly kind: string; readonly body: Readonly<Record<string, unknown>> }
      const words = kind === "goal" ? body.goal : kind === "user" ? body.text : null
      return typeof words === "string"
        ? `The user says:\n\n${words}`
        : `From C3Code, not the user: [${kind}] ${JSON.stringify(body)}`
    })
    .join("\n\n")

/**
 * O3: a worker in a terminal gets its standing instructions with its first turn, on its
 * command line: there is no other channel. O5: it talks to C3Code with the `c3code` command
 * (infra/calls/script.ts), which the instructions explain and `c3code guide` prints.
 */
const TERMINAL_ROLE: Readonly<Record<Role, string>> = {
  lead: "the lead in a C3Code team: you plan the work for the goal, start a worker for each task, answer their questions, and start the review",
  worker: "a worker in a C3Code team: you do one task from the team's approved plan",
  reviewer: "the reviewer in a C3Code team: you review the work the team did",
  solo: "working directly with the user on one task. C3Code started you and carries messages the user sends from it",
}

/** O5: each role's own commands (O5-3: the lead's and the reviewer's too). */
const COMMANDS: Readonly<Record<Role, ReadonlyArray<string>>> = {
  lead: [
    "  c3code plan -                       Propose a plan, as JSON on standard input (below). Nothing starts until the user approves it. Then end your turn.",
    "  c3code assign <task id>             Start a worker for a task of the approved plan.",
    '  c3code answer <question id> "<text>"   Answer a worker\'s question, if the goal or the plan already covers it.',
    '  c3code ask-user <question id> "<text>" Send a worker\'s question to the user. You and the worker both get the answer.',
    "  c3code start-review                 Start the planned reviewer, once every task has a result.",
    '  c3code rework <task id> "<note>"    Send a delivered task back to its worker with what to change. At most 2 for the team.',
    '  c3code resolve "<text>"             Propose how to resolve a merge conflict you were told about. The user decides.',
  ],
  worker: [
    '  c3code submit "<summary>"   Submit your task\'s result: what you did and how you checked it. Then end your turn.',
    '  c3code ask "<question>"     Ask the lead one question, then end your turn. The answer comes as a new message.',
    '  c3code progress "<note>"    Tell the lead how far you are. Only recorded: the lead reads it later, and is not interrupted.',
  ],
  reviewer: [
    "  c3code submit-review -      Submit your review, as JSON on standard input (below). It is advice, not verification. Then end your turn.",
  ],
  solo: [],
}

/**
 * O5-3: the JSON a lead's plan and a reviewer's review take, as the MCP tools' schemas say.
 * `providers`: the agents this server has, for a plan's "provider" and "reviewer".
 */
const formats = (role: Role, providers: ReadonlyArray<string>): ReadonlyArray<string> => FORMATS(providers)[role]
const FORMATS = (providers: ReadonlyArray<string>): Readonly<Record<Role, ReadonlyArray<string>>> => ({
  lead: [
    "A plan is one JSON object:",
    '  {"tasks": [{"taskId": "api", "goal": "...", "scope": ["src/api"], "doneWhen": "...", "provider": "<agent>"}], "reviewer": "<agent>"}',
    `taskId: lower-case letters, digits and -. scope: ${SCOPE_DESCRIPTION} provider: the agent that does the task, one of: ${providers.join(", ")}. reviewer: one of them, or null for no review.`,
  ],
  worker: [],
  reviewer: [
    "A review is one JSON object:",
    '  {"verdict": "issues", "summary": "...", "comments": [{"path": "src/api/a.ts", "line": 12, "text": "..."}]}',
    'verdict: "no-issues" or "issues". comments is optional; line may be null. The worker whose task covers a file gets its comments if the task is sent back.',
  ],
  solo: [],
})

const LONG_TEXT =
  "For long text, give - as the last argument and write the text to standard input, for example: c3code submit - <<'EOF'"

/** O5: what `c3code guide` prints. */
export const commandGuide = (role: Role, providers: ReadonlyArray<string> = []): string =>
  [
    "The c3code command is how you talk to C3Code from this terminal. Run it by that name:",
    ...COMMANDS[role],
    "  c3code check                Read your new messages, then where your work stands.",
    "  c3code guide                Show this text.",
    ...formats(role, providers),
    ...(COMMANDS[role].length === 0 ? [] : [LONG_TEXT]),
    "C3Code answers at once and prints whether it took the request. Never wait or poll for news: when messages come, C3Code types one line here saying so, and you read them with c3code check.",
  ].join("\n")

/** O5-3: where each role works, as the chat runtime has it. */
const FOLDER: Readonly<Record<Role, string>> = {
  lead: "C3Code started you in an empty folder of your own. You plan and coordinate; the workers change the files.",
  worker:
    "C3Code started you in your current folder, your own git worktree. Work only inside it and inside your task's scope.",
  reviewer:
    "C3Code started you in a folder that holds every task's work merged together. Read the files before you review: a result's summary is what its worker said, not what is in the files. Do not change any file: C3Code throws away a review whose files changed.",
  solo: SOLO_FOLDER,
}

export const terminalInstructions = (role: Role, providers: ReadonlyArray<string> = []): string =>
  [
    `You are ${TERMINAL_ROLE[role]}.`,
    FOLDER[role],
    commandGuide(role, providers),
    ...(role === "solo" ? [SOLO_TURNS] : []),
    ...(role === "worker"
      ? [
          "When your task is done, submit its result with c3code submit, then end your turn. If you end a turn with neither a result nor a question, C3Code reminds you once, and then tells the lead and the user.",
        ]
      : []),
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
export const terminalFirstTurn = (role: Role, input: unknown, providers: ReadonlyArray<string> = []): string =>
  `${terminalInstructions(role, providers)}\n\n${turnText(input, role)}`
