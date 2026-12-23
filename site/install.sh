#!/bin/bash
# Installs the latest ArcMod release: curl -fsSL https://arc.cryo.wtf/install.sh | bash
# It downloads the DMG from GitHub releases, checks its SHA-256 and copies ArcMod into Applications. A download made
# from Terminal isn't quarantined, so there's no xattr step. An ArcMod that's already there goes to the Trash.
#
# ArcMod's own Update button runs the copy inside the app with ARCMOD_UPDATE_PID (the running ArcMod, which quits once
# the update is ready), ARCMOD_TAG (the release it offered) and ARCMOD_APP (where it's installed). ArcMod quarantines
# what it downloads, as Arc does, so an update copies the app without that flag, as a download from Terminal has it.
# The Cancel button in ArcMod sends SIGTERM, which stops the update at any point before the old app is moved.
set -euo pipefail

tag="${ARCMOD_TAG:-}"
updating="${ARCMOD_UPDATE_PID:-}"
base="https://github.com/CryogenicPlanet/arc/releases/latest/download"
if [ -n "$tag" ]; then
  [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Not a release: $tag"; exit 1; }
  base="https://github.com/CryogenicPlanet/arc/releases/download/$tag"
fi

work="$(mktemp -d)"
mounted=""
lock=""
child=""     # the step that's running now, so a stop doesn't wait for it
reported=""
closed=""   # ArcMod has quit for the update, so a failure from here on reopens it.
new=""
stage="The download didn't finish. Check your connection and try again."
app=""
say() { printf '%s\n' "$*"; }
alert() {
  osascript - "$1" >/dev/null 2>&1 <<'EOF' || true
on run argv
  display alert "ArcMod couldn't update" message (item 1 of argv)
end run
EOF
}
report() {
  [ -n "$updating" ] && [ -z "$reported" ] || return 0
  reported=1
  say "ARCMOD-UPDATE-FAILED"
  alert "$1"
  if [ -n "$closed" ] && [ -n "$app" ] && [ -d "$app" ]; then open "$app" || true; fi
}
# The alert comes last, from cleanup: it stays until someone closes it, and by then the next update can start.
fail() { say "$*"; stage="$*"; exit 1; }
# Runs a long step so that a signal is handled at once. Bash otherwise waits for the step to end first.
run() {
  local status=0
  "$@" &
  child=$!
  wait "$child" || status=$?
  child=""
  return "$status"
}
stop() {
  trap '' TERM INT HUP
  [ -n "$child" ] && kill "$child" 2>/dev/null && wait "$child" 2>/dev/null || true
  child=""
  reported=1   # whoever stopped it knows
  if [ -n "$updating" ]; then say "ARCMOD-UPDATE-CANCELLED"; else say "Stopped. Nothing was installed."; fi
  exit 143
}
# A download that can't connect, or gets less than 1 KB/s for 30 s, ends instead of waiting forever.
download() { run curl -fL --connect-timeout 20 --speed-limit 1000 --speed-time 30 "$@"; }
# One update at a time. The lock is a link to its owner's process ID, so it never exists without an owner, and one whose
# owner was killed doesn't block the next update.
take_lock() {
  local path="${TMPDIR:-/tmp}/arcmod-update.owner" owner
  for _ in 1 2 3; do
    if ln -sh "$$" "$path" 2>/dev/null; then lock="$path"; return 0; fi
    owner="$(readlink "$path" 2>/dev/null || true)"
    # The ID may belong to another program by now, or to this one.
    if [ "$owner" != "$$" ]; then
      case "$(ps -ww -o command= -p "${owner:-0}" 2>/dev/null || true)" in
        *arcmod-install*|*install.sh*) break ;;
      esac
    fi
    rm -f "$path"
  done
  fail "An update is already running."
}
# Whether this very copy of ArcMod is open. Test and preview builds have other names, so they don't count.
is_open() {
  ps -axww -o command= | program="$app/Contents/MacOS/Arc" awk '$0 == ENVIRON["program"] || index($0, ENVIRON["program"] " ") == 1 { found = 1 } END { exit !found }'
}
has_lock() { [ "$(readlink "$lock" 2>/dev/null || true)" = "$$" ]; }
cleanup() {
  local status=$?
  trap '' TERM INT HUP   # or a second Cancel would leave some of this behind
  # One step that fails, such as a disk image that's still busy, mustn't skip the rest.
  set +e
  [ -n "$mounted" ] && { hdiutil detach -quiet "$mounted" 2>/dev/null || hdiutil detach -quiet -force "$mounted" 2>/dev/null; }
  [ -n "$new" ] && rm -rf "$new"
  rm -rf "$work"
  [ -n "$lock" ] && has_lock && rm -f "$lock"
  [ "$status" -ne 0 ] && report "$stage"
  return 0
}
trap cleanup EXIT
trap stop TERM INT HUP

[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || fail "ArcMod needs a Mac with Apple Silicon."
if [ -n "$updating" ]; then
  app="${ARCMOD_APP:?}"
  case "$app" in
    /Volumes/*|*/AppTranslocation/*) fail "ArcMod is running from its disk image or Downloads. Move it to Applications, open it from there, and update again." ;;
  esac
  [ -w "$(dirname "$app")" ] || fail "ArcMod's folder ($(dirname "$app")) can't be written to, so it can't be updated in place."
  take_lock
else
  pgrep -f "/ArcMod\.app/Contents/MacOS/Arc( |$)" >/dev/null && fail "Quit ArcMod first, then run this again."
  dest="/Applications"
  [ -w "$dest" ] || { dest="$HOME/Applications"; mkdir -p "$dest"; }
  app="$dest/ArcMod.app"
fi

say "Downloading ArcMod…"
download --progress-bar -o "$work/ArcMod-arm64.dmg" "$base/ArcMod-arm64.dmg"
download -sS -o "$work/ArcMod-arm64.dmg.sha256" "$base/ArcMod-arm64.dmg.sha256"
expected="$(awk '{print $1}' "$work/ArcMod-arm64.dmg.sha256")"
actual="$(shasum -a 256 "$work/ArcMod-arm64.dmg" | awk '{print $1}')"
[ -n "$expected" ] && [ "$expected" = "$actual" ] || fail "The download doesn't match its checksum, so nothing was installed."

stage="The update couldn't be opened, so nothing was installed."
mounted="$work/volume"
# Not with run: an attach that's killed can leave the disk image mounted.
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mounted" "$work/ArcMod-arm64.dmg"
[ -d "$mounted/ArcMod.app" ] || fail "The DMG has no ArcMod.app, so nothing was installed."

# The new app is copied next to the old one and checked before anything is replaced.
stage="Copying the new ArcMod failed, so the one you had is unchanged."
new="$(dirname "$app")/.ArcMod-update.$$.app"
rm -rf "$new"
run ditto --noqtn "$mounted/ArcMod.app" "$new"
xattr -dr com.apple.quarantine "$new" 2>/dev/null || true
codesign --verify --deep --strict "$new" 2>/dev/null || fail "The new ArcMod's signature didn't check out, so nothing was installed."

if [ -n "$updating" ]; then
  # The update is ready, so now ArcMod can close (it watches for this line). If it stays open for 10 minutes (it asked
  # about a download and was kept open), nothing changes.
  say "ARCMOD-UPDATE-READY"
  for _ in $(seq 1 600); do kill -0 "$updating" 2>/dev/null || break; sleep 1; done
  kill -0 "$updating" 2>/dev/null && fail "ArcMod stayed open, so the update wasn't installed."
  sleep 1
fi
# Someone may have quit ArcMod during the download and opened it again, or opened it during a Terminal install.
is_open && fail "ArcMod was opened while the update was on its way, so nothing was installed. Update again and leave it closed until it opens by itself."
[ -z "$updating" ] || closed=1

# Two renames in the same folder: the old app is only moved aside, and comes back if the new one can't take its place.
# From here on nothing stops it halfway.
trap '' TERM INT HUP
[ -z "$lock" ] || has_lock || fail "Another update started, so this one wasn't installed."
stage="The update couldn't be installed, so the ArcMod you had is back where it was."
old=""
if [ -e "$app" ]; then
  old="$(dirname "$app")/.ArcMod-old.$$.app"
  mv "$app" "$old"
fi
if ! mv "$new" "$app"; then
  if [ -n "$old" ] && ! mv "$old" "$app"; then
    fail "The update couldn't be installed, and the ArcMod you had couldn't be moved back. It's still there under a hidden name. To get it back, run this in Terminal: mv \"$old\" \"$app\""
  fi
  fail "$stage"
fi
new=""
if [ -n "$old" ]; then
  mv "$old" "$HOME/.Trash/ArcMod $(date +%Y-%m-%d\ %H.%M.%S).app" 2>/dev/null || rm -rf "$old"
  say "Moved the ArcMod you had to the Trash."
fi

if [ -n "$updating" ]; then
  open "$app"
  exit 0
fi
say "ArcMod is in $(dirname "$app"). Opening it…"
say "macOS will ask to let ArcMod use \"Arc Safe Storage\": choose Always Allow."
say "To bring your Arc over, choose Import when ArcMod offers it, or ArcMod → Import from Arc… later."
open "$app"
