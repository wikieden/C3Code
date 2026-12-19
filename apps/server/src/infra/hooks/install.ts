/**
 * O4: puts C3Code's hook into the user's own Claude Code and Codex settings, and takes it out
 * again (`pnpm c3code hooks`, apps/cli). Global settings, as Orca does (ORCA-ROUTE-PLAN decision
 * A), because the agents in terminals use the user's own login and settings.
 *
 * Rules:
 *   - The user's own hooks and every other setting stay as they are, in the same order; ours
 *     come after them. A file that does not look as expected is refused, not repaired.
 *   - Each file is copied next to itself (`.pre-c3code`, same permissions) before its first
 *     change, and replaced in one step, through a symlink if it is one.
 *   - Uninstalling puts the file back byte for byte if nothing else changed it since;
 *     otherwise only our entries are taken out.
 *   - Only the files a plan names are opened. The CLIs' login files never are.
 */
import { createHash } from "node:crypto"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import type { HookSetup } from "@c3code/contracts"
import { HOOK_SCRIPT, hookCommand, isHookCommand, SCRIPT_PLACE } from "./script.ts"

/** Where one CLI keeps its hooks, and what C3Code adds there. Made by runtime/providers. */
export interface HookPlan {
  readonly provider: string
  /** The CLI's name, for messages. */
  readonly label: string
  /** Its JSON file with a `hooks` object. */
  readonly file: string
  /** The only top-level keys the CLI allows in it, or null for any. */
  readonly onlyKeys: ReadonlyArray<string> | null
  readonly events: ReadonlyArray<{
    readonly name: string
    readonly matcher?: string | undefined
    /** Seconds the CLI waits for the hook. */
    readonly timeout: number
  }>
  /** Whether the user turned every hook off in that file. */
  readonly disabled: (settings: Readonly<Record<string, unknown>>) => boolean
  /**
   * For a CLI that runs a hook only after its exact text was approved: the TOML file with the
   * approvals and the approval of one handler, named by its place in the hooks file.
   */
  readonly approvals: {
    readonly file: string
    readonly table: ReadonlyArray<string>
    readonly entry: (
      event: string,
      group: number,
      handler: number,
      hook: { readonly command: string; readonly timeout: number; readonly matcher?: string | undefined },
    ) => { readonly key: string; readonly hash: string }
  } | null
}

export class HookFileProblem extends Error {}

type Json = Readonly<Record<string, unknown>>
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value)

const sha = (text: string) => createHash("sha256").update(text).digest("hex")

const read = (path: string): string | null => {
  if (!existsSync(path)) return null
  try {
    return readFileSync(path, "utf8")
  } catch {
    throw new HookFileProblem(`${path} cannot be read`)
  }
}

// ---- the JSON file ------------------------------------------------------------------------

const parseHooks = (plan: HookPlan, text: string | null) => {
  let settings: unknown = {}
  if (text !== null && text.trim() !== "") {
    try {
      settings = JSON.parse(text)
    } catch {
      throw new HookFileProblem(`${plan.file} is not valid JSON`)
    }
  }
  if (!isObject(settings)) throw new HookFileProblem(`${plan.file} is not a JSON object`)
  const extra = plan.onlyKeys === null ? [] : Object.keys(settings).filter((k) => !plan.onlyKeys!.includes(k))
  if (extra.length > 0) throw new HookFileProblem(`${plan.file} has a setting C3Code does not know: ${extra[0]}`)
  const hooks = settings.hooks ?? {}
  if (!isObject(hooks)) throw new HookFileProblem(`"hooks" in ${plan.file} is not an object`)
  for (const [event, groups] of Object.entries(hooks)) {
    if (
      !Array.isArray(groups) ||
      !groups.every((g) => isObject(g) && Array.isArray(g.hooks) && g.hooks.every(isObject))
    )
      throw new HookFileProblem(`"hooks.${event}" in ${plan.file} is not a list of hooks`)
  }
  return { settings, hooks: hooks as Readonly<Record<string, ReadonlyArray<{ readonly hooks: ReadonlyArray<Json> }>>> }
}

const groupFor = (event: HookPlan["events"][number], command: string) => ({
  ...(event.matcher === undefined ? {} : { matcher: event.matcher }),
  hooks: [{ type: "command", command, timeout: event.timeout }],
})

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const hasOurs = (group: { readonly hooks: ReadonlyArray<Json> }) => group.hooks.some((h) => isHookCommand(h.command))

/** The hooks without ours. A place is kept empty where the CLI names later groups by number. */
const without = (plan: HookPlan, hooks: ReturnType<typeof parseHooks>["hooks"]) => {
  const out: Record<string, ReadonlyArray<unknown>> = {}
  for (const [event, groups] of Object.entries(hooks)) {
    const left: Array<unknown> = []
    let removed = false
    groups.forEach((group, i) => {
      if (!hasOurs(group)) return left.push(group)
      removed = true
      const theirs = group.hooks.filter((h) => !isHookCommand(h.command))
      const later = groups.slice(i + 1).some((g) => !hasOurs(g))
      if (theirs.length > 0 || (plan.approvals !== null && later)) return left.push({ ...group, hooks: theirs })
      return 0
    })
    if (left.length > 0 || !removed) out[event] = left
  }
  return out
}

/** The hooks with ours: in their place where they already are, otherwise after the user's. */
const withOurs = (plan: HookPlan, hooks: ReturnType<typeof parseHooks>["hooks"], command: string) => {
  const out: Record<string, ReadonlyArray<unknown>> = { ...hooks }
  const wanted = new Set(plan.events.map((e) => e.name))
  for (const [event, groups] of Object.entries(hooks)) {
    if (!wanted.has(event) && groups.some(hasOurs)) {
      const left = without(plan, { [event]: groups })[event]
      if (left === undefined) delete out[event]
      else out[event] = left
    }
  }
  for (const event of plan.events) {
    const ours = groupFor(event, command)
    const groups = hooks[event.name] ?? []
    const at = groups.findIndex(hasOurs)
    out[event.name] = at === -1 ? [...groups, ours] : groups.map((g, i) => (i === at ? ours : g))
  }
  return out
}

/** Written as the file was: its indentation, and whether it ended with a line end. */
const render = (before: string | null, settings: Json, hooks: Readonly<Record<string, unknown>>) => {
  const indent = /\n([ \t]+)"/.exec(before ?? "")?.[1] ?? "  "
  const next: Record<string, unknown> = { ...settings }
  if (Object.keys(hooks).length > 0 || settings.hooks !== undefined) next.hooks = hooks
  return `${JSON.stringify(next, null, indent)}${before === null || before.endsWith("\n") ? "\n" : ""}`
}

// ---- the approvals file (TOML) --------------------------------------------------------------

interface TomlTable {
  readonly header: string
  readonly from: number
  readonly to: number
}

/** The file's lines, and each `[table]` with the lines that belong to it. Only what is needed here. */
const tables = (text: string) => {
  const lines = text.split("\n")
  const found: Array<TomlTable> = []
  let inString: string | null = null
  let start: { header: string; from: number } | null = null
  const top: Array<string> = []
  lines.forEach((line, i) => {
    const inside = inString
    for (const mark of line.match(/"""|'''/g) ?? []) {
      if (inString === null) inString = mark
      else if (inString === mark) inString = null
    }
    if (inside !== null) return
    const header = /^\s*\[(?!\[)(.*)\]\s*(?:#.*)?$/.exec(line)?.[1] ?? (/^\s*\[\[/.test(line) ? line.trim() : null)
    if (header !== null) {
      if (start !== null) found.push({ ...start, to: i })
      start = { header: header.trim(), from: i }
    } else if (start === null) top.push(line)
  })
  if (start !== null) found.push({ ...(start as { header: string; from: number }), to: lines.length })
  return { lines, found, top }
}

const tomlKey = (key: string) => JSON.stringify(key)

/** The last part of a header such as `hooks.state."a:b"`, when the rest of it is `table`. */
const keyUnder = (header: string, table: ReadonlyArray<string>): string | null => {
  const prefix = `${table.join(".")}.`
  if (!header.startsWith(prefix)) return null
  const rest = header.slice(prefix.length).trim()
  if (/^'[^']*'$/.test(rest)) return rest.slice(1, -1)
  if (!/^"(?:[^"\\]|\\.)*"$/.test(rest)) return null
  try {
    return JSON.parse(rest) as string
  } catch {
    return null
  }
}

const inline = (line: string, key: string) => new RegExp(`^\\s*"?${key}"?\\s*[.=]`).test(line)

const checkToml = (plan: HookPlan, text: string) => {
  const { file, table } = plan.approvals!
  const { lines, found, top } = tables(text)
  const own = found.filter((t) => t.header === table[0]).flatMap((t) => lines.slice(t.from + 1, t.to))
  if (top.some((l) => inline(l, table[0]!)) || own.some((l) => inline(l, table[1]!)))
    throw new HookFileProblem(`${file} writes its hooks in a form C3Code does not change`)
}

interface Approval {
  readonly key: string
  readonly hash: string
}

const approved = (plan: HookPlan, text: string, wanted: ReadonlyArray<Approval>) => {
  const { lines, found } = tables(text)
  return wanted.every(({ key, hash }) =>
    found.some(
      (t) =>
        keyUnder(t.header, plan.approvals!.table) === key &&
        lines.slice(t.from + 1, t.to).some((l) => l.replace(/\s/g, "") === `trusted_hash="${hash}"`) &&
        !lines.slice(t.from + 1, t.to).some((l) => /^\s*enabled\s*=\s*false/.test(l)),
    ),
  )
}

/** The text without the approvals of our hooks: named by one of `keys`, or holding one of `hashes`. */
const withoutApprovals = (plan: HookPlan, text: string, keys: ReadonlySet<string>, hashes: ReadonlySet<string>) => {
  const { lines, found } = tables(text)
  const drop = new Set<number>()
  for (const t of found) {
    const key = keyUnder(t.header, plan.approvals!.table)
    if (key === null) continue
    const hash = lines
      .slice(t.from + 1, t.to)
      .map((l) => /^\s*trusted_hash\s*=\s*"([^"]+)"/.exec(l)?.[1])
      .find((h) => h !== undefined)
    if (!keys.has(key) && !(key.startsWith(`${plan.file}:`) && hash !== undefined && hashes.has(hash))) continue
    // Its own lines, and one empty line before it, as it was written.
    let last = t.to
    while (last > t.from + 1 && /^\s*(?:#.*)?$/.test(lines[last - 1]!)) last--
    for (let i = t.from; i < last; i++) drop.add(i)
    if (t.from > 0 && lines[t.from - 1]!.trim() === "") drop.add(t.from - 1)
  }
  return lines.filter((_, i) => !drop.has(i)).join("\n")
}

const withApprovals = (plan: HookPlan, text: string, wanted: ReadonlyArray<Approval>) => {
  const kept = withoutApprovals(plan, text, new Set(wanted.map((w) => w.key)), new Set(wanted.map((w) => w.hash)))
  const body = kept === "" || kept.endsWith("\n") ? kept : `${kept}\n`
  return `${body}${wanted
    .map(({ key, hash }) => `\n[${plan.approvals!.table.join(".")}.${tomlKey(key)}]\ntrusted_hash = "${hash}"\n`)
    .join("")}`
}

/** The approvals of our handlers, by where they are in these hooks. */
const approvalsOf = (plan: HookPlan, hooks: Readonly<Record<string, ReadonlyArray<unknown>>>, command: string) =>
  plan.approvals === null
    ? []
    : plan.events.map((event) => {
        const groups = (hooks[event.name] ?? []) as ReadonlyArray<{ readonly hooks: ReadonlyArray<Json> }>
        const group = groups.findIndex(hasOurs)
        const handler = groups[group]?.hooks.findIndex((h) => isHookCommand(h.command)) ?? 0
        const { timeout, matcher } = event
        return plan.approvals!.entry(event.name, group, handler, { command, timeout, matcher })
      })

// ---- files ----------------------------------------------------------------------------------

/** What `install` remembers about each file it changed, in C3Code's folder. */
interface Record_ {
  /**
   * SHA-256 of the file as `install` left it, while the only difference from the copy is ours.
   * A second install over the user's own changes keeps the old one, which no longer matches:
   * putting the copy back would lose those changes.
   */
  readonly after: string
  /** The copy of the file before C3Code, or null when there was none. */
  readonly backup: string | null
}
type Records = Readonly<Record<string, Record_>>

const recordsPath = (dir: string) => join(dir, "agent-hooks", "installed.json")
const readRecords = (dir: string): Records => {
  const text = read(recordsPath(dir))
  if (text === null) return {}
  try {
    const value: unknown = JSON.parse(text)
    return isObject(value) ? (value as Records) : {}
  } catch {
    return {}
  }
}

/** Replaces a file in one step, through a symlink, keeping its permissions (0600 if new). */
const replace = (path: string, text: string) => {
  const target = existsSync(path) ? realpathSync(path) : path
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  const mode = existsSync(target) ? statSync(target).mode & 0o777 : 0o600
  const next = `${target}.c3code-${process.pid}.tmp`
  writeFileSync(next, text, { mode: 0o600, flag: "wx" })
  chmodSync(next, mode)
  renameSync(next, target)
}

const writeRecords = (dir: string, records: Records) => {
  if (Object.keys(records).length === 0) rmSync(recordsPath(dir), { force: true })
  else replace(recordsPath(dir), `${JSON.stringify(records, null, 2)}\n`)
}

const backUp = (path: string): string => {
  const plain = `${path}.pre-c3code`
  const target = existsSync(plain) ? `${plain}.${Date.now()}` : plain
  copyFileSync(path, target)
  chmodSync(target, statSync(path).mode & 0o777)
  return target
}

// ---- what the command line and the runtime use -------------------------------------------------

export const scriptPath = (dir: string) => join(dir, SCRIPT_PLACE)

/** Reads, and changes nothing. */
export const hookSetup = (plan: HookPlan, dir: string): HookSetup => {
  try {
    const { settings, hooks } = parseHooks(plan, read(plan.file))
    const ours = Object.values(hooks).flat().filter(hasOurs)
    if (ours.length === 0) return "not-installed"
    if (plan.disabled(settings)) return "disabled"
    const command = hookCommand(scriptPath(dir), plan.provider)
    const inPlace = plan.events.every((e) => (hooks[e.name] ?? []).some((g) => same(g, groupFor(e, command))))
    if (!inPlace || ours.length !== plan.events.length || read(scriptPath(dir)) !== HOOK_SCRIPT) return "changed"
    if (plan.approvals !== null) {
      const text = read(plan.approvals.file) ?? ""
      if (hooksFeatureOff(text)) return "disabled"
      if (!approved(plan, text, approvalsOf(plan, hooks, command))) return "changed"
    }
    return "installed"
  } catch (error) {
    if (error instanceof HookFileProblem) return "unreadable"
    throw error
  }
}

/** `hooks = false` under `[features]`. */
const hooksFeatureOff = (text: string) => {
  const { lines, found, top } = tables(text)
  return (
    top.some((l) => /^\s*features\.hooks\s*=\s*false/.test(l)) ||
    found.some(
      (t) => t.header === "features" && lines.slice(t.from + 1, t.to).some((l) => /^\s*hooks\s*=\s*false/.test(l)),
    )
  )
}

export interface FileChange {
  readonly path: string
  readonly before: string | null
  /** Null: the file goes away again, as C3Code made it. */
  readonly after: string | null
}

/** The files `install` would change for this CLI, in the order it writes them. Throws HookFileProblem. */
export const installChanges = (plan: HookPlan, dir: string): ReadonlyArray<FileChange> => {
  const command = hookCommand(scriptPath(dir), plan.provider)
  const before = read(plan.file)
  const { settings, hooks } = parseHooks(plan, before)
  const next = withOurs(plan, hooks, command)
  const changes: Array<FileChange> = []
  if (plan.approvals !== null) {
    // First: an approval without its hook does nothing, a hook without its approval asks the user.
    const text = read(plan.approvals.file)
    checkToml(plan, text ?? "")
    const wanted = approvalsOf(plan, next, command)
    if (!approved(plan, text ?? "", wanted)) {
      changes.push({ path: plan.approvals.file, before: text, after: withApprovals(plan, text ?? "", wanted) })
    }
  }
  if (!same(hooks, next)) changes.push({ path: plan.file, before, after: render(before, settings, next) })
  return changes
}

/** Where `applyInstall` copies a file before its first change, or null when it makes no copy. */
export const copyOf = (change: FileChange, dir: string): string | null =>
  change.before === null || Object.hasOwn(readRecords(dir), change.path) ? null : `${change.path}.pre-c3code`

/** What happens to the script itself when these plans are installed or taken out. */
export const scriptChange = (
  action: "install" | "uninstall",
  plans: ReadonlyArray<HookPlan>,
  dir: string,
): "created" | "changed" | "removed" | null => {
  const now = read(scriptPath(dir))
  if (action === "install") return now === null ? "created" : now === HOOK_SCRIPT ? null : "changed"
  if (now === null) return null
  const taken = new Set(plans.flatMap(filesOf))
  return Object.keys(readRecords(dir)).every((path) => taken.has(path)) ? "removed" : null
}

const filesOf = (plan: HookPlan) => [plan.file, ...(plan.approvals === null ? [] : [plan.approvals.file])]

/** Writes the script and the changes. Call only after the user agreed to them. */
export const applyInstall = (changes: ReadonlyArray<FileChange>, dir: string) => {
  mkdirSync(join(dir, "agent-hooks"), { recursive: true, mode: 0o700 })
  replace(scriptPath(dir), HOOK_SCRIPT)
  for (const change of changes) {
    if (read(change.path) !== change.before) throw new HookFileProblem(`${change.path} changed meanwhile; try again`)
    const records = readRecords(dir)
    const known = Object.hasOwn(records, change.path) ? records[change.path] : undefined
    const backup = known !== undefined ? known.backup : change.before === null ? null : backUp(change.path)
    // Saved first, so a file C3Code changed is never without its record.
    const edited = known !== undefined && (change.before === null || known.after !== sha(change.before))
    writeRecords(dir, { ...records, [change.path]: { after: edited ? known.after : sha(change.after!), backup } })
    replace(change.path, change.after!)
  }
}

/** The files `uninstall` would change for this CLI. Throws HookFileProblem. */
export const uninstallChanges = (plan: HookPlan, dir: string): ReadonlyArray<FileChange> => {
  const records = readRecords(dir)
  const changes: Array<FileChange> = []
  const undo = (path: string, before: string | null, taken: () => string) => {
    if (before === null) return
    const record = Object.hasOwn(records, path) ? records[path] : undefined
    let after: string | null
    if (record !== undefined && record.after === sha(before)) {
      after = record.backup === null ? null : (read(record.backup) ?? taken())
    } else after = taken()
    if (after !== before) changes.push({ path, before, after })
  }
  const before = read(plan.file)
  const { settings, hooks } = parseHooks(plan, before)
  undo(plan.file, before, () => {
    const left = without(plan, hooks)
    if (same(left, hooks)) return before!
    const { hooks: _, ...rest } = settings
    return render(before, Object.keys(left).length === 0 ? rest : settings, left)
  })
  if (plan.approvals !== null) {
    const text = read(plan.approvals.file)
    if (text !== null) checkToml(plan, text)
    // By place and by text: a group may have moved since.
    const mine = Object.values(hooks)
      .flat()
      .flatMap((g) => g.hooks)
      .find((h) => isHookCommand(h.command))
    const command = (mine?.command as string | undefined) ?? hookCommand(scriptPath(dir), plan.provider)
    const hashes = new Set(approvalsOf(plan, hooks, command).map((a) => a.hash))
    undo(plan.approvals.file, text, () => withoutApprovals(plan, text!, new Set(), hashes))
  }
  return changes
}

/** Writes the changes. Returns the copies that are kept, because the file had changed since. */
export const applyUninstall = (
  plans: ReadonlyArray<HookPlan>,
  changes: ReadonlyArray<FileChange>,
  dir: string,
): ReadonlyArray<string> => {
  const kept: Array<string> = []
  for (const change of changes) {
    if (read(change.path) !== change.before) throw new HookFileProblem(`${change.path} changed meanwhile; try again`)
    if (change.after === null) rmSync(change.path)
    else replace(change.path, change.after)
  }
  const records: Record<string, Record_> = { ...readRecords(dir) }
  for (const path of plans.flatMap(filesOf)) {
    const backup = Object.hasOwn(records, path) ? records[path]!.backup : null
    if (backup !== null && existsSync(backup)) {
      if (read(backup) === read(path)) rmSync(backup)
      else kept.push(backup)
    }
    delete records[path]
  }
  writeRecords(dir, records)
  // With nothing left that runs it, the script goes too.
  if (Object.keys(records).length === 0) rmSync(scriptPath(dir), { force: true })
  return kept
}
