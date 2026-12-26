# ArcMod internals

Facts about Arc 1.168.0 and this repo's tooling that the code doesn't make obvious. What currently
works is in [runtime-status.md](runtime-status.md) and the
[status issue](https://github.com/CryogenicPlanet/arc/issues/1).

## Build and run

```sh
bun tools/build-mod.ts                 # /Applications/ArcMod.app from Arc 1.168.0 (installed, or bin/'s copy)
bun tools/build-mod.ts --debug         # build/ArcMod.app instead of installing
bun tools/build-mod.ts --source <abs path to a 1.168.0 Arc.app>
bun tools/build-mod.ts --agent <slug>  # an isolated agent build: own bundle, data and windows
bun tools/build-mod.ts --validation    # a separate test copy, ArcModValidation
bun tools/build-mod.ts --engine <ArcCore.framework>   # swap in another engine (ours)
tools/run-mod.sh [--agent <slug> | --validation | --debug | --app <path>]  # launch from the repo (ArcMod also opens like any app)
tools/run-mod.sh --guard               # sandbox that denies access to real Arc data (testing only)
```

Quit ArcMod before rebuilding; the builder replaces the app bundle. `bin/Arc-1.168.0-88413.app.tar.xz`
is a pristine 1.168.0 app to pass as `--source` when the installed Arc has updated.

For engine development, clone [Arc Engine](https://github.com/CryogenicPlanet/arc-engine) next to this
repo as `../arc-engine`; its tests expect that layout rather than the `engine/` submodule. The old
`no-login` branch is archived as the `no-login-final` tag; its extras are now switches in Settings → ArcMod.

## How Arc behaves

- Arc names its data folder after **CFBundleName** (`~/Library/Application Support/<name>`), Chromium's
  User Data included. `--user-data-dir` and `$HOME` are ignored by the Swift layer, so the builder's
  CFBundleName is what separates ArcMod's data.
- The ad hoc re-signed copy has no iCloud entitlement, and Arc aborts at launch in CloudKit unless
  `cloudKitSyncEnabled=false` is set in the mod's defaults domain. ArcMod.dylib writes it at load (and
  `firebaseSyncEnabled=false`) on every launch. Re-signing also loses Firebase sync, account login,
  passkeys and push, which are tied to Arc's Developer ID signature. Sparkle updates are disabled.
- `codesign` appends a 16-byte load command without checking header room. If an inserted load command
  fills the padding, it overwrites the start of `__text` (SIGILL). `tools/insert-dylib.ts` reserves room.
- Feature flags resolve default → LaunchDarkly → override. Overrides need no patch: the
  `-transientFeatureFlagOverrides 'flag-a=false|flag-b=0'` launch argument. It counts for that launch only: ArcMod
  saves its own flags (`ArcModFlagOverrides` in `mods/local/Launch.m`) in the defaults key of that name at every start,
  and drops anything else there. Up to v0.2.4 it saved the argument too, so a flag tried once stayed on.
  ArcMod starts LaunchDarkly offline, so flags otherwise take their code defaults.
- Arc's UI is The Composable Architecture (TCA) on top of `ADK`, an in-process DevTools client into
  Chromium. Chromium owns the run loop.
- `sample <pid>` works on Arc without sudo. sandbox-exec denials aren't logged on this macOS, so check
  isolation by where data actually lands.

### `NSAllowsArbitraryLoads` in Info.plist

Arc has it, ArcMod keeps it, and Chrome has it too. It lets Apple's networking (NSURLSession, WKWebView, AVFoundation)
use plain http. From the source, and a test of WebKit's media player alone, on 2026-12-23; ArcMod hasn't been run without
the key:

- **Normal tabs don't need it.** Chromium loads pages with its own network code, plain http ones too.
- **The Safari view does**, for a page, redirect or media over plain http. With the key, WebKit's player also follows a
  redirect from https to http, even to a private address. Without it, it refuses.
- **Chromium's component updater may.** On a Mac it can download components, such as the Widevine module, through
  NSURLSession (`background_downloader_mac.mm`), from the addresses Google's update server gives, which can be plain http.
- **Arc's own code** uses NSURLSession, AVFoundation and WKWebView. No service in its strings has a plain http address, but
  addresses that come from elsewhere aren't ruled out.

So don't remove it without checking component updates, the Safari view and Arc's previews.

## What the app reads from inputEvent

In Arc 1.168.0 (88413) arm64, ADK.WebContentChromium subscribes to ArcWebContents.inputEvent
with KVO at 0x10053e850 (getter 0x10053f0ec), maps the JSON through 0x10053f14c and
0x10057bef8, then assigns the result to ADK.WebContentFeatures.inputEvent at 0x10053e918.
See `ghidra/decomp/0x1005.c` around lines 50400 and 50710 and `dump/swift-types.swift` at 9181.
The WebInputEvent decoder at 0x10057c46c expects one case, with an integer id for a click
(0x10057c880) or an integer id and a required string value for an edit (0x10057ca08 and
0x10057cb28). Equality at 0x10057bdf8 includes the id and, for edits, the string.

Arc Engine sends only the event kind and DOM node id over Mojo. The browser supplies the
empty literal in `{"input":{"id":N,"value":""}}` for decoding and reports clicks as
`{"click":{"id":N}}`. The dirty flags and form submission signals are separate. Check them
with the One Little Arc groups and check password saving with the forms group. The decoder
on its own cannot tell us how every subscriber responds to repeated edits.

## Reverse-engineering assets

- `bin/Arc.arm64`: thin arm64 slice of Arc 1.168.0's executable (stripped; Swift metadata intact), in LFS.
- `dump/swift-types.swift` (Swift types; line numbers are cited across the notes), `dump/objc-classes.re.h`
  (ObjC classes with method addresses), `dump/symbol-map.tsv` (15,806 address → name entries, rebuilt by
  `bun tools/build-symbol-map.ts`), `dump/strings.txt`, `dump/stubs.txt`, `dump/launchdarkly-flags.xml`
  (852 cached flags), `dump/arc.a2s` (ipsw symbol cache).
- `ghidra/decomp/0x….c`: the full decompile, 245,970 functions in 57 shards by 1 MB address range. Address
  0x100d8868c is in `ghidra/decomp/0x100d.c`. `ghidra/functions.tsv` has every function's bounds. The
  analyzed Ghidra project (`ghidra/project/Arc`) is local only; `tools/ghidra-post.sh` reruns the exports.
- Image base is `0x100000000`. `sample` prints `load address + 0xOFF`; the Ghidra address is base + OFF.
- Tools: Ghidra 12.1.4 (`/opt/homebrew/opt/ghidra`) with JDK 21 (keg-only; set `JAVA_HOME`), ipsw 3.1.725.

## Profiling

`bun tools/profile-arc.ts [secs] [--delay N] [--app stock|mod|validation | --pid N]` samples a running Arc
and maps stripped frames through `ghidra/functions.tsv`. It ranks hot functions and reports the non-wait
sample share; that isn't CPU utilization or latency. `bun tools/symbolize.ts <offset>…` maps single
offsets. Arc is idle at rest, so profile while switching spaces, hovering the sidebar or using the
command bar.

## Other notes

- [local-mode.md](local-mode.md) and [local-guard-audit.md](local-guard-audit.md): every account-free patch
  and the guards that were resolved, with addresses.
- [shortcut-audit.md](shortcut-audit.md) and `shortcut-inventory.json`: all 162 menu actions and their
  shortcut routing.
- [agent-sessions.md](agent-sessions.md) and [computer-use-tools.md](computer-use-tools.md): isolated agent
  builds and the MCP browser tools. [browser-agent-benchmark-2026-10-13.md](browser-agent-benchmark-2026-10-13.md)
  compares them with Computer Use.
- [perf-wins.md](perf-wins.md): measured performance findings from 2026-10-12. Historical; what was applied
  is in runtime-status.md.
