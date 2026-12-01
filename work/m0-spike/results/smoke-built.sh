#!/bin/zsh
# Usage: smoke-built.sh <project copy> <port>. Runs the built server, makes one MCP write, then stops that process only.
HERE=${0:A:h}
cd "$1/apps/server" || exit 2
N=$1/node_modules/.bin/node
DB=$(mktemp -d)/m0.db
LOG=$(mktemp)
M0_DB=$DB M0_PORT=$2 $N dist/main.mjs > $LOG 2>&1 &
PID=$!
for i in {1..40}; do grep -q Listening $LOG && break; sleep 0.1; done
grep -oE "node v[0-9.]+" $LOG | head -1
"$HERE/mcp-add.sh" $2 "built smoke" | grep -oE '"structuredContent":\{[^}]*\}'
kill $PID; wait $PID 2>/dev/null; echo "stopped (exit $?)"
