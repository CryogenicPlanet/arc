#!/bin/bash
# Installs the latest ArcMod release: curl -fsSL https://arc.cryo.wtf/install.sh | bash
# It downloads the DMG from GitHub releases, checks its SHA-256 and copies ArcMod into Applications. A download made
# this way isn't quarantined, so there's no xattr step. An ArcMod that's already there goes to the Trash first.
set -euo pipefail

base="https://github.com/CryogenicPlanet/arc/releases/latest/download"
say() { printf '%s\n' "$*"; }
fail() { say "$*"; exit 1; }

[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || fail "ArcMod needs a Mac with Apple Silicon."
pgrep -f "/ArcMod.app/Contents/MacOS/Arc$" >/dev/null && fail "Quit ArcMod first, then run this again."

work="$(mktemp -d)"
mounted=""
cleanup() {
  [ -n "$mounted" ] && hdiutil detach -quiet "$mounted" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

say "Downloading ArcMod…"
curl -fL --progress-bar -o "$work/ArcMod-arm64.dmg" "$base/ArcMod-arm64.dmg"
curl -fsSL -o "$work/ArcMod-arm64.dmg.sha256" "$base/ArcMod-arm64.dmg.sha256"
expected="$(awk '{print $1}' "$work/ArcMod-arm64.dmg.sha256")"
actual="$(shasum -a 256 "$work/ArcMod-arm64.dmg" | awk '{print $1}')"
[ -n "$expected" ] && [ "$expected" = "$actual" ] || fail "The download doesn't match its checksum, so nothing was installed."

mounted="$work/volume"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mounted" "$work/ArcMod-arm64.dmg"
[ -d "$mounted/ArcMod.app" ] || fail "The DMG has no ArcMod.app, so nothing was installed."

dest="/Applications"
[ -w "$dest" ] || { dest="$HOME/Applications"; mkdir -p "$dest"; }
old=""
if [ -e "$dest/ArcMod.app" ]; then
  old="$HOME/.Trash/ArcMod $(date +%Y-%m-%d\ %H.%M.%S).app"
  mv "$dest/ArcMod.app" "$old"
fi
if ! ditto "$mounted/ArcMod.app" "$dest/ArcMod.app"; then
  rm -rf "$dest/ArcMod.app"
  [ -n "$old" ] && mv "$old" "$dest/ArcMod.app"
  fail "Copying ArcMod failed, so the one you had is back where it was."
fi
[ -n "$old" ] && say "Moved the ArcMod you had to the Trash."

say "ArcMod is in $dest. Opening it…"
say "macOS will ask to let ArcMod use \"Arc Safe Storage\": choose Always Allow."
open "$dest/ArcMod.app"
