/**
 * O5: the `c3code` command an agent in a terminal runs to talk to C3Code (decision 2 of the
 * plan after O4: MCP tools for agents in a chat, this command for agents in a terminal, one set
 * of rules). A small shell script, so it needs nothing the agent's sandbox may lack.
 *
 * It finds its launch's folder (files.ts) in CALLS_ENV, writes the request there with the
 * launch's credential, and waits for the answer. It never talks to the network. C3Code puts it
 * first on the launch's PATH, so a CLI can allow this one command by its name.
 *
 * Exit codes: 0 done, 1 refused (the reason is printed), 2 wrong use, 3 not in a C3Code
 * terminal, 4 no answer yet (the request is kept and handled when C3Code runs).
 */
import { chmodSync, mkdirSync, renameSync } from "node:fs"
import { join } from "node:path"
import { writeSecretFile } from "../security/files.ts"

export const CALLS_ENV = "C3CODE_CALLS"
/** Seconds the command waits for an answer; tests set it lower. */
export const CALLS_WAIT_ENV = "C3CODE_WAIT"
export const COMMAND_NAME = "c3code"

export const COMMAND_SCRIPT = `#!/bin/sh
# C3Code's command for an agent in a terminal. Run "c3code guide" to see how to use it.
PATH=/usr/bin:/bin:$PATH
dir=$${CALLS_ENV}
if [ -z "$dir" ] || [ ! -f "$dir/token" ] || [ ! -d "$dir/requests" ]; then
  echo "c3code: this terminal was not started by C3Code, or its launch has ended." >&2
  exit 3
fi
case "$1" in
  guide|help|--help|-h|"")
    cat "$dir/guide"
    exit 0 ;;
  check)
    if [ $# -ne 1 ]; then echo "c3code: check takes nothing after it." >&2; exit 2; fi ;;
  ask|submit|progress)
    if [ $# -ne 2 ] || [ -z "$2" ]; then
      echo "c3code: $1 takes one text, in quotes, or - to read it from standard input. Run: c3code guide" >&2
      exit 2
    fi ;;
  *)
    echo "c3code: there is no command \\"$1\\". Run: c3code guide" >&2
    exit 2 ;;
esac
umask 077
n=0
while :; do
  id="$(date +%s)-$$-$n"
  mkdir "$dir/requests/.$id" 2>/dev/null && break
  n=$((n + 1))
  if [ $n -ge 100 ]; then echo "c3code: cannot write the request." >&2; exit 3; fi
done
request="$dir/requests/.$id"
fail() {
  rm -rf "$request"
  echo "c3code: cannot write the request." >&2
  exit 3
}
cp "$dir/token" "$request/token" || fail
printf '%s' "$1" > "$request/op" || fail
if [ "$1" != check ]; then
  if [ "$2" = - ]; then cat > "$request/text" || fail; else printf '%s' "$2" > "$request/text" || fail; fi
fi
mv "$request" "$dir/requests/$id" || fail
wait=\${${CALLS_WAIT_ENV}:-60}
tries=0
while [ ! -f "$dir/responses/$id" ]; do
  tries=$((tries + 1))
  if [ $tries -gt $((wait * 5)) ]; then
    if [ "$1" = check ]; then
      echo "c3code: C3Code has not answered. Try again later." >&2
    else
      echo "c3code: C3Code has not answered yet. Your request is kept, and C3Code handles it when it runs. Do not send it again; end your turn." >&2
    fi
    exit 4
  fi
  sleep 0.2
done
answer="$dir/responses/$id"
state=$(head -n 1 "$answer")
tail -n +2 "$answer"
rm -f "$answer"
[ "$state" = ok ] && exit 0
exit 1
`

/** Writes the command into `dir` (0700), replacing what was there in one step, and returns the folder. */
export const writeCommand = (dir: string): string => {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, COMMAND_NAME)
  writeSecretFile(`${path}.new`, COMMAND_SCRIPT)
  chmodSync(`${path}.new`, 0o700)
  renameSync(`${path}.new`, path)
  return dir
}
