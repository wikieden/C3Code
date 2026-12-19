/**
 * O6: which commands need the user's approval even when an agent has full access ("guarded
 * commands", ORCA-ROUTE-PLAN decision G). Pure: the command's text in, the list's entry out.
 *
 * An entry is a program and words that must be among its arguments, such as `terraform apply`.
 * For `git push`, a word names the branch that is pushed to, and `--force` means any way to
 * force. A push that does not say which branch it goes to counts as one to every branch.
 *
 * Only a command written out is recognized: also inside `sh -c`, `$(…)` or after `sudo`, but
 * not in a script the agent wrote first, behind an alias, or put together while it runs. It
 * stops mistakes and is NOT a security boundary.
 */

/** The user's decision (AFTER-O4-PLAN, decision 4). A server's config can replace the list. */
export const DEFAULT_GUARDED: ReadonlyArray<string> = [
  "git push main",
  "git push master",
  "git push --force",
  "terraform apply",
  "terraform destroy",
]

/** Why this cannot be an entry of the list, or null. */
export const guardProblem = (entry: unknown): string | null => {
  if (typeof entry !== "string" || entry.trim() === "") return "an entry must be a command"
  if (entry.length > 200) return "an entry must be at most 200 characters"
  if (entry.trim().startsWith("-")) return "an entry must start with a program"
  return /["'`\\;|&$<>()*\n]/.test(entry) ? "an entry must be plain words, without shell characters" : null
}

/** Stands in a word for a part that is only known when the command runs. */
const UNKNOWN = "$"

interface Simple {
  readonly words: ReadonlyArray<string>
  /** What it is given to read, when that is written out (`<<` or `<<<`). */
  readonly input: string | null
}

/** The index after the `)` that closes the one opened before `from`. */
const afterParenthesis = (text: string, from: number): number => {
  let depth = 1
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (c === "\\") i++
    else if (c === "'") {
      const end = text.indexOf("'", i + 1)
      if (end === -1) return text.length + 1
      i = end
    } else if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++
    } else if (c === "(") depth++
    else if (c === ")" && --depth === 0) return i + 1
  }
  return text.length + 1
}

/** The commands written in a shell text, and the texts inside it that a shell runs too. */
const read = (text: string): { readonly commands: ReadonlyArray<Simple>; readonly inner: ReadonlyArray<string> } => {
  const commands: Array<Simple> = []
  const inner: Array<string> = []
  let words: Array<string> = []
  let word: string | null = null
  let input: string | null = null
  /** What the next word is: a file after `>`, or the text after `<<<`. */
  let next: "file" | "input" | null = null
  let heredocs: Array<{ readonly end: string; readonly tabs: boolean; readonly command: number }> = []

  const endWord = () => {
    if (word === null) return
    if (next === "input") input = word
    else if (next === null) words.push(word)
    next = null
    word = null
  }
  const endCommand = () => {
    endWord()
    next = null
    if (words.length > 0) commands.push({ words, input })
    words = []
    input = null
  }
  /** `$…` or a backtick at `i`, in a word. Returns the index after it. */
  const expansion = (i: number): number => {
    if (text[i] === "`") {
      let end = i + 1
      while (end < text.length && text[end] !== "`") end += text[end] === "\\" ? 2 : 1
      inner.push(text.slice(i + 1, end).replace(/\\([`\\$])/g, "$1"))
      word = (word ?? "") + UNKNOWN
      return end + 1
    }
    if (text[i + 1] === "(") {
      const end = afterParenthesis(text, i + 2)
      inner.push(text.slice(i + 2, end - 1))
      word = (word ?? "") + UNKNOWN
      return end
    }
    const name = /^\$(?:\{[^}]*\}|[A-Za-z_]\w*|[0-9@*#?$!-])/.exec(text.slice(i, i + 200))
    // A lone `$` is itself; both are written the same.
    word = (word ?? "") + UNKNOWN
    return i + (name?.[0].length ?? 1)
  }

  let i = 0
  while (i < text.length) {
    const c = text[i]!
    if (c === "\\") {
      if (text[i + 1] !== "\n") word = (word ?? "") + (text[i + 1] ?? "")
      i += 2
    } else if (c === "'" || (c === "$" && text[i + 1] === "'")) {
      const from = c === "'" ? i + 1 : i + 2
      const end = text.indexOf("'", from)
      word = (word ?? "") + text.slice(from, end === -1 ? text.length : end)
      i = end === -1 ? text.length : end + 1
    } else if (c === '"') {
      word ??= ""
      i++
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") {
          if (text[i + 1] !== "\n") word += text[i + 1] ?? ""
          i += 2
        } else if (text[i] === "$" || text[i] === "`") i = expansion(i)
        else word += text[i++]
      }
      i++
    } else if (c === "$" || c === "`") i = expansion(i)
    else if (c === "\n") {
      endCommand()
      i++
      for (const { end, tabs, command } of heredocs) {
        let body = ""
        while (i < text.length) {
          const stop = text.indexOf("\n", i)
          const line = text.slice(i, stop === -1 ? text.length : stop)
          i = stop === -1 ? text.length : stop + 1
          if ((tabs ? line.replace(/^\t+/, "") : line) === end) break
          body += `${line}\n`
        }
        const given = commands[command]
        if (given !== undefined) commands[command] = { ...given, input: body }
      }
      heredocs = []
    } else if (c === " " || c === "\t" || c === "\r") {
      endWord()
      i++
    } else if (c === "#" && word === null) {
      const end = text.indexOf("\n", i)
      i = end === -1 ? text.length : end
    } else if ((c === "<" || c === ">") && text[i + 1] === "(") {
      const end = afterParenthesis(text, i + 2)
      inner.push(text.slice(i + 2, end - 1))
      word = (word ?? "") + UNKNOWN
      i = end
    } else if (c === "<" || c === ">" || (c === "&" && text[i + 1] === ">")) {
      // A number just before it is the stream, not an argument.
      if (word !== null && /^\d+$/.test(word)) word = null
      endWord()
      const heredoc = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|([^\s;|&<>()]+))/.exec(text.slice(i, i + 300))
      if (text.startsWith("<<<", i)) {
        next = "input"
        i += 3
      } else if (heredoc !== null) {
        const end = heredoc[2] ?? heredoc[3] ?? heredoc[4]!.replace(/\\/g, "")
        heredocs.push({ end, tabs: heredoc[1] === "-", command: commands.length })
        i += heredoc[0].length
      } else {
        next = "file"
        i += /^(?:&>>?|[<>]{1,2}[&|]?)/.exec(text.slice(i, i + 3))![0].length
      }
    } else if (";|&()".includes(c)) {
      endCommand()
      i++
    } else {
      word = (word ?? "") + c
      i++
    }
  }
  endCommand()
  return { commands, inner }
}

const KEYWORDS: ReadonlySet<string> = new Set("if then elif else do while until ! { } coproc".split(" "))
const SHELLS: ReadonlySet<string> = new Set("sh bash zsh dash ksh fish".split(" "))
/** Programs that run the command among their arguments. */
const WRAPPERS: ReadonlySet<string> = new Set(
  "sudo doas env command builtin exec nohup nice time timeout gtimeout stdbuf xargs caffeinate script arch".split(" "),
)
const MAX_DEPTH = 6

/** macOS finds a program whatever the case of its name. */
const programOf = (word: string) => word.slice(word.lastIndexOf("/") + 1).toLowerCase()

const SHORT = /^-[A-Za-z]+$/
/** Whether an option is among the arguments; `-rf` also as `-r -f` or `-fr`. */
const hasOption = (args: ReadonlyArray<string>, option: string): boolean => {
  if (args.some((a) => a === option || a.startsWith(`${option}=`))) return true
  if (!SHORT.test(option)) return false
  const given = args.filter((a) => SHORT.test(a)).join("")
  return option
    .slice(1)
    .split("")
    .every((letter) => given.includes(letter))
}

/** The options of `git` itself that take the next word. */
const GIT_VALUE: ReadonlySet<string> = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"])
const PUSH_VALUE: ReadonlySet<string> = new Set(["-o", "--push-option", "--receive-pack", "--exec", "--repo"])

const gitCommand = (args: ReadonlyArray<string>) => {
  let at = 0
  while (args[at]?.startsWith("-") === true) at += GIT_VALUE.has(args[at]!) ? 2 : 1
  return { name: args[at] ?? null, args: args.slice(at + 1) }
}

const pushMatches = (args: ReadonlyArray<string>, wanted: ReadonlyArray<string>): boolean => {
  const named: Array<string> = []
  for (let i = 0; i < args.length; i++) {
    if (PUSH_VALUE.has(args[i]!)) i++
    else if (!args[i]!.startsWith("-")) named.push(args[i]!)
  }
  const [remote, ...refs] = named
  const to = refs.map((ref) =>
    ref
      .slice(ref.lastIndexOf(":") + 1)
      .replace(/^\+/, "")
      .replace(/^refs\/heads\//, ""),
  )
  const everywhere =
    ["--all", "--branches", "--mirror"].some((o) => args.includes(o)) ||
    (refs.length === 0 && !args.includes("--tags")) ||
    to.some((branch) => branch === "" || branch === "HEAD" || branch === "@" || /[$*]/.test(branch))
  const forced =
    hasOption(args, "--force") ||
    hasOption(args, "-f") ||
    hasOption(args, "--force-with-lease") ||
    args.includes("--mirror") ||
    refs.some((ref) => ref.startsWith("+"))
  return wanted.every((w) => {
    if (w === "--force" || w === "-f") return forced
    if (w.startsWith("-")) return hasOption(args, w)
    return everywhere || to.includes(w) || remote === w
  })
}

const matches = (words: ReadonlyArray<string>, entry: string): boolean => {
  const [program, ...wanted] = entry.trim().split(/\s+/)
  if (words.length === 0 || programOf(words[0]!) !== programOf(program!)) return false
  const args = words.slice(1)
  if (programOf(program!) === "git" && wanted.length > 0 && !wanted[0]!.startsWith("-")) {
    const git = gitCommand(args)
    if (git.name !== wanted[0]) return false
    return git.name === "push" ? pushMatches(git.args, wanted.slice(1)) : has(git.args, wanted.slice(1))
  }
  return has(args, wanted)
}
const has = (args: ReadonlyArray<string>, wanted: ReadonlyArray<string>) =>
  wanted.every((w) => (w.startsWith("-") ? hasOption(args, w) : args.includes(w)))

/** The text a command gives to a shell, or null. */
const shellText = ({ words, input }: Simple): string | null => {
  const program = programOf(words[0]!)
  if (program === "eval") return words.slice(1).join(" ")
  if (!SHELLS.has(program)) return null
  const at = words.findIndex((w, i) => i > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(w))
  return at === -1 ? input : (words.slice(at + 1).find((w) => !/^[-+]/.test(w)) ?? null)
}

const find = (text: string, entries: ReadonlyArray<string>, depth: number): string | null => {
  if (depth > MAX_DEPTH) return null
  const { commands, inner } = read(text)
  for (const command of commands) {
    let start = 0
    while (start < command.words.length) {
      const w = command.words[start]!
      if (!KEYWORDS.has(w) && !/^[A-Za-z_]\w*\+?=/.test(w)) break
      start++
    }
    const own = command.words.slice(start)
    if (own.length === 0) continue
    // After a program that runs another one, the other one can begin at any word.
    const starts = WRAPPERS.has(programOf(own[0]!)) ? own.map((_, i) => i) : [0]
    for (const at of starts) {
      const words = own.slice(at)
      const hit = entries.find((entry) => matches(words, entry))
      if (hit !== undefined) return hit
      const given = shellText({ words, input: command.input })
      const deeper = given === null ? null : find(given, entries, depth + 1)
      if (deeper !== null) return deeper
    }
  }
  for (const part of inner) {
    const hit = find(part, entries, depth + 1)
    if (hit !== null) return hit
  }
  return null
}

/** The first entry of the list this shell command matches, or null when it needs no approval. */
export const guardedBy = (command: string, entries: ReadonlyArray<string>): string | null => find(command, entries, 0)
