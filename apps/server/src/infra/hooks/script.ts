/**
 * O4: the hook script the user's Claude Code and Codex run on their events, once C3Code's
 * hooks are installed (install.ts). One small shell script for every CLI, since a hook runs
 * on every tool call: starting Node each time would slow the agent down.
 *
 * Outside a C3Code terminal it does nothing: HOOK_CONFIG_ENV is set only there. Inside, it
 * posts what the CLI gave it to the local server. The address and the launch's hook token are
 * in a file only the user can read (launchFiles.ts), so neither is in the environment or on a
 * command line; the file is read on every call, so an agent that outlives the server finds
 * the next one. If no server answers, the event is put in the launch's `.spool` folder for it.
 *
 * It never prints anything (a CLI could take that as the hook's decision) and always exits 0,
 * so it can never block or change what the agent does.
 */
export const HOOK_CONFIG_ENV = "C3_HOOK_CONFIG"
export const HOOK_PATH = "/hook"
/** Which CLI called, and an id for this call, so one that arrives twice counts once. */
export const HOOK_PROVIDER_HEADER = "x-c3code-provider"
export const HOOK_ID_HEADER = "x-c3code-hook-id"

export const HOOK_SCRIPT = `#!/bin/sh
# C3Code's hook. Installed by "pnpm c3code hooks install"; remove it with "pnpm c3code hooks uninstall".
# It does nothing outside a C3Code terminal, prints nothing, and always exits 0.
exec >/dev/null 2>&1
PATH=/usr/bin:/bin:$PATH
umask 077
config=$${HOOK_CONFIG_ENV}
if [ -z "$config" ] || [ ! -f "$config" ] || [ -n "$CLAUDE_JOB_DIR" ]; then
  cat
  exit 0
fi
id="$(date +%s)-$$"
body=$(cat)
code=$(printf '%s' "$body" | curl -q -s -o /dev/null -w '%{http_code}' --noproxy '*' \\
  --connect-timeout 1 --max-time 2 -K "$config" -H 'content-type: application/json' \\
  -H "${HOOK_PROVIDER_HEADER}: $1" -H "${HOOK_ID_HEADER}: $id" --data-binary @-)
case "$code" in
  2??|400|413) exit 0 ;;
esac
# No server, or one that does not know this launch yet: keep the event for it.
spool="\${config%.curl}.spool"
[ -d "$spool" ] || exit 0
[ "$(ls "$spool" | wc -l)" -lt 1000 ] || exit 0
printf '%s' "$body" > "$spool/.$id" && mv "$spool/.$id" "$spool/$id.$1.json"
exit 0
`

/** Quoted for any shell the CLI may use (sh, bash, zsh, fish). Paths with a quote or backslash are refused. */
const quoted = (path: string) => {
  if (/['\\\n]/.test(path)) throw new Error(`C3Code's hook cannot be installed at ${path}`)
  return `'${path}'`
}

const COMMAND_START = `/bin/sh -c 'if [ -n "$${HOOK_CONFIG_ENV}" ] && [ -f "$0" ]; then exec /bin/sh "$0" "$1"; fi; cat >/dev/null' `

/**
 * The command in the CLI's settings. Codex trusts a command by its hash, so it stays the same
 * between versions; what changes is the script it runs. With the script gone, or outside a
 * C3Code terminal, it only reads its input.
 */
export const hookCommand = (scriptPath: string, provider: string) => `${COMMAND_START}${quoted(scriptPath)} ${provider}`

/** Where the script is, inside C3Code's folder. */
export const SCRIPT_PLACE = "agent-hooks/hook.sh"

/** Whether a command in the user's settings is C3Code's, wherever C3Code's folder was. */
export const isHookCommand = (command: unknown): boolean =>
  typeof command === "string" && command.startsWith(COMMAND_START) && command.includes(`/${SCRIPT_PLACE}' `)
