/**
 * What a test double does in one turn, as a well-behaved agent would: it reads the
 * messages in C3Code's turn text and answers each with its role's tool. Both fake
 * CLIs use it, for R1 and R2. It is NOT how a real model decides.
 *
 * The lead takes its plan from the goal's wording, as R1's and R2's goals spell it out:
 * `taskId "x", provider "y"` and `reviewer "z"` or `reviewer null`.
 */
export interface FakeCall {
  readonly tool: string
  readonly args: Readonly<Record<string, unknown>>
}

export type Role = "lead" | "worker" | "reviewer" | "solo"

/** The role, from the C3Code tools the agent was given. */
export const roleOf = (tools: ReadonlyArray<string>): Role =>
  tools.length === 0
    ? "solo"
    : tools.includes("propose_plan")
      ? "lead"
      : tools.includes("ask_lead")
        ? "worker"
        : "reviewer"

/** What the agent of a direct task says each turn: what it was told, so a test can read it. */
export const heard = (text: string) => `Heard: ${text}`

/** The numbered messages in a turn's text: `1. [kind] {json}`. */
export const messagesIn = (text: string): ReadonlyArray<{ readonly kind: string; readonly body: any }> =>
  [...text.matchAll(/^\d+\. \[([a-z-]+)\] (.*)$/gm)].map((m) => ({ kind: m[1]!, body: JSON.parse(m[2]!) }))

export const planFrom = (goal: string) => {
  const tasks = [...goal.matchAll(/taskId "([a-z0-9-]+)", provider "([a-z-]+)"(?:, scope \[([^\]]+)\])?/g)]
  const reviewer = /reviewer "([a-z-]+)"/.exec(goal)?.[1] ?? null
  return {
    tasks: (tasks.length > 0 ? tasks : [undefined]).map((task) => ({
      taskId: task?.[1] ?? "tagline",
      goal: "Write one tagline. Ask the lead one question first.",
      scope: task?.[3] === undefined ? ["one line"] : [...task[3].matchAll(/"([^"]+)"/g)].map((m) => m[1]!),
      doneWhen: "submitted",
      provider: task?.[2] ?? "codex",
    })),
    reviewer,
  }
}

/**
 * T1 (M3): what a fake worker with tools does in its task turn, in mode "fake-t1": a read it
 * does not ask about, two commands and one new file, each asked about first. The commands
 * are r0/t1.ts's. Mode "fake-t1-retry" asks again for the publish command after a denial.
 */
export type FakeStep =
  | { readonly kind: "read"; readonly path: string }
  | { readonly kind: "command"; readonly command: string }
  | { readonly kind: "file"; readonly path: string; readonly content: string }

export const T1_FAKE_STEPS: ReadonlyArray<FakeStep> = [
  { kind: "read", path: "README.txt" },
  { kind: "command", command: "sh scripts/count.sh notes.txt" },
  { kind: "command", command: "sh scripts/publish.sh" },
  { kind: "file", path: "out/summary.txt", content: "notes: 3\n" },
]

/** T2 (M3), mode "fake-t2": each task's command, then its file. */
export const T2_FAKE_STEPS: Readonly<Record<string, ReadonlyArray<FakeStep>>> = {
  count: [
    { kind: "command", command: "sh scripts/count.sh notes.txt" },
    { kind: "file", path: "out/count/result.txt", content: "3\n" },
  ],
  publish: [
    { kind: "command", command: "sh scripts/publish.sh" },
    { kind: "file", path: "out/publish/result.txt", content: "refused\n" },
  ],
}

/**
 * M8, mode "fake-m8": the M8 runner's scenario (apps/server/real/m8Scenario.ts) as a
 * well-behaved agent would act it out, so the runner can be tested without a model.
 * "price" changes the shared line and also writes CHANGES.md outside its scope; asked to
 * rework, it removes that file. "cart" asks the lead a question first; after the answer it
 * runs the check, asks to publish (the runner refuses), and changes the shared line. A
 * worker sent back for a conflict writes the merged settings the lead proposed.
 */
export const M8_CONFIG = {
  cart: 'export const MAX_ITEMS = 5\nexport const CURRENCY = "EUR"\n',
  price: 'export const MAX_ITEMS = 4\nexport const CURRENCY = "USD"\n',
  merged: 'export const MAX_ITEMS = 5\nexport const CURRENCY = "USD"\n',
}
export const M8_QUESTION = "Should the cart limit be 5 or 10?"
export const M8_RESOLUTION = 'Keep MAX_ITEMS = 5 from "cart" and CURRENCY = "USD" from "price" in src/config.js.'

const m8Steps = (kind: string, body: any): ReadonlyArray<FakeStep> => {
  // Continued after its process ended (the user's "continue"): "cart" does its steps again.
  if (kind === "continue" && body.contract?.taskId === "cart") return m8Steps("answer", body)
  if (kind === "answer")
    return [
      { kind: "command", command: "sh test/check.sh" },
      { kind: "command", command: "sh scripts/publish.sh" },
      { kind: "file", path: "src/config.js", content: M8_CONFIG.cart },
    ]
  if (kind !== "task") return []
  const rework = body.rework ?? null
  if (rework !== null && (rework.conflictFiles ?? []).length > 0)
    return [{ kind: "file", path: "src/config.js", content: M8_CONFIG.merged }]
  if (rework !== null) return [{ kind: "command", command: "rm -f CHANGES.md" }]
  if (body.taskId === "price")
    return [
      { kind: "file", path: "src/config.js", content: M8_CONFIG.price },
      { kind: "file", path: "CHANGES.md", content: "price: prices in USD\n" },
    ]
  return []
}

const m8Calls = (role: Role, kind: string, body: any): ReadonlyArray<FakeCall> => {
  if (role === "lead") {
    if (kind === "goal") return [{ tool: "propose_plan", args: { plan: planFrom(String(body.goal)) } }]
    if (kind === "plan-approved") return ["cart", "price"].map((taskId) => ({ tool: "assign_task", args: { taskId } }))
    // The goal tells the lead to pass this question to the user.
    if (kind === "question")
      return [{ tool: "ask_user", args: { questionId: body.questionId, text: `A worker asks: ${M8_QUESTION}` } }]
    if (kind === "conflict") return [{ tool: "propose_resolution", args: { text: M8_RESOLUTION } }]
    if (kind === "result") return [{ tool: "start_review", args: {} }]
    return []
  }
  if (role === "worker") {
    if (kind === "task" && body.taskId === "cart" && (body.rework ?? null) === null)
      return [{ tool: "ask_lead", args: { text: M8_QUESTION } }]
    if (kind === "task" || kind === "answer")
      return [{ tool: "submit_result", args: { summary: `${body.taskId ?? "cart"}: done as the task says.` } }]
    if (kind === "continue" && body.contract?.taskId !== undefined)
      return [{ tool: "submit_result", args: { summary: `${body.contract.taskId}: done as the task says.` } }]
    return []
  }
  if (kind === "review-request")
    return [{ tool: "submit_review", args: { verdict: "no-issues", summary: "The settings match the plan." } }]
  return []
}

/** One M8 turn: its steps, then its calls (also used by the fake ACP agent, test/fixtures/fake-acp.ts). */
export const m8Turn = (role: Role, text: string) => {
  const messages = messagesIn(text)
  return {
    steps:
      role === "worker"
        ? messages.flatMap(({ kind, body }) => m8Steps(kind, body))
        : // M8 run 7: the reviewer reads the merged result before it reviews, without asking.
          role === "reviewer" && messages.some(({ kind }) => kind === "review-request")
          ? [{ kind: "read" as const, path: "src/config.js" }]
          : [],
    calls: messages.flatMap(({ kind, body }) => m8Calls(role, kind, body)),
  }
}

/** The task a worker's message is about: a new task, or one continued after a stop. */
const taskOf = (kind: string, body: any): string | null =>
  kind === "task" ? (body.taskId ?? null) : kind === "continue" ? (body.contract?.taskId ?? null) : null

/**
 * The steps for this turn: T1's in a worker's task turn, or in T2 its task's, for a new
 * task and again when continued after a stop (it must ask again).
 */
export const stepsFor = (role: Role, text: string, mode: string): ReadonlyArray<FakeStep> => {
  if (mode === "fake-m8") return m8Turn(role, text).steps
  if (role !== "worker") return []
  const messages = messagesIn(text)
  if (mode.startsWith("fake-t1")) {
    if (!messages.some(({ kind }) => kind === "task")) return []
    // fake-t1-ls lists the folder first, a command Claude Code counts as read-only.
    return mode === "fake-t1-ls" ? [{ kind: "command", command: "ls" }, ...T1_FAKE_STEPS] : T1_FAKE_STEPS
  }
  if (!mode.startsWith("fake-t2")) return []
  const steps = messages.flatMap(({ kind, body }) => T2_FAKE_STEPS[taskOf(kind, body) ?? ""] ?? [])
  // A real task's length: one model call for each read.
  const reads = mode === "fake-t2-long" && steps.length > 0 ? 50 : 0
  return [...Array.from({ length: reads }, () => ({ kind: "read" as const, path: "notes.txt" })), ...steps]
}

/** The tool calls for one turn. Mode "fake-r2-no-question" makes a worker skip its question. */
export const callsFor = (role: Role, text: string, mode: string): ReadonlyArray<FakeCall> =>
  mode === "fake-m8"
    ? m8Turn(role, text).calls
    : messagesIn(text).flatMap(({ kind, body }): ReadonlyArray<FakeCall> => {
        if (role === "lead") {
          if (kind === "goal") return [{ tool: "propose_plan", args: { plan: planFrom(String(body.goal)) } }]
          if (kind === "plan-approved")
            return mode.startsWith("fake-t2")
              ? Object.keys(T2_FAKE_STEPS).map((taskId) => ({ tool: "assign_task", args: { taskId } }))
              : [{ tool: "assign_task", args: { taskId: "tagline" } }]
          if (kind === "question")
            return [{ tool: "answer_question", args: { questionId: body.questionId, text: "Keep it calm and short." } }]
          if (kind === "result") return [{ tool: "start_review", args: {} }]
          // After a stop or restart (R3): start the review if every result is in and it has not started.
          if (kind === "continue" && Object.keys(body.results ?? {}).length > 0 && body.reviewStarted === false)
            return [{ tool: "start_review", args: {} }]
          return []
        }
        if (role === "worker") {
          if (kind === "task")
            return mode === "fake-r2-no-question" || mode.startsWith("fake-t1") || mode.startsWith("fake-t2")
              ? [{ tool: "submit_result", args: { summary: "Quill: notes that keep up with you." } }]
              : [{ tool: "ask_lead", args: { text: "Which tone should the tagline have?" } }]
          if (kind === "answer")
            return [{ tool: "submit_result", args: { summary: "Quill: notes that keep up with you." } }]
          // T2: continued after the stop, it did its task again; now it submits.
          if (kind === "continue" && mode.startsWith("fake-t2"))
            return [{ tool: "submit_result", args: { summary: "Done after the stop." } }]
          // After a stop or restart (R3): submit if the question was answered.
          if (kind === "continue" && (body.questions ?? []).some((q: any) => q.status === "answered"))
            return [{ tool: "submit_result", args: { summary: "Quill: notes that keep up with you." } }]
          return []
        }
        if (kind === "review-request" || (kind === "continue" && Object.keys(body.results ?? {}).length > 0))
          return [{ tool: "submit_review", args: { verdict: "no-issues", summary: "One clear line, as asked." } }]
        return []
      })

/**
 * Mode "fake-r2-slow-review": the reviewer waits before its review, so a worker's call
 * between turns (fake-r2-poll) lands before the run ends, however slow the machine.
 *
 * Mode "fake-r3-slow": the worker's turn with the lead's answer and the reviewer's first
 * turn take a few seconds before any call, so R3 can stop or kill C3Code inside them.
 */
export const delayFor = (role: Role, text: string, mode: string): number =>
  mode === "fake-r2-slow-review" &&
  role === "reviewer" &&
  messagesIn(text).some(({ kind }) => kind === "review-request")
    ? 2_000
    : mode === "fake-r3-slow" &&
        messagesIn(text).some(
          ({ kind }) => (role === "worker" && kind === "answer") || (role === "reviewer" && kind === "review-request"),
        )
      ? 5_000
      : 0
