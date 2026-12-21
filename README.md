# ArcMod

<p align="center"><a href="https://arc.cryo.wtf"><img src="site/og.png" alt="The Browser Company is closing Arc on December 22, 2026. Keep using Arc." width="720"></a></p>

ArcMod is [Arc](https://arc.net) for macOS without the Arc account. It's Arc 1.168.0's own app,
patched to run on its own, and it keeps getting Chromium security updates after Arc shuts down on
2026-12-22.

- **Your Arc, moved over.** One window brings your spaces, tabs, themes, logins and site data
  across from Arc. See [Move over from Arc](#move-over-from-arc).
- **No account, no Arc servers.** Nothing asks you to sign in, and requests to The Browser
  Company's services are blocked. No fake account or token is created.
- **Kept up to date.** The download runs on [Arc Engine](#arc-engine), our rebuild of Arc's engine
  from current Chromium (159 today), and updates come from this repo.
- **Made for coding agents.** Codex and Claude Code get background browsers of their own, and
  DevTools-based tools can attach to the ArcMod you're using. See [Agent tools](#agent-tools).

ArcMod is a **separate app** next to Arc: your installed Arc and its data are never changed. I use
it as my everyday browser; known problems are in the pinned
[status issue](https://github.com/CryogenicPlanet/arc/issues/1).

Not affiliated with The Browser Company.

## Quick start

### Install with one line

Paste this in Terminal (Apple Silicon only):

```sh
curl -fsSL https://arc.cryo.wtf/install.sh | bash
```

It downloads the latest release from GitHub, checks its SHA-256, puts ArcMod in Applications
(moving any older one to the Trash) and opens it. A download made this way isn't quarantined, so
there's no extra step. When macOS asks to let ArcMod use **"Arc Safe Storage"**, choose **Always
Allow**. Then choose **ArcMod → Import from Arc…** to bring your Arc over. The script is
[`site/install.sh`](site/install.sh).

### Or download the DMG

1. Download the latest Apple Silicon build from **[arc.cryo.wtf](https://arc.cryo.wtf)** (or
   [GitHub Releases](https://github.com/CryogenicPlanet/arc/releases)) and drag **ArcMod** into
   **Applications**.
2. Builds are ad hoc signed, not notarized, so clear macOS quarantine once:

   ```sh
   xattr -dr com.apple.quarantine /Applications/ArcMod.app
   ```

3. Open ArcMod. macOS asks to let it use the Keychain item **"Arc Safe Storage"**, which keeps your
   cookies and passwords encrypted as Arc does: choose **Always Allow**.
4. To bring your Arc with you, choose **ArcMod → Import from Arc…**.

### Build from source

You need an Apple Silicon Mac with Xcode Command Line Tools (`xcode-select --install`),
[Bun](https://bun.sh) and [Git LFS](https://git-lfs.com).

```sh
git lfs install
git clone https://github.com/CryogenicPlanet/arc.git
cd arc
bun install
bun tools/build-mod.ts --engine release   # builds ArcMod on Arc Engine and puts it in /Applications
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
- Builds from before October 25, 2026 encrypted with Chromium's fixed test key. A newer build moves
  that data to the Keychain the first time it opens it (`bun tools/keychain-profile.ts`).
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
- **Its own app icon, or any of Arc's.** ArcMod has its own icon. Prefer one of Arc's? Pick any of the seven in
  **Settings → Icon**; those get a small **MOD** badge so you can tell ArcMod from Arc.
- **Tidy Tabs and Tidy Tab Titles, without Arc's servers.** Groups your Today tabs and shortens the titles of tabs
  you pin, using the Codex or Claude Code you already have. Off until you turn them on. See [Tidy Tabs](#tidy-tabs).
- **Agent tools.** A local MCP server gives each coding agent its own isolated background
  browser, and DevTools-based tools can attach to your own ArcMod. See [Agent tools](#agent-tools).
- **Separate data.** ArcMod keeps everything in `~/Library/Application Support/ArcMod`.

## Settings

ArcMod's own settings are in **Settings → ArcMod** (also **ArcMod → ArcMod Settings…** in the
menu bar):

- **Show ARC MOD in the sidebar** turns the marker at the bottom of the sidebar on or off.
- **Use ArcMod's app icon** switches between ArcMod's icon and the one chosen in **Settings → Icon**; choosing a
  different one there also switches. **Show the MOD badge on Arc's icons** is for Arc's icons only.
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
- The iCloud Passwords extension. Its helper app only starts for browsers that Apple lists (Chrome, Edge, Arc's
  original copy and a few others) or that have Apple's passkey entitlement, so macOS stops it as ArcMod opens it.
  ArcMod's own password manager has the logins brought over from Arc; Apple's Passwords app has the rest.
- Arc's own updates. ArcMod stays on Arc 1.168.0's app and updates only from this repo.

> **Security updates.** Arc's own engine stops getting Chromium security fixes when Arc shuts down
> on 2026-12-22. [Arc Engine](#arc-engine) is how ArcMod keeps getting them: each Chromium
> security release becomes a new Arc Engine build, an ArcMod release pins it, and updating ArcMod
> picks it up. The DMG has it; a build from source needs `--engine release`.

<a id="bring-your-logins-over"></a>

## Move over from Arc

ArcMod starts empty. To bring your Arc with you, choose **ArcMod → Import from Arc…**. A window shows what
will come over, closes Arc and ArcMod while it copies, and opens ArcMod again at the end. No Arc account is needed.

| Comes over | Stays behind |
| --- | --- |
| Logins (cookies and saved passwords), site storage, permissions | Arc account and sync |
| Spaces with their themes, favorites, folders, pinned and Today tabs | Live folders' updates (their tabs do come over) |
| Every Arc profile, extensions, history, archived tabs | Passkeys saved in iCloud Keychain or a password manager |
| Link rules, custom shortcuts and the choices you made in Arc's Settings | Arc Max settings |

You can also run it from a terminal: quit both browsers, then run `bun tools/import-arc-data.ts`. Add `--check` to see what
would come over without changing anything, or `--logins-only` to leave ArcMod's spaces, tabs and settings alone.

- **Importing replaces what's in ArcMod**, including tabs you added to spaces that came from Arc. A space you made
  in ArcMod is kept after Arc's if it has tabs in it.
  What was there before goes to `pre-import-<time>` in `~/Library/Application Support/ArcMod`; delete that folder
  once you're happy.
- **Arc isn't changed.** Its files are only copied, and nothing is decrypted: ArcMod uses Arc's own Keychain item,
  so the copies work as they are.
- **Arc may be on a newer engine than ArcMod.** Databases that ArcMod's engine can't open (so far `Web Data`, which
  holds autofill and search shortcuts) stay ArcMod's own, with Arc's entries added where they fit.
- Test (`--validation`) and agent builds keep their data under Chromium's fixed test key, so importing into them
  isn't offered. Don't sign in to real accounts in them.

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

<a id="agent-browser-tools"></a>

## Agent tools

### A browser of their own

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

### Playwright, on ArcMod instead of Chrome

`tools/playwright-arcmod.ts` runs Playwright's MCP server ([`@playwright/mcp`](https://github.com/microsoft/playwright-mcp))
on an agent ArcMod instead of Chrome. Use it in place of the Playwright plugin:

```sh
claude plugin disable playwright@claude-plugins-official
claude mcp add -s user playwright -- /absolute/path/to/bun /absolute/path/to/arc/tools/playwright-arcmod.ts
```

On first use it builds the agent ArcMod `playwright` on the release engine. Then it starts it in the background with
its own profile and attaches Playwright over CDP on port 9333 (`ARCMOD_PLAYWRIGHT_PORT` picks another). The agent
browser never takes focus, and it stays running for the next session. Your own ArcMod isn't touched.

### Your own ArcMod, from DevTools tools

Tools that drive a running Chrome over the DevTools protocol, such as
[chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp), can use the ArcMod
you're browsing in, with your tabs and logins:

1. Open `chrome://inspect/#remote-debugging` in ArcMod and turn on **Allow remote debugging for
   this browser instance**.
2. Point the tool at ArcMod's data folder instead of Chrome's, for example:

   ```sh
   claude mcp add arcmod-devtools -- npx chrome-devtools-mcp@latest --autoConnect \
     --userDataDir "$HOME/Library/Application Support/ArcMod/User Data"
   ```

3. When the tool connects, ArcMod asks **Allow remote debugging?**. Allow it. chrome-devtools-mcp
   connects twice, so you're asked twice.

An allowed tool can read and change everything in that browser, including your logins. Turn the
setting off again when you're done.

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
4. Re-signs the copy: your own ArcMod with your Apple Development certificate if this Mac has one, so the Keychain and
   camera permissions survive an update, and ad hoc otherwise. Copies made with `--dist` never hold a certificate.

Arc's engine is left as it is unless you build with `--engine`.
[local-mode.md](notes/local-mode.md) and the
[account-guard audit](notes/local-guard-audit.md) describe every patch.

<a id="arc-engine-experimental"></a>

## Arc Engine

Arc is two pieces: the Swift app that this repo patches, and `ArcCore.framework`, its engine.
ArcCore is The Browser Company's build of Chromium plus an Objective-C API that the app calls.
ArcMod is built from Arc 1.168.0, whose engine is Chromium 155, and Arc's engine gets no
security updates after Arc shuts down on 2026-12-22.

[**Arc Engine**](https://github.com/CryogenicPlanet/arc-engine) is our replacement ArcCore,
built from Google's Chromium source. It isn't a fork of Chromium: the repo holds our own
implementation of Arc's engine API and a few small Chromium patches, and its scripts build them
into an unmodified Chromium. Its behavior is checked against Arc's own engine, call by call.
It's included here as the `engine/` submodule.

ArcMod v0.2.0 is the first release that ships on it, and it's in daily use with a real profile.
Each engine passes ArcMod's live tests before a release uses it. Known gaps are in
[Arc Engine's status issue](https://github.com/CryogenicPlanet/arc-engine/issues/1).

```sh
bun tools/build-mod.ts --engine release   # downloads about 175 MB once
```

`--engine release` downloads the engine release this commit pins
(`resources/engine-release.json`), checks its SHA-256 and swaps it in for Arc's engine.

> **One way only.** Opening an ArcMod profile with Arc Engine (Chromium 159) upgrades it from
> Arc's Chromium 155 for good, so you can't go back to Arc's engine with the same
> data afterwards. To try it on the side first, build a separate test copy with its own data:
> `bun tools/build-mod.ts --validation --engine release`, then `open build/ArcModValidation.app`.

The everyday ArcMod refuses an engine that keeps its keys under "Chromium Safe Storage" instead
of Arc's item, as Arc Engine v0.1.0 did, and Arc Engine v0.2.0, which signed you out and reset
your extensions when it opened a profile Arc's engine wrote.

To build the engine yourself, see
[Arc Engine's README](https://github.com/CryogenicPlanet/arc-engine#build-it), then pass its
framework: `--engine engine/chromium/src/out/Release/Chromium.app/Contents/Frameworks/ArcCore.framework`.

## Development

```sh
bun run typecheck
bun run lint
bun run test        # unit and binary tests
bun run test:live   # drives a test build on screen (about 35 minutes); needs an unlocked Mac
```

A new engine or a change to ArcMod's app goes into the everyday ArcMod, or a release, only after
`test:live` has passed on that exact build: `build-mod.ts` checks.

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
