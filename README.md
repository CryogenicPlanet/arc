# ArcMod

ArcMod is a modified copy of the [Arc browser](https://arc.net) for macOS that you can use
without an Arc account. Arc's own services are blocked, it's a little lighter, and coding
agents (Codex, Claude Code) get browser tools of their own.

> **Work in progress.** This is an experimental mod I use day to day. Expect rough edges.
> Known problems are tracked in the pinned [status issue](https://github.com/CryogenicPlanet/arc/issues/1).

ArcMod builds a **separate app** next to your normal Arc. Your installed Arc and its data are
never modified.

ArcMod runs on Arc's own engine by default. Its sister repo,
[**Arc Engine**](https://github.com/CryogenicPlanet/arc-engine), rebuilds that engine
(Arc's `ArcCore.framework`) from Chromium source, so ArcMod can keep getting Chromium security
updates after Arc shuts down on 2026-12-22. See [Arc Engine](#arc-engine-experimental).

Not affiliated with The Browser Company.

## Quick start

### Download the DMG

Grab the latest Apple Silicon build from **[arc.cryo.wtf](https://arc.cryo.wtf)** (or [GitHub Releases](https://github.com/CryogenicPlanet/arc/releases)), drag **ArcMod** into **Applications**, and clear macOS quarantine once (builds are ad-hoc signed, not notarized):

```sh
xattr -dr com.apple.quarantine /Applications/ArcMod.app
```

Then open ArcMod like any other app.

### Build from source

You need an Apple Silicon Mac with Xcode Command Line Tools (`xcode-select --install`),
[Bun](https://bun.sh) and [Git LFS](https://git-lfs.com).

```sh
git lfs install
git clone https://github.com/CryogenicPlanet/arc.git
cd arc
bun install
bun tools/build-mod.ts   # builds ArcMod and puts it in /Applications
open -a ArcMod
```

That's it. From now on, open ArcMod like any other app. The build takes about a minute the
first time and a few seconds after that.

What just happened? ArcMod only builds from Arc **1.168.0**, and the repo includes a copy of it
in `bin/`. The builder uses `/Applications/Arc.app` while it's still 1.168.0; otherwise it
unpacks the included copy into `build/source/` once. Then it patches a copy of that app, signs
it on your Mac and installs it as `/Applications/ArcMod.app` (`~/Applications` if you can't write
to `/Applications`).

- Quit ArcMod before you rebuild.
- ArcMod keeps your cookies and saved passwords under the Keychain item Arc uses, "Arc Safe
  Storage". The first time a new build opens, macOS asks to let ArcMod use it: enter your login
  password and choose **Always Allow**. Each build is signed on your Mac, so macOS asks again
  after you rebuild or update.
- ArcMod builds from before October 25, 2026 used Chromium's fixed test key instead. The first
  time a newer build opens on that data, it opens Terminal and moves your saved cookies and
  passwords to the Keychain (`bun tools/keychain-profile.ts`; macOS asks to let `security` read
  "Arc Safe Storage"), then reopens.
- The clone downloads about 730 MB through Git LFS: about 380 MB of Arc in `bin/` and about
  350 MB of reverse-engineering files. To skip the latter, clone with
  `GIT_LFS_SKIP_SMUDGE=1`, then run `git lfs pull --include="bin/*"`.

## Staying up to date

ArcMod checks this repo's GitHub releases once a day and adds **Update to vX.Y.Z…** to the
**ArcMod** menu when there's a new one. Choosing it opens Terminal, which updates your checkout
to the release and builds the new ArcMod with the same engine while you keep browsing. Then it
asks ArcMod to quit, swaps in the new build and reopens it. If anything goes wrong, your
current ArcMod stays as it is.

You can also check by hand with **ArcMod → Check for Updates…**. The daily check is the one
request ArcMod makes on its own, to `api.github.com`; turn it off with **ArcMod → Check for
Updates Automatically**.

From a terminal, the same update is:

```sh
bun tools/update.ts           # update to the newest release and rebuild
bun tools/update.ts --check   # only report
```

If ArcMod is open, the update builds first and then waits for you to quit it. It needs a
checkout without local changes. Arc itself never updates: ArcMod stays on
Arc 1.168.0's app.

## What it does

- **No sign-in.** The account onboarding screen never opens. Windows, tabs, links, keyboard
  shortcuts and Settings work without an account. No fake account or token is created; Arc's
  own account checks are left in place.
- **Blocks The Browser Company's services.** Requests from Arc's native code to its backend,
  sync, LaunchDarkly, Sentry, Segment and Datadog fail locally.
- **One Little Arc.** Links reuse the open Little Arc window instead of opening a new one each
  time. Turn it off in **Settings → ArcMod** to get Arc's behavior back.
- **Lighter.** State files are written as compact JSON, LaunchDarkly starts offline and some
  background telemetry is turned off.
- **Arc's app icons.** All seven icons in **Settings → Icon** are available, not just the
  Original. Each one gets a small **MOD** badge so you can tell ArcMod from Arc.
- **Tidy Tabs and Tidy Tab Titles, without Arc's servers.** Groups your Today tabs and shortens the titles of tabs
  you pin, using the Codex or Claude Code you already have. Off until you turn them on. See [Tidy Tabs](#tidy-tabs).
- **Agent browser tools.** A local MCP server gives each coding agent its own isolated
  background browser. See [Agent browser tools](#agent-browser-tools).
- **Separate data.** ArcMod keeps everything in `~/Library/Application Support/ArcMod`.

## Settings

ArcMod's own settings are in **Settings → ArcMod** (also **ArcMod → ArcMod Settings…** in the
menu bar):

- **Show ARC MOD in the sidebar** and **Show the MOD badge on the app icon** turn the marker at
  the bottom of the sidebar and the badge on the Dock and Finder icon on or off.
- **App name** changes the name in the menu bar, Dock and Finder, for example back to "Arc". It
  takes effect the next time ArcMod starts, and rebuilds keep it. ArcMod's data stays in
  `~/Library/Application Support/ArcMod` whatever you call it.
- **One Little Arc** makes every link reuse the open Little Arc. Turn it off for Arc's behavior.
- **Group Today tabs with AI** and **Shorten titles when you pin a tab** turn on [Tidy Tabs](#tidy-tabs) and Tidy Tab Titles.
- **Agent browser tools** lets coding agents open their own background browsers.
- **Import from Arc** and **Updates** are there too.

To use ArcMod as plain Arc without an account, turn off the marker, the badge, One Little Arc
and the agent tools. Account-free use, service blocking and the performance changes stay on.

## What you give up

We're working on bringing back what we can.

- Arc account features: sync across devices, Arc Max AI features other than Tidy Tabs and Tidy Tab
  Titles, and calendar and email previews.
- iCloud and push notifications. Passkeys in iCloud Keychain or with Touch ID need Google Chrome's help (see
  [Passkeys](#passkeys)). The copy is re-signed on your Mac, and Apple ties those features to
  Arc's original signature.
- Arc's own updates. ArcMod stays on Arc 1.168.0's app and updates only from this repo.

> **Security updates.** By default ArcMod runs on Arc's own engine, which stops getting Chromium
> security fixes when Arc shuts down on 2026-12-22. [Arc Engine](#arc-engine-experimental) is how
> ArcMod keeps getting them: each Chromium security release becomes a new Arc Engine build, an
> ArcMod release pins it, and updating ArcMod picks it up. Until Arc Engine is ready for daily
> use, it's something you opt into.

## Bring your logins over

ArcMod starts with an empty profile. To keep your sites signed in, copy your normal Arc
profile into it: choose **ArcMod → Import from Arc…**. Terminal asks ArcMod to quit, waits for
you to quit Arc, copies your data and reopens ArcMod.

This copies cookies, site storage, extensions, history and permissions. Sidebar spaces and Arc
account data aren't copied. To run it from a terminal instead, quit both browsers, then run
`bun tools/import-arc-data.ts`.

- Your Arc data is only read, and nothing is decrypted: ArcMod uses Arc's own Keychain item, so
  the copy works as it is. ArcMod's previous profile is kept as `Default.pre-import-<timestamp>`.
- Test (`--validation`) and agent builds keep their data under Chromium's fixed test key, so
  importing into them isn't offered. Don't sign in to real accounts in them.

## Tidy Tabs

Arc's Tidy Tabs sorts Today tabs into named groups. ArcMod runs it with a coding agent you already have, so
you need [Codex](https://github.com/openai/codex) or [Claude Code](https://claude.com/claude-code), installed and
signed in. Codex with GPT-6 Luna goes first; Claude Code with Haiku takes over when Codex is missing or fails.

Turn on **Settings → ArcMod → Group Today tabs with AI**. Then, with 6 or more Today tabs, point at the line
above them and click **Tidy**. Expect about 5 seconds, or 8 with 50 tabs. **Edit → Undo** puts your tabs back.

**Shorten titles when you pin a tab** is its own switch. Pin a tab and a few seconds later "The BEST No-Knead Sourdough
Bread Recipe (Easy Step-by-Step Guide!) | Crumb & Co." becomes "No-Knead Sourdough". Tabs you've already named keep their
name. Each pin sends that tab's title and site, on the same terms:

- Each Tidy click sends the titles and sites of that space's Today tabs (not addresses, file paths or page contents) to OpenAI, or to
  Anthropic when Claude Code answers, and counts toward your plan there. Nothing goes to The Browser Company.
- The model gets no tools and can only name groups or a tab, so the worst a page's title can do is get an odd name or group.
- If neither can answer, your tabs stay as they were.

## Agent browser tools

`tools/agent-mcp.ts` is a local stdio MCP server. Register it with your client, for example
Codex:

```sh
codex mcp add arcmod -- /absolute/path/to/bun /absolute/path/to/arc/tools/agent-mcp.ts
```

Call `open_session` to get a fresh background browser with its own profile, then use
`open_tab`, `read_page`, `click`, `type`, `navigate`, `screenshot` and `wait_for`. Agent
browsers don't take focus or touch your own ArcMod windows. To turn the tools off, use
**Settings → ArcMod → Agent browser tools**; `open_session` then refuses.
[computer-use-tools.md](notes/computer-use-tools.md) covers every tool and its limits.

## Passkeys

| Passkey | In ArcMod |
| --- | --- |
| In iCloud Keychain, on this Mac with Touch ID, or in Chrome | Through Google Chrome, with the [passkey helper](#use-chromes-passkeys-in-arcmod) |
| On your phone ("Use a phone or tablet", scan the QR code) | Should work; not tested yet |
| Hardware security key (YubiKey and similar) | Should work; not tested yet |
| Password-manager extension that handles passkeys (1Password, Bitwarden) | Should work; not tested yet |

macOS only lets a browser use iCloud Keychain and Touch ID passkeys when Apple has granted its
developer a passkey entitlement, and the app carries that developer's signature. Arc had one;
ArcMod is re-signed on your Mac, so it can't. Google Chrome has one too, so ArcMod can ask Chrome. The
phone option uses Bluetooth, and macOS may ask for permission again after each rebuild.

### Use Chrome's passkeys in ArcMod

When a site in ArcMod asks for a passkey, Chrome opens a small window on that same site and asks you
there. You approve it with Touch ID as usual, the window closes, and you're signed in **in ArcMod**.

You need Google Chrome in Applications. Run `bun tools/passkeys.ts install`, then follow the two steps it
prints: load one extension in Chrome and one in ArcMod. `bun tools/passkeys.ts uninstall` undoes it.

- Some sites only offer passkeys in the sign-in field's autofill list, where Chrome's can't appear.
  There, click **ArcMod Passkeys** among ArcMod's extensions.
- If the helper isn't set up, ArcMod shows its own passkey dialog, as before.
- Private keys never leave Apple's or Chrome's storage. Only the site's request and the signed answer pass
  between the browsers. Chrome checks that the passkey belongs to the site, and every use needs your approval.
- Other apps running as you could ask the helper too, and you'd see the same window and prompt. Don't
  approve a passkey you didn't ask for.
- Pages embedded in another site keep ArcMod's own dialog.

## Status

Known problems are listed in the pinned [status issue](https://github.com/CryogenicPlanet/arc/issues/1), which is kept up to date.
[runtime-status.md](notes/runtime-status.md) records what has been checked and how.

## How it works

`bun tools/build-mod.ts` makes an APFS clone of Arc 1.168.0, which takes no extra disk space.
Then it:

1. Gives the copy its own bundle ID and name, so its data folder and settings are separate
   from Arc's.
2. Applies small, fingerprinted patches to Arc's Swift app layer. The patcher refuses to run if
   the bytes don't match Arc 1.168.0 exactly.
3. Injects `ArcMod.dylib`, an Objective-C module that filters service requests, enables local
   menu actions and adds the ArcMod menu.
4. Re-signs the copy ad hoc.

Arc's engine is left as it is unless you build with `--engine`.
[local-mode.md](notes/local-mode.md) and the
[account-guard audit](notes/local-guard-audit.md) describe every patch.

## Arc Engine (experimental)

Arc is two pieces: the Swift app that this repo patches, and `ArcCore.framework`, its engine.
ArcCore is The Browser Company's build of Chromium plus an Objective-C API that the app calls.
Arc shuts down on 2026-12-22, and its engine stops at Chromium 156 with no security updates
after that.

[**Arc Engine**](https://github.com/CryogenicPlanet/arc-engine) is our replacement ArcCore,
built from Google's Chromium source. It isn't a fork of Chromium: the repo holds our own
implementation of Arc's engine API and a few small Chromium patches, and its scripts build them
into an unmodified Chromium. Its behavior is checked against Arc's own engine, call by call.
It's included here as the `engine/` submodule.

> **Not ready for your daily profile yet.** Most of Arc behaves like it does on Arc's own
> engine in tests, but a few gaps remain. [Arc Engine's status issue](https://github.com/CryogenicPlanet/arc-engine/issues/1) has the list.

To try it, build a separate test copy of ArcMod on the prebuilt engine:

```sh
bun tools/build-mod.ts --validation --engine release   # downloads about 175 MB once
open build/ArcModValidation.app
```

`--engine release` downloads the engine release this commit pins
(`resources/engine-release.json`), checks its SHA-256 and swaps it in for Arc's engine. The
test copy, ArcModValidation, keeps its own data. Keep it that way for now: Arc's engine for
1.168.0 is Chromium 155, and opening a profile with Arc Engine (Chromium 159 since v0.2.0)
upgrades it for good. The everyday ArcMod also refuses an engine that keeps its keys under
"Chromium Safe Storage" instead of Arc's item, as v0.1.0 did; v0.2.0 uses Arc's item.

To build the engine yourself, see
[Arc Engine's README](https://github.com/CryogenicPlanet/arc-engine#build-it), then pass its
framework: `--engine engine/chromium/src/out/Release/Chromium.app/Contents/Frameworks/ArcCore.framework`.

## Development

```sh
bun run typecheck
bun run lint
bun run test
```

`bun tools/build-mod.ts --debug` keeps ArcMod in `build/ArcMod.app` instead of installing it;
launch that one with `tools/run-mod.sh --debug`.

Binary tests run against `bin/Arc.arm64`, the original Arc 1.168.0 executable, stored in Git
LFS because Arc's auto-update replaces the installed copy. They skip when the file is missing.

- `mods/`: the injected module and the service and shortcut policies
- `tools/`: build, patch, DMG packaging (`build-dmg.ts`), launch, update, import, agent and test scripts
- `site/`: the `arc.cryo.wtf` landing page (deployed to Vercel)
- `resources/`: Arc metadata, policy definitions and the pinned engine release
- `bin/`: Arc 1.168.0's executable (for tests) and app bundle (for builds), in Git LFS
- `engine/`: the [Arc Engine](https://github.com/CryogenicPlanet/arc-engine) submodule
- `ghidra/`, `dump/`: Arc 1.168.0 decompile and symbol dumps (Git LFS); the analyzed Ghidra
  project stays local
- `notes/`: findings and runtime evidence; start with [internals.md](notes/internals.md)

Coding agents working on this repo should read [AGENTS.md](AGENTS.md) first.
