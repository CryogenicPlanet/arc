# ArcMod

<p align="center"><a href="https://arc.cryo.wtf"><img src="site/og.png" alt="The Browser Company closed Arc on December 22, 2026. Keep using Arc." width="720"></a></p>

ArcMod is a mod of the [Arc](https://arc.net) browser for macOS that keeps working after The Browser Company shut Arc
down on December 22, 2026. It's Arc 1.168.0's own app, patched to run without an Arc account, on an engine that keeps
getting Chromium security fixes. ArcMod's patches, tools and engine are open source. Arc's own app isn't.

- **Your Arc, moved over.** Spaces, tabs, themes, logins and site data come across in one step.
- **No account, no Arc servers.** Nothing asks you to sign in, and requests to The Browser Company are blocked.
- **Kept up to date.** ArcMod runs on [Arc Engine](#arc-engine), our rebuild of Arc's engine from current Chromium.
- **Made for coding agents.** Agents get background browsers of their own. See [Agent tools](#agent-tools).

ArcMod installs *next to* Arc. Your Arc and its data are never changed. It's not affiliated with The Browser Company.

## Install

You need a Mac with Apple Silicon. Paste this in Terminal:

```sh
curl -fsSL https://arc.cryo.wtf/install.sh | bash
```

That's it. The [script](site/install.sh) downloads the latest release, checks its SHA-256, puts ArcMod in
Applications and opens it.

When ArcMod first opens, macOS asks to let it use **"Arc Safe Storage"**. That's the Keychain item Arc uses to encrypt
your cookies and passwords. Choose **Always Allow**.

<details>
<summary>Prefer the DMG?</summary>

1. Download it from [arc.cryo.wtf](https://arc.cryo.wtf) or [GitHub Releases](https://github.com/CryogenicPlanet/arc/releases),
   and drag **ArcMod** into **Applications**.
2. ArcMod isn't notarized by Apple, so clear macOS's quarantine flag once. Otherwise macOS says the app is damaged.

   ```sh
   xattr -dr com.apple.quarantine /Applications/ArcMod.app
   ```

3. Open ArcMod and choose **Always Allow** for "Arc Safe Storage".

</details>

To build ArcMod yourself instead, see [Build from source](#build-from-source).

<a id="bring-your-logins-over"></a>

## Move over from Arc

ArcMod starts empty. Choose **ArcMod → Import from Arc…** to bring your Arc with you. A window shows what will come
over, closes both browsers while it copies, and opens ArcMod again when it's done.

| Comes over | Stays behind |
| --- | --- |
| Logins (cookies and saved passwords), site storage and permissions | Your Arc account and sync |
| Spaces with their themes, favorites, folders, and pinned and Today tabs | Updates to live folders (their tabs do come over) |
| Every Arc profile, extensions, history and archived tabs | Passkeys in iCloud Keychain or a password manager |
| Link rules, custom shortcuts and your Arc settings | Arc Max settings |

A few things to know:

- **Importing replaces what's in ArcMod.** What was there before is saved to `pre-import-<time>` in
  `~/Library/Application Support/ArcMod`. Delete that folder once you're happy.
- **Arc isn't changed.** Its files are only copied. Nothing is decrypted, because ArcMod uses Arc's own Keychain item.
- **From a terminal:** quit both browsers and run `bun tools/import-arc-data.ts`. Add `--check` to preview, or
  `--logins-only` to leave ArcMod's spaces and tabs alone.

## Stay up to date

ArcMod checks for a new release once a day. When there is one, **Update to vX.Y.Z…** appears in the **ArcMod** menu.

- **Installed with the one-line command or the DMG?** Choose the menu item, then **Update**. ArcMod downloads the
  release and checks it, closes, and opens again on the new version with your windows and tabs. The old app goes to
  the Trash. On v0.2.0, the menu item only opens the download page: quit ArcMod and run the install command again,
  once.
- **Built from source?** The menu item updates your checkout and rebuilds ArcMod while you keep browsing, then
  restarts it. From a terminal, that's `bun tools/update.ts`.

The daily check, to `api.github.com`, is the only request ArcMod makes on its own. Turn it off with
**ArcMod → Check for Updates Automatically**.

> **Why updates matter.** Arc's own engine stops getting Chromium security fixes on December 22, 2026. Each Chromium
> security release becomes a new [Arc Engine](#arc-engine) build, and an ArcMod release ships it.

## What's different from Arc

- **No sign-in.** Windows, tabs, links, shortcuts and Settings all work without an account. ArcMod doesn't create a
  fake account or token. It skips the account screens and leaves Arc's own checks in place.
- **The Browser Company's services are blocked.** Arc's backend, sync, LaunchDarkly, Sentry, Segment and Datadog
  requests fail on your Mac.
- **One Little Arc.** A link replaces the page in Little Arc instead of opening another window, unless you could lose
  something there. Links opened together each get their own.
- **Lighter.** Analytics and crash reporting don't start, and state files are written as compact JSON.
- **Its own icon.** Prefer one of Arc's? Pick it in **Settings → Icon**.
- **Separate data.** Everything lives in `~/Library/Application Support/ArcMod`.

### What you give up

- **Arc account features:** sync, calendar and email previews, and Arc Max (except [Tidy Tabs](#tidy-tabs)).
- **iCloud Passwords, iCloud and push notifications.** Apple ties them to Arc's original signature, and ArcMod is
  re-signed. ArcMod's own password manager has the logins you import from Arc.
- **iCloud Keychain and Touch ID passkeys** work only through Google Chrome. See [Passkeys](#passkeys).
- **Arc's own updates.** ArcMod stays on Arc 1.168.0's app and updates from this repo.

Known problems are tracked in the pinned [status issue](https://github.com/CryogenicPlanet/arc/issues/1).

## Settings

ArcMod's own settings are in **Settings → ArcMod**:

| Setting | What it does |
| --- | --- |
| **Show ARC MOD in the sidebar** | Shows a marker at the bottom of the sidebar. Off by default. |
| **Use ArcMod's app icon** | Switches between ArcMod's icon and the one chosen in **Settings → Icon**. |
| **Show the MOD badge on Arc's icons** | Marks Arc's icons so you can tell ArcMod from Arc. |
| **App name** | Renames the app in the menu bar, Dock and Finder, for example back to "Arc". Applies at the next launch. |
| **One Little Arc** | Makes a link replace the page in Little Arc, unless you could lose something there, like typed text, a call or a video you're listening to. Turn it off for Arc's behavior: a Little Arc for each link. |
| **Group Today tabs with AI** | Turns on [Tidy Tabs](#tidy-tabs). |
| **Shorten titles when you pin a tab** | Turns on Tidy Tab Titles. |
| **Use Safari's engine for protected video and music** | See [Netflix and Spotify](#netflix-and-spotify). |
| **Play Netflix and Spotify in the tab itself (beta)** | Plays them with Apple's FairPlay in a normal tab. On by default, from macOS 14 on. See [Netflix and Spotify](#netflix-and-spotify). |
| **Netflix**, **Spotify** and sites you added | How each one plays: Automatic, Normal Tab, Normal Tab, as Safari, or Safari's Engine. |
| **Other sites** | Adds a site, or removes the choices you made. |
| **Agent browser tools** | Lets coding agents use [ArcMod's agent tools](#agent-browser-tools). |
| **arcmod command** | Keeps [the `arcmod` command](#the-arcmod-command-in-the-arcmod-you-already-have-open) where Terminal finds it. On by default. Turn it off to remove it. |
| **Skill for Claude Code**, **Skill for Codex and others** | Tells the agent when and how to use `arcmod`. Shown for each of them that's on your Mac. |
| **Claude Code is always allowed** | Shown for each agent you chose [Always Allow](#always-allow-an-agent) for. **Remove** makes ArcMod ask again, and disconnects it. |

## Netflix and Spotify

Protected video and music play in ArcMod: Max and Prime Video play like in any browser. Netflix and Spotify license
their DRM only to browsers that Google has signed, which Arc Engine isn't, so ArcMod plays those two with Apple's FairPlay
instead.

On macOS 14 and later they play in a normal tab, with your extensions. Netflix and Spotify, and no other site, then see
Safari, so they may ask you to sign in again. If one of them refuses to play there, the tab switches to Safari's engine or
offers to. To always use Safari's engine, turn off **Settings → ArcMod → Play Netflix and Spotify in the tab itself (beta)**
and reopen ArcMod. If you had already turned off Safari's engine, or removed one of the two from the older **Sites** list, it
stays off until you turn it on.

In Safari's engine, which also plays them on macOS 13:

- **It's still your tab.** It keeps its place in the sidebar. Reload, back, forward and mute work on it, and a link to
  another site goes back to the usual engine.
- **You usually stay signed in.** The first time, ArcMod brings the site's cookies along. Some sites keep their login
  elsewhere and ask you to sign in once more. After that, Safari's engine keeps its own login for the site.
- **Your extensions don't run there.**
- **Spotify's "Normalize volume" has no effect**, as in Safari itself, so some songs are louder than others. That's the same
  in a normal tab.
- **Other services move when they have to.** If Disney+, Hulu, Crunchyroll or another known service is refused in the
  normal tab and never played there, it moves to Safari's engine by itself. If ArcMod isn't sure why it doesn't play, or
  doesn't know the site, it asks first.

There are up to three ways, and each is tried once: the normal tab, the normal tab as Safari, and Safari's engine. If none
works, ArcMod says so and offers to try again. **Settings → ArcMod → Video and music** shows which one each service uses
and lets you pick one. What ArcMod found out by itself is tried again after an engine update; what you picked stays.

On Arc's own engine, which Google signed for The Browser Company, everything plays in the usual engine.

## Tidy Tabs

Tidy Tabs sorts your Today tabs into named groups, as Arc Max did. ArcMod runs it with a coding agent you already
have: [Codex](https://github.com/openai/codex) first, then [Claude Code](https://claude.com/claude-code) if Codex is
missing or fails. You need one of them installed and signed in.

1. Turn on **Settings → ArcMod → Group Today tabs with AI**.
2. With 6 or more Today tabs, point at the line above them and click **Tidy**.

It takes about 5 seconds. **Edit → Undo** puts your tabs back.

**Shorten titles when you pin a tab** works the same way. Pin "The BEST No-Knead Sourdough Bread Recipe (Easy
Step-by-Step Guide!) | Crumb & Co." and a few seconds later it reads "No-Knead Sourdough".

What gets sent: the titles and sites of the tabs involved, to OpenAI or Anthropic, counted toward your plan there.
Addresses, file paths and page contents stay on your Mac, and nothing goes to The Browser Company. The model gets
no tools, so the worst a page title can do is earn an odd name.

<a id="agent-browser-tools"></a>

## Agent tools

ArcMod is built to be driven by coding agents. There are four ways in.

### Playwright, in the ArcMod you already have open

`tools/playwright-arcmod.sh` gives Claude Code [Playwright's browser tools](https://github.com/microsoft/playwright-mcp)
in your own ArcMod, so it can work on pages that need your logins:

1. Open `chrome://inspect/#remote-debugging` in ArcMod and turn on **Allow remote debugging for this browser instance**.
   You do this once.
2. Install Playwright's server and swap it in for Claude Code's Playwright plugin:

   ```sh
   cd /absolute/path/to/arc && bun install
   claude plugin disable playwright@claude-plugins-official
   claude mcp add -s user playwright -- /absolute/path/to/arc/tools/playwright-arcmod.sh "$(which bun)"
   ```

   The script starts Bun outside the folder you start Claude in and without your shell's settings, because files such as
   `tsconfig.json` in a project could otherwise make Bun run the project's code instead.

3. When Claude first uses a browser tool, ArcMod asks **Allow remote debugging?**. Choose **Allow**. You're asked once
   per Claude session, and never for a session that doesn't use the browser. After **Cancel**, that session doesn't ask
   again. If you change your mind, reconnect the `playwright` server with `/mcp`. To never be asked again, read
   [Always allow an agent](#always-allow-an-agent) first.

Claude sees only the tabs it opened. They open in the background, so the tab you're looking at stays put, and they
close when the session ends. With these tools, Claude can't list, read, or close your tabs, and other Claude sessions
can't touch its tabs with theirs. [The `arcmod` command](#the-arcmod-command-in-the-arcmod-you-already-have-open) can.

> [!WARNING]
> Claude's tabs have *your* logins. In them it can open any site you're signed in to, read what's there, and act as you:
> send a message, buy something, or sign you out. It can also read passwords that ArcMod fills in on a page. Only choose
> **Allow** for a session you trust with that.

A small proxy on your Mac (`tools/tab-proxy.ts`) enforces this between Playwright and ArcMod. It also refuses commands
that reach the whole browser, such as reading or clearing cookies, and pages that aren't websites, such as
`chrome://settings`, extension pages, and local files. Claude's tabs stay in the profile the session started in.

Some things stay possible, because Claude couldn't work on your sites without them:

- **One Allow lasts for the whole Claude session.** You aren't asked again for each site or each action.
- **Claude's tabs share cookies and site storage with yours.** If Claude signs out, empties a cart, or changes a setting
  on a site, your own tabs of that site notice. What Claude leaves in a site's storage, or what a page that misleads
  Claude makes it leave there, can still affect your own tabs of that site later, also after the session has ended.
- **Permissions you gave a site count in Claude's tabs too.** If you let a site use your location, camera, or microphone,
  Claude can use them on that site. The same goes for a site you let read the clipboard. Copy, cut, and paste
  keys are refused, but a page's own **Copy** button can still replace what's on your clipboard. Saved permissions can
  also include files and folders on this Mac that you let a site open or change.
- **Your extensions run in Claude's tabs too.** Claude can see and click what they show in a page, such as a password
  manager's menu.
- **In ArcMod v0.2.5 and earlier, a page in Claude's tabs can open some of your other apps.** Its ordinary links to apps
  such as Zoom are ignored, but a page can get around that. Without asking you, it can start a new message in your mail
  app, and open any app you chose **Always open** for on that site. It can also make ArcMod ask on your window whether to
  open an app. If you see that question and didn't click such a link yourself, choose **Cancel**. Later versions refuse
  this unless you've just clicked in that tab yourself, except in a page that Claude opens in a new window.
- **Claude can upload any file from the folder you started it in,** including hidden ones such as `.env`. It can't upload
  files from anywhere else. If you started it in your home folder, it can't upload any of those files.

Playwright's screenshots, logs, and page snapshots only go to a private temporary folder, which is deleted when the
session ends. Claude has to copy a screenshot from there to keep it.
**Settings → ArcMod → Agent browser tools** closes Claude's tabs and disconnects it as soon as you turn it off.

A few things work differently from a browser of Claude's own:

- Dialogs from a page (`alert`, `confirm`, `prompt`, `print`) aren't shown, because they'd cover your window. They're
  answered with Cancel, and the console says so.
- Downloads go to your Downloads folder. Claude isn't told about them, so waiting for one doesn't work.
- `browser_run_code_unsafe` isn't offered, because it runs code outside the page. `browser_evaluate` runs code in the page.
- Pop-ups open as ordinary background tabs. The page that opened one can't talk to it, so sign-in pop-ups may not finish.
  A form that would open its answer in a new tab opens it in the same tab instead. A site can't tell which part of a
  page opened a pop-up, so it may not recognize your login until Claude reloads or follows a link there.
- Pages can't use picture-in-picture, because that window would float over your own tabs.
- A site that asks for a password with the browser's own prompt still shows that prompt on your window.
- While your Mac is very busy, background tabs get slow and a click can fail. Claude can try again.
- ArcMod needs at least one window with a tab open. Claude doesn't open a window for you.
- If the connection breaks off, for example because you turn remote debugging off, the tabs Claude has open may stay until
  you close them.

### The `arcmod` command, in the ArcMod you already have open

`arcmod` does the same as Playwright's tools above with a few short commands, and can also use the tabs you have open. It
works for any agent with a shell, and over MCP. A page comes back as an outline, and an action tells what changed on the page:

```console
$ arcmod open example.com/orders --read
$ arcmod do 'fill a5 Ada Lovelace' 'click a7'
```

`arcmod wait` waits until something is so in a tab: a text shows or is gone, the address fits, or the tab is closed. So
an agent can ask you to sign in and go on by itself once you have. `arcmod events` prints what happens to the agent's
tabs, one line each:

```console
$ arcmod wait t1 --url 'https://shop.example/orders*' --for 10m
$ arcmod events --since 12
```

`arcmod action` uses ArcMod itself: Spaces, the sidebar, split views, and pinning, moving, showing or loading tabs. Without
a name it lists what your ArcMod can do:

```console
$ arcmod action
$ arcmod action space.show --space Work
$ arcmod action tab.split u1 --with u2
```

By default an agent opens tabs of its own, in the background. If you say "this page" or "the tab with my inbox", it can
use yours:

```console
$ arcmod here
u1 is on screen, a tab of the user's.
$ arcmod tabs --all
$ arcmod read u1
```

> [!WARNING]
> **Allow** gives an agent your whole browser through `arcmod`: the titles and addresses of all your open tabs, also the
> incognito ones, and everything in them. It can read them, click and type in them, load another page there and close them,
> signed in as you. It can also rearrange your tabs and Spaces, and see which tab you're looking at. Its instructions are to leave your tabs alone unless you mean one, but nothing enforces that.

What ArcMod does enforce for your tabs:

- Your tabs stay yours. When the session ends, the connection breaks off or the agent runs `close all`, only the agent's
  own tabs close. One of yours closes, reloads or shows another page only through a command that names it and says so, or
  through something the agent clicks or runs in it.
- Nobody is connected to a tab until a command names it, and the connection ends a minute after the last one. Your tab
  only comes to the front if the agent asks for that with `arcmod action`, and its size, zoom and pop-ups stay as they are.
- Questions from a page of yours are yours to answer. If you've typed something in a page and it asks before closing, it also
  asks you when an agent closes it. The agent only hears that you're being asked, and what became of the tab.
- While an agent clicks, types or takes a picture in a tab of yours, the page believes that you're looking at it. A chat
  could mark messages as read. Reading alone doesn't do that.
- Pages of ArcMod itself, such as `chrome://settings`, pages of extensions, and tabs that ArcMod hasn't loaded can't be used.

A tab opens in the window you used last. `arcmod windows` lists the others, for `open --window w2` and
`open --profile Work`. `open --incognito` opens an incognito window for the agent, behind what
you're doing. You can watch it and sign in there. All incognito windows share their logins, so it also has those of the
ones you have open. With `--headless` there's no window, and the session is the agent's own and always signed out. To let
the agent work in an incognito window of yours, tell it to use that one: `open --incognito --window w3`.

If your own window is in full screen while an agent has a window of its own, macOS can show you the agent's first:

- **When you come back to ArcMod from the desktop,** because macOS picks a window on the desktop you're on. Swipe to your
  own. From another app in full screen, you go straight to it.
- **When you show ArcMod again after hiding it.** Until you swipe to your own window or click in the agent's, what you
  type goes to your own window, although you can't see it.

ArcMod brings the command along. At its first launch it asks your shell where it looks for commands, which runs your
shell's start files. Then it puts `arcmod` in `/usr/local/bin`, `/opt/homebrew/bin` or `~/.local/bin`, the first of them
that your shell uses and ArcMod can change. If there's none, **Settings → ArcMod** has a button that asks for your
password and uses `/usr/local/bin`. `arc` is a shorter name for the same command, unless another program has it. Later
launches only ask your shell again if the command is still missing, or leads to an ArcMod that's gone. ArcMod never
replaces another program or edits your shell's start files. The command needs macOS 14, and ArcMod has to be in
Applications, not on the disk image.

If Claude Code, Codex or another agent with a `~/.agents` folder is on your Mac, ArcMod also gives it the skill, a short
text on when and how to use the command. It's a link to the one inside ArcMod, so it always fits your version:

| What | Where | Turn it off |
| --- | --- | --- |
| The command | `arcmod` and `arc` in the folder of commands | **Settings → ArcMod → arcmod command** |
| The skill for Claude Code | `~/.claude/skills/arcmod` | **Skill for Claude Code**, or the command |
| The skill for Codex and others | `~/.agents/skills/direct-browser-use` | **Skill for Codex and others**, or the command |

Besides Codex, `~/.agents/skills` is read by pi, Gemini CLI, opencode, GitHub Copilot, Zed and others.

Off removes the link at once, and it stays off after updates. Anything of your own in these places stays as it is, also
what you put there later. ArcMod changes nothing else of Claude Code's or Codex's, such as their settings.

What's left to do is to open `chrome://inspect/#remote-debugging` in ArcMod and turn on **Allow remote debugging for this
browser instance**. Then ask your agent for "direct browser use". In Codex, `$arcmod` always starts the skill.

If you prefer MCP, register the same commands as a server and turn the skill off:

```sh
codex mcp add arcmod -- arcmod mcp
```

If you had set this up by hand from this repository before, ArcMod replaces that `arcmod` script and the link to the
skill in `~/.claude/skills`. One in `~/.codex/skills` stays, so remove it, or Codex sees the skill twice. An MCP server
that runs `tools/arcmod.sh` has to be registered again, because that file is gone:

```sh
codex mcp remove arcmod && codex mcp add arcmod -- arcmod mcp
claude mcp remove arcmod; claude mcp add --scope user arcmod -- arcmod mcp
```

ArcMod asks **Allow remote debugging?** the first time an agent opens a page, once per agent session. A small process
holds that connection until the agent ends, then closes its tabs. Only programs that the agent itself started can use it, which includes scripts of a project that it runs.
What's said [above](#playwright-in-the-arcmod-you-already-have-open) about the agent's own tabs holds here too: cookies,
the clipboard, uploads, dialogs and pop-ups. The process and the design are described in [arcmod-command.md](notes/arcmod-command.md).

### A browser of their own, with ArcMod's MCP server

`tools/agent-mcp.ts` gives each agent an isolated background browser. Register it with your client, for example Codex:

```sh
codex mcp add arcmod-session -- /absolute/path/to/bun /absolute/path/to/arc/tools/agent-mcp.ts
```

Call `open_session`, then use `open_tab`, `read_page`, `click`, `type`, `navigate`, `screenshot` and `wait_for`.
[computer-use-tools.md](notes/computer-use-tools.md) covers every tool.

### Your own ArcMod, with DevTools tools

Tools like [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) can attach to the ArcMod
you're browsing in, with your tabs and logins:

1. Open `chrome://inspect/#remote-debugging` and turn on **Allow remote debugging for this browser instance**.
2. Point the tool at ArcMod's data folder:

   ```sh
   claude mcp add arcmod-devtools -- npx chrome-devtools-mcp@latest --autoConnect \
     --userDataDir "$HOME/Library/Application Support/ArcMod/User Data"
   ```

3. Choose **Allow** when ArcMod asks **Allow remote debugging?**. chrome-devtools-mcp connects twice, so you're asked
   twice. After [Always Allow](#always-allow-an-agent), you aren't asked.

Note that an allowed tool can read and change *everything* in that browser, including your logins. Turn the setting
off again when you're done.

If ArcMod won't quit, look for a question left open on a window. When a tool answers a page's question for you, such as
"Leave site?", the page gets the answer, but the question can stay on screen. Close it, then quit.

### Always allow an agent

When Claude Code, Codex or `arcmod` is the one connecting, the question says which, and has a third button: **Always Allow
Claude Code**, **Always Allow Codex** or **Always Allow arcmod**. After that, that one connects without a question, also
after you restart ArcMod or your Mac. Each is a choice of its own: allowing one never allows another. So if you always allow
Claude Code, you're still asked once for `arcmod`, also when Claude Code runs it.

> [!WARNING]
> **Always Allow arcmod** is for every program on this Mac that uses `arcmod`, until you remove it in **Settings → ArcMod**.
> They can then use everything you're signed in to, without asking: read your mail, send messages, buy things.
>
> For Claude Code and Codex, "always" means every session of that app from then on, in any project, and every program or
> script it runs except `arcmod`. ArcMod can't see which tool is connecting. Playwright's tools keep to their own tabs by
> themselves. chrome-devtools-mcp, or any script Claude writes, gets the whole browser: all your tabs, cookies and saved data.

ArcMod doesn't show when something is connected: Chrome's bar about it doesn't appear in Arc's windows. So after **Always
Allow**, nothing on screen tells you that an agent is using your browser.

To take it back, choose **Remove** in **Settings → ArcMod**. That also disconnects every connection that ArcMod recognized
as that app's. One that you allowed without the app's name in the question stays until its program or ArcMod quits.

ArcMod recognizes the app by its maker's signature on the program that's running, not by its name. Codex is the
command-line program, also when the ChatGPT app runs it. `arcmod` is the program inside your ArcMod. If Claude Code
starts Codex, or the other way round, the nearest one counts: a browser tool that Codex started is asked about as Codex.

ArcMod asks as before, without the third button, if:

- the program isn't `arcmod`, and wasn't started by Claude Code or Codex or has outlived the session that started it
- it can't tell for certain, for example because the program has already quit
- an update replaced or deleted the agent's program, or one in between such as Node, while the session was running. The
  question then says "An external app". Start a new session to be recognized again

If your Keychain is locked, or you refused ArcMod's request to use it, ArcMod can't check who is always allowed, so it
treats nobody as allowed. The question still names the app, but has no **Always Allow** button.

It isn't a lock against harmful software on your Mac. A program that runs under your account can start Claude Code,
Codex or `arcmod` itself and connect that way. Without **Always Allow**, you'd at least see a question.

### Turning it off

**Settings → ArcMod → Agent browser tools** turns off Playwright's tools, `arcmod`, and ArcMod's MCP server. It doesn't
stop chrome-devtools-mcp or other tools that connect by themselves, whether you allow them each time or always. To stop
everything, turn off **Allow remote debugging for this browser instance** in `chrome://inspect/#remote-debugging`.

## Passkeys

macOS only lets a browser use iCloud Keychain and Touch ID passkeys if Apple granted its developer an entitlement
and the app still carries that developer's signature. Arc had one, but ArcMod is re-signed on your Mac. Google Chrome
has one too, so ArcMod can ask Chrome.

| Passkey | In ArcMod |
| --- | --- |
| iCloud Keychain, Touch ID or Chrome | Through Google Chrome, with the [passkey helper](#use-chromes-passkeys-in-arcmod) |
| On your phone (scan the QR code) | Should work, not tested yet |
| Hardware security key, such as a YubiKey | Should work, not tested yet |
| Password-manager extension, such as 1Password | Should work, not tested yet |

### Use Chrome's passkeys in ArcMod

With the helper, a passkey request in ArcMod opens a small Chrome window on the same site. You approve it with Touch
ID, the window closes, and you're signed in *in ArcMod*.

To set it up, you need Google Chrome in Applications. Run `bun tools/passkeys.ts install` and follow the two steps it
prints. `bun tools/passkeys.ts uninstall` undoes it.

- Private keys never leave Apple's or Chrome's storage. Only the request and the signed answer pass between the
  browsers.
- Some sites only offer passkeys in the sign-in field's autofill list. There, click **ArcMod Passkeys** among
  ArcMod's extensions.
- Other apps running as you could ask the helper too. Don't approve a passkey you didn't ask for.

## Build from source

You need macOS 15, Xcode Command Line Tools (`xcode-select --install`), [Bun](https://bun.sh) and
[Git LFS](https://git-lfs.com). The compiler for the `arcmod` command is what needs macOS 15.

```sh
git lfs install
git clone https://github.com/CryogenicPlanet/arc.git
cd arc
git switch --detach "$(git describe --tags --abbrev=0 --match 'v*')"   # the latest release
bun install
bun tools/build-mod.ts --engine release
open -a ArcMod
```

What just happened? The builder copied Arc 1.168.0, patched the copy, put Arc Engine in it, signed it on your Mac and
installed it as `/Applications/ArcMod.app`. It takes about a minute the first time and a few seconds after that.

- **Quit ArcMod before you rebuild.**
- **The Keychain prompt comes back after each rebuild** unless this Mac has an Apple Development certificate, because
  macOS ties "Always Allow" to the build.
- **The clone downloads about 730 MB** through Git LFS: Arc's app in `bin/` and reverse-engineering files. To skip the
  latter, clone with `GIT_LFS_SKIP_SMUDGE=1`, then run `git lfs pull --include="bin/*"`.

## How it works

`bun tools/build-mod.ts` makes an APFS clone of Arc 1.168.0, which takes no extra disk space. Then it:

1. Gives the copy its own bundle ID and name, so its data and settings are separate from Arc's.
2. Applies small patches to Arc's Swift app. Each one is fingerprinted, so the patcher refuses to run on anything
   but Arc 1.168.0.
3. Injects `ArcMod.dylib`, which blocks Arc's services, enables local features and adds the ArcMod menu.
4. Swaps in Arc Engine with `--engine`.
5. Re-signs the copy.

[local-mode.md](notes/local-mode.md) and the [account-guard audit](notes/local-guard-audit.md) describe every patch.

<a id="arc-engine-experimental"></a>

## Arc Engine

Arc is two pieces: the Swift app that this repo patches, and `ArcCore.framework`, its engine. ArcCore is Chromium
plus an Objective-C API that the app calls. Arc 1.168.0's engine is Chromium 155, and it gets no security fixes after
Arc shuts down.

[**Arc Engine**](https://github.com/CryogenicPlanet/arc-engine) is our replacement ArcCore, built from Google's
Chromium source, always Google's latest stable release for Mac. It's our own implementation of Arc's engine API plus a
few small Chromium patches, checked against Arc's engine call by call. Every engine passes ArcMod's live tests before a
release ships it. Each ArcMod release ships the Arc Engine of the same version, tagged with its Chromium: ArcMod v0.4.0
runs on Arc Engine `v0.4.0@159.0.8154.113`. A release refuses to build on an older Chromium than Google's.

`--engine release` downloads the engine that this commit pins (`resources/engine-release.json`), about 175 MB, and
checks its SHA-256. To build the engine yourself, see [Arc Engine's README](https://github.com/CryogenicPlanet/arc-engine#build-it).

> **One way only.** Arc Engine upgrades your profile from Chromium 155 the first time it opens it. After that, Arc's
> own engine can't use that profile. To try it on the side, build a test copy with its own data:
> `bun tools/build-mod.ts --validation --engine release`, then `open build/ArcModValidation.app`.

## Development

```sh
bun run typecheck
bun run lint
bun run test        # unit and binary tests
bun run test:live   # drives a test build on screen; needs an unlocked Mac
```

`test:live` exercises a validation build. A checkout of an already tested release can build the everyday
ArcMod from its recorded engine and app pair. `--untested` is only for local installs.

Distributions need a full live run on this Mac with the same app, engine UUID and suite. Keep the group
and check names in `resources/live-checks.json` current when changing live checks. Include each repeated
name once per occurrence. A check that could not run blocks distribution unless its exact group and name
have a reviewed reason in `tools/live/exceptions.ts`. Starting a full run invalidates the previous pass.
The gate applies the current list, exceptions and `tools/live/known.ts` to the saved results. Correcting
these files needs no rerun. Changing a check, the engine or the app does. A run that finishes after such
a change still saves its observations with the original hashes.
Tagged distributions must use `--engine release` and the version on the tag. The same rules apply to
`build-dmg.ts` and `build-mod.ts --dist`.

For FairPlay, `bun tools/live/fairplay/fetch.ts` downloads public test streams and `bun tools/live/fairplay/run.ts` plays
them in the test build.

- `bun tools/build-mod.ts --debug` keeps the build in `build/ArcMod.app`. Launch it with `tools/run-mod.sh --debug`.
- Binary tests run against `bin/Arc.arm64` (Git LFS) and skip when it's missing.

| Folder | What's in it |
| --- | --- |
| `mods/` | The injected module, and the service and shortcut policies |
| `tools/` | Build, patch, DMG, launch, update, import, agent and test scripts |
| `site/` | [arc.cryo.wtf](https://arc.cryo.wtf), deployed to Vercel |
| `resources/` | Arc metadata, policy definitions and the pinned engine release |
| `bin/` | Arc 1.168.0's executable and app bundle (Git LFS) |
| `engine/` | The [Arc Engine](https://github.com/CryogenicPlanet/arc-engine) submodule |
| `ghidra/`, `dump/` | Arc 1.168.0's decompile and symbol dumps (Git LFS) |
| `notes/` | Findings and runtime evidence. Start with [internals.md](notes/internals.md). |

Coding agents working on this repo should read [AGENTS.md](AGENTS.md) first.

## License

MIT, for our own work. Arc itself, and the material taken from it (`bin/`, `dump/`, `ghidra/`), belongs to The Browser Company and isn't covered. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
