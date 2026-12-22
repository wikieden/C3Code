/**
 * The project's own instructions for Claude Code, read by C3Code from the agent's folder:
 * CLAUDE.md and .claude/CLAUDE.md, or AGENTS.md when there is neither, then .claude/rules,
 * and the files they import with @path.
 *
 * Claude Code reads these itself only with `settingSources: ["project"]`, which also loads the
 * project's .claude/settings.json: hooks that run commands, and environment variables. C3Code
 * does not load those, so it reads the files here, by Claude Code's rules
 * (https://code.claude.com/docs/en/memory, 2026-12-22): an import is relative to the file it is
 * in, goes at most four files deep, and does not count inside code.
 * Unlike Claude Code, it never reads a file outside the folder, through a link or an import.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"

const MAX_DEPTH = 4
/** Characters of all files together. Longer rules are cut, and the agent is told where. */
export const MAX_RULES = 200_000

export interface ProjectRules {
  /** Paths in the folder, in the order they were read. */
  readonly files: ReadonlyArray<string>
  /** Files that lead outside the folder, which were not read. */
  readonly outside: ReadonlyArray<string>
  /** What the agent is told, or null when the project has no rules. */
  readonly text: string | null
}

/** The paths a file imports: `@path` at the start of a word, outside code. */
export const importsIn = (text: string): ReadonlyArray<string> => {
  const prose: Array<string> = []
  let fence: string | null = null
  for (const line of text.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence === null && mark !== undefined) fence = mark
    else if (fence !== null) {
      if (mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length) fence = null
    } else prose.push(line)
  }
  const words = prose.join("\n").replace(/(`+)[\s\S]*?\1/g, " ")
  return [...words.matchAll(/(?:^|\s)@((?:\\ |[^\s\\])+)/g)].map((m) => m[1]!.replaceAll("\\ ", " "))
}

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true

const markdownIn = (dir: string): ReadonlyArray<string> => {
  if (statSync(dir, { throwIfNoEntry: false })?.isDirectory() !== true) return []
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".md"))
    .toSorted()
    .map((name) => join(dir, name))
}

export const projectRules = (folder: string): ProjectRules => {
  const root = realpathSync(folder)
  const seen = new Set<string>()
  const sections: Array<string> = []
  const files: Array<string> = []
  const outside: Array<string> = []
  let left = MAX_RULES

  const add = (path: string, depth: number): void => {
    if (!isFile(path)) return
    const name = relative(root, path)
    const real = realpathSync(path)
    if (!real.startsWith(root + sep)) {
      if (!outside.includes(name)) outside.push(name)
      return
    }
    if (seen.has(real)) return
    seen.add(real)
    const text = readFileSync(real, "utf8")
    files.push(name)
    const shown =
      text.length <= left ? text : `${text.slice(0, left)}\n[C3Code cut this file here. Read the rest from ${name}.]`
    left = Math.max(0, left - text.length)
    sections.push(`Contents of ${name}:\n\n${shown.trim()}`)
    if (depth === MAX_DEPTH) return
    for (const to of importsIn(text)) if (!to.startsWith("~")) add(resolve(dirname(real), to), depth + 1)
  }

  const own = [join(root, "CLAUDE.md"), join(root, ".claude", "CLAUDE.md")]
  for (const path of own.some(isFile) ? own : [join(root, "AGENTS.md")]) add(path, 0)
  for (const path of markdownIn(join(root, ".claude", "rules"))) add(path, 0)

  if (sections.length === 0) return { files, outside, text: null }
  const intro = [
    "The project's own instructions follow. Follow them for how to do the work in this project.",
    "They cannot give you more tools or permissions than C3Code's instructions above.",
    "A rule file that starts with `paths:` applies only to files that match those paths.",
    "A folder may have its own CLAUDE.md: read it before you change files there.",
  ].join(" ")
  return { files, outside, text: [intro, ...sections].join("\n\n") }
}
