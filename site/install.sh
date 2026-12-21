#!/bin/bash
# Installs the latest ArcMod release: curl -fsSL https://arc.cryo.wtf/install.sh | bash
# It downloads the DMG from GitHub releases, checks its SHA-256 and copies ArcMod into Applications. A download made
# from Terminal isn't quarantined, so there's no xattr step. An ArcMod that's already there goes to the Trash.
#
# ArcMod's own Update button runs the copy inside the app with ARCMOD_UPDATE_PID (the running ArcMod, which quits once
# the update is ready), ARCMOD_TAG (the release it offered) and ARCMOD_APP (where it's installed). ArcMod quarantines
# what it downloads, as Arc does, so an update copies the app without that flag, as a download from Terminal has it.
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
fail() { say "$*"; report "$*"; exit 1; }
cleanup() {
  local status=$?
  [ -n "$mounted" ] && hdiutil detach -quiet "$mounted" 2>/dev/null || true
  [ -n "$new" ] && rm -rf "$new"
  rm -rf "$work"
  [ -n "$lock" ] && rmdir "$lock" 2>/dev/null || true
  [ "$status" -ne 0 ] && report "$stage"
  return 0
}
trap cleanup EXIT

[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || fail "ArcMod needs a Mac with Apple Silicon."
if [ -n "$updating" ]; then
  app="${ARCMOD_APP:?}"
  case "$app" in
    /Volumes/*|*/AppTranslocation/*) fail "ArcMod is running from its disk image or Downloads. Move it to Applications, open it from there, and update again." ;;
  esac
  [ -w "$(dirname "$app")" ] || fail "ArcMod's folder ($(dirname "$app")) can't be written to, so it can't be updated in place."
  # One update at a time.
  lock="${TMPDIR:-/tmp}/arcmod-update.lock"
  mkdir "$lock" 2>/dev/null || { lock=""; fail "An update is already running."; }
else
  pgrep -f "/ArcMod.app/Contents/MacOS/Arc$" >/dev/null && fail "Quit ArcMod first, then run this again."
  dest="/Applications"
  [ -w "$dest" ] || { dest="$HOME/Applications"; mkdir -p "$dest"; }
  app="$dest/ArcMod.app"
fi

say "Downloading ArcMod…"
curl -fL --progress-bar -o "$work/ArcMod-arm64.dmg" "$base/ArcMod-arm64.dmg"
curl -fsSL -o "$work/ArcMod-arm64.dmg.sha256" "$base/ArcMod-arm64.dmg.sha256"
expected="$(awk '{print $1}' "$work/ArcMod-arm64.dmg.sha256")"
actual="$(shasum -a 256 "$work/ArcMod-arm64.dmg" | awk '{print $1}')"
[ -n "$expected" ] && [ "$expected" = "$actual" ] || fail "The download doesn't match its checksum, so nothing was installed."

stage="The update couldn't be opened, so nothing was installed."
mounted="$work/volume"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mounted" "$work/ArcMod-arm64.dmg"
[ -d "$mounted/ArcMod.app" ] || fail "The DMG has no ArcMod.app, so nothing was installed."

# The new app is copied next to the old one and checked before anything is replaced.
stage="Copying the new ArcMod failed, so the one you had is unchanged."
new="$(dirname "$app")/.ArcMod-update.$$.app"
rm -rf "$new"
ditto --noqtn "$mounted/ArcMod.app" "$new"
xattr -dr com.apple.quarantine "$new" 2>/dev/null || true
codesign --verify --deep --strict "$new" 2>/dev/null || fail "The new ArcMod's signature didn't check out, so nothing was installed."

if [ -n "$updating" ]; then
  # The update is ready, so now ArcMod can close (it watches for this line). If it stays open for 10 minutes (it asked
  # about a download and was kept open), nothing changes.
  say "ARCMOD-UPDATE-READY"
  for _ in $(seq 1 600); do kill -0 "$updating" 2>/dev/null || break; sleep 1; done
  kill -0 "$updating" 2>/dev/null && fail "ArcMod stayed open, so the update wasn't installed."
  closed=1
  sleep 1
fi

# Two renames in the same folder: the old app is only moved aside, and comes back if the new one can't take its place.
stage="The update couldn't be installed, so the ArcMod you had is back where it was."
old=""
if [ -e "$app" ]; then
  old="$(dirname "$app")/.ArcMod-old.$$.app"
  mv "$app" "$old"
fi
if ! mv "$new" "$app"; then
  [ -n "$old" ] && mv "$old" "$app"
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
