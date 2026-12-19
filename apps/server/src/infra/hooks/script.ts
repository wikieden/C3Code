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
 * O6: in a launch that may (HOOK_ANSWERS_ENV), the server can say that the user is being asked
 * about this call. The script then waits, asking the server again and again, so an answer is
 * found even after the server restarted, and prints it as the hook's decision. Without one:
 *   - a permission question is left to the CLI, which asks in its terminal as it always does;
 *   - a guarded command is refused, also when no server runs (the launch's `.guard` file, a
 *     rough form of the list). Nothing is ever approved by itself.
 * It stops waiting long before the CLI would stop the hook, since a CLI goes on with the
 * command when its hook takes too long (tried on Claude Code 2.1.352 and Codex 0.174.0).
 *
 * Otherwise it prints nothing, and it always exits 0.
 */
import { commandReply } from "./replies.ts"

export const HOOK_CONFIG_ENV = "C3_HOOK_CONFIG"
/**
 * O6: set when the launch started with this version's hooks installed in full. An older
 * installation stops a hook after 5 seconds, so it must never be given a question to wait for.
 */
export const HOOK_ANSWERS_ENV = "C3_HOOK_ANSWERS"
export const HOOK_PATH = "/hook"
/** Which CLI called, and an id for this call, so one that arrives twice counts once. */
export const HOOK_PROVIDER_HEADER = "x-c3code-provider"
export const HOOK_ID_HEADER = "x-c3code-hook-id"
/** O6: "can" on a call that may be made to wait, "wait" when it asks for the answer. */
export const HOOK_ANSWER_HEADER = "x-c3code-hook-answer"

/** How long a hook waits for the user, in seconds. */
export const ANSWER_WAIT_S = 24 * 3600
/**
 * How long the CLIs let a hook that can wait run, in seconds. A week: if the Mac sleeps
 * meanwhile, the script must still give up before the CLI does.
 */
export const ASKING_HOOK_TIMEOUT_S = 7 * 24 * 3600
/** How many seconds without a server before the script goes on without an answer. */
const NO_SERVER_S = 20

/** What the script prints by itself. Quoted for the script: it must hold no single quote. */
const NO_SERVER = commandReply(
  "deny",
  "C3Code is not running, so the user cannot be asked. This may contain a command on the list of guarded commands, so it was not run. Go on with other work, or end your turn and say what waits for approval.",
)

export const HOOK_SCRIPT = `#!/bin/sh
# C3Code's hook. Installed by "pnpm c3code hooks install"; remove it with "pnpm c3code hooks uninstall".
# It does nothing outside a C3Code terminal and always exits 0. The only thing it ever prints is
# the user's answer to a permission question, or that a guarded command may not run.
exec 3>&1 >/dev/null 2>&1
PATH=/usr/bin:/bin:$PATH
umask 077
config=$${HOOK_CONFIG_ENV}
if [ -z "$config" ] || [ ! -f "$config" ] || [ -n "$CLAUDE_JOB_DIR" ]; then
  cat
  exit 0
fi
id="$(date +%s)-$$"
body=$(cat)
base="\${config%.curl}"
provider=$1
nl='
'
no_server='${NO_SERVER}'
say() {
  printf '%s' "$1" >&3
  exit 0
}
# $1: none, can or wait; $2: the longest wait in seconds. The call is read from stdin.
send() {
  curl -q -s -w '\\n%{http_code}' --noproxy '*' --connect-timeout 1 --max-time "$2" -K "$config" \\
    -H 'content-type: application/json' -H "${HOOK_PROVIDER_HEADER}: $provider" -H "${HOOK_ID_HEADER}: $id" \\
    -H "${HOOK_ANSWER_HEADER}: $1" --data-binary @- 3>&-
}
answered() {
  code=\${1##*"$nl"}
  reply=\${1%"$nl"*}
}
# Whether this may be a command on the user's list, as far as it can be told without the server.
guarded() {
  [ -n "$${HOOK_ANSWERS_ENV}" ] && [ -f "$base.guard" ] || return 1
  printf '%s' "$body" | grep -q -E '"hook_event_name" *: *"PreToolUse"' || return 1
  printf '%s' "$body" | grep -q -E '"tool_name" *: *"(Bash|Monitor)"' || return 1
  printf '%s' "$body" | grep -q -i -E -f "$base.guard"
}
can=none
[ -n "$${HOOK_ANSWERS_ENV}" ] && can=can
tries=0
while :; do
  answered "$(printf '%s' "$body" | send "$can" 2)"
  case "$code" in
    200) say "$reply" ;;
    202) break ;;
    2??) exit 0 ;;
    400|413) guarded && say "$no_server"; exit 0 ;;
  esac
  # No server, or one that does not know this launch yet.
  if guarded; then
    [ "$tries" -lt ${NO_SERVER_S} ] || say "$no_server"
    tries=$((tries + 1))
    sleep 1
    continue
  fi
  # Keep the event for it.
  spool="$base.spool"
  [ -d "$spool" ] || exit 0
  [ "$(ls "$spool" | wc -l)" -lt 1000 ] || exit 0
  printf '%s' "$body" > "$spool/.$id" && mv "$spool/.$id" "$spool/$id.$provider.json"
  exit 0
done
# The user is being asked. What to print if no answer ever comes:
otherwise=$reply
began=$(date +%s)
tries=0
while [ "$tries" -lt ${NO_SERVER_S} ] && [ $(($(date +%s) - began)) -lt ${ANSWER_WAIT_S} ]; do
  answered "$(send wait 10 </dev/null)"
  case "$code" in
    200) say "$reply" ;;
    202) tries=0; continue ;;
    204) exit 0 ;;
    401) ;;
    4??) say "$otherwise" ;;
  esac
  tries=$((tries + 1))
  sleep 1
done
say "$otherwise"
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
