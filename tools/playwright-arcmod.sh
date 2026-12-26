#!/bin/sh -p
# Starts tools/playwright-arcmod.ts away from the folder a session starts in, and without its environment. Bun runs code
# named in bunfig.toml, tsconfig.json, .env and BUN_OPTIONS, and a project can bring all of those.
#   tools/playwright-arcmod.sh /absolute/path/to/bun
# -p keeps the shell itself from taking functions or a start file from the environment.
unset CDPATH
bun=$1
case "$bun" in /*) shift ;; *) echo "Usage: $0 /absolute/path/to/bun" >&2; exit 1 ;; esac
project=$(/bin/pwd -P 2>/dev/null)
[ -n "$project" ] && [ -d "$project" ] || { echo "The folder this was started in is gone" >&2; exit 1; }
repo=$(cd "$(/usr/bin/dirname "$0")/.." && /bin/pwd -P) || exit 1
user=$(/usr/bin/id -un)
case "$user" in ""|*[!A-Za-z0-9._-]*) echo "Can't find the home folder of $user" >&2; exit 1 ;; esac
# From the account, not from $HOME.
eval "home=~$user"
temporary=$(/usr/bin/getconf DARWIN_USER_TEMP_DIR)
# The unit tests have a home folder of their own.
[ "$1" = "--validation" ] && [ -n "$ARCMOD_TEST_HOME" ] && home=$ARCMOD_TEST_HOME
cd "$repo" || exit 1
# Codex runs several conversations in one process. This number tells them apart.
exec /usr/bin/env -i HOME="$home" TMPDIR="$temporary" PATH=/usr/bin:/bin:/usr/sbin:/sbin CODEX_THREAD_ID="$CODEX_THREAD_ID" \
  "$bun" --config=/dev/null --no-env-file "--tsconfig-override=$repo/tsconfig.json" "$repo/tools/playwright-arcmod.ts" "--project=$project" "$@"
