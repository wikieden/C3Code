#!/bin/zsh
# Usage: run-checks.sh <project copy> <log prefix>, both absolute paths. Installs from the lockfile, then runs each check.
set -u
dir=$1; log=$2
export NPM_CONFIG_USERCONFIG="${0:A:h}/empty.npmrc"
cd "$dir" || exit 2
fail=0
pnpm install --frozen-lockfile > "$log-install.log" 2>&1; r=$?; echo "install: exit $r"; [ $r -ne 0 ] && exit 1
for s in versions typecheck typecheck:plain check:effect-mistake lint fmt:check test build; do
  pnpm -s $s > "$log-${s//:/-}.log" 2>&1; r=$?; echo "$s: exit $r"; [ $r -ne 0 ] && fail=1
done
grep -h "node-check" "$log-build.log"
grep -hE "Tests " "$log-test.log"
exit $fail
