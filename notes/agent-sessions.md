# ArcMod agent sessions

Investigation and first implementation, 2026-10-13. Arc 1.168.0 (88413).

## Why agent targeting drifts

Computer Use currently discovers stock Arc and ArcMod as native macOS apps, with
no connected browser-tab provider. Native app observations follow a selected
window; they are not a lease on a particular Chromium page.

Little Arc is `Arc.LittleBrowserWindow : NSPanel`, separate from
`Arc.BrowserWindow : NSWindow`. It can become both key and main. However,
`AppDelegate.appleScriptWindows` filters for BrowserWindow, and
AppleScriptWindowWrapper holds only BrowserWindow. A visible Little Arc can
therefore own native input while `window 1` in scripting identifies a different
full window. The live CUA probe changed from `bigBrowserWindow-5F144279…` to
`littleBrowserWindow-0A4D7EE5…` after File → New Little Arc.

Normal windows also share the global sidebar. `tabs of window` traverses all
sidebar items, not just that window's loaded content. A tab UUID is a sidebar item
ID; selection can reparent underlying content between windows. Two wrappers
with the same tab UUID do not represent independent pages.

Static evidence: `dump/swift-types.swift` lines 1772, 1897, 3536, 3997, 5523,
5553, 24354, 66510, 78043, 79725; native window filter `0x1004506c8` /
BrowserWindow metadata accessor `0x10014e8e4`; tab enumeration `0x100451204`;
Little Arc key/main methods `0x1002c283c` / `0x1002c2844`.

The human mod's requested singleton Little Arc behavior magnifies contention:
every external URL can replace the panel's page. That behavior is preserved for
ordinary ArcMod, but excluded from agent sessions.

## Independent session bundles

Build and launch an agent's fresh session:

```sh
bun tools/build-mod.ts --agent codex
tools/run-mod.sh --agent codex --background --cdp-port 9223
```

Each validated slug gets a separate app, bundle ID, preferences domain and data:

- `build/ArcModAgent-codex.app`
- `company.thebrowser.Browser.mod.agent.codex`
- `~/Library/Application Support/ArcModAgent-codex`

Use a different slug and CDP port for each concurrently active agent. Reuse the
same slug across launches to retain its own browser data. No human profile is
copied, so sessions start signed out. Do not drive multiple agents through one
slug. The builder refuses to replace a running app bundle.
The MCP controller holds an exclusive kernel session lease across setup and
control; the CLI shares that lock. Direct build/launch preflights alone are not
a controller lease. Shared build output is now serialized. Distinct agents should
use distinct slugs.

The Info.plist session marker makes the dylib disable external-links Little Arc,
skip human panel consolidation, redirect the Little Arc menu/shortcut action to
a native full browser window, and display `ARC MOD · <session>` in the sidebar.
Direct native panel creation or restoration outside menu/action dispatch is not
covered by that redirect; agent sessions should use CDP page creation.

For native CUA, bind the exact bundle identity:

```js
let app = await cua.getApp('company.thebrowser.Browser.mod.agent.codex');
```

This separates app/window/sidebar ownership. Native clicks and typing still
have macOS focus constraints; background launch alone does not change that.

## Background page control

The optional debugging endpoint uses Chromium's supported debugging switches
and listens on loopback. Keep it in these fresh agent profiles. Chrome's
[debugging profile guidance](https://developer.chrome.com/blog/remote-debugging-port)
requires a non-default data directory.

Live probe: `--agent probe --background --cdp-port 9223` exposed
Chrome/155.0.8059.40 on `127.0.0.1:9223`, owned by the exact probe app executable.
`Target.createTarget` with `background: true` created a real Arc sidebar tab, and
CUA observed it in a `bigBrowserWindow` with the agent badge. Requesting New Little
Arc in this session also created a full `bigBrowserWindow`. The foreground app
remained unchanged during the initial background launch.

Arc ignores the requested `Agent Chromium Data` path for its actual Chromium
storage: it populated the session's `User Data` directory instead. Isolation is
established by CFBundleName and verified session storage, not by the argument.
The explicit user-data-dir switch was still supplied to satisfy the debugging
launch contract. Earlier notes saying CDP worked were unverified; this probe is
the first evidence for the current mod build.

The CDP CLI uses exact target IDs for page operations and does not select, raise
or activate the page. Target IDs last for the lifetime of the page, so re-list
after a page closes or the browser restarts. Never substitute the first page,
a matching URL, or a sidebar UUID when an ID is stale. Native dialogs remain a
separate app-level surface.

```sh
bun tools/agent-cdp.ts --agent codex --port 9223 list
bun tools/agent-cdp.ts --agent codex --port 9223 open https://example.com
bun tools/agent-cdp.ts --agent codex --port 9223 screenshot TARGET_ID /tmp/page.png
bun tools/agent-cdp.ts --agent codex --port 9223 evaluate TARGET_ID 'document.title'
```

The CLI verifies the loopback listener and its exact agent executable before
connecting. Wrong-session, stock-Arc, missing and closed targets fail instead of
falling back to another window. `evaluate` awaits Promises and reports JavaScript
exceptions. `click` takes CSS viewport coordinates; screenshots have device-pixel
dimensions, so account for `devicePixelRatio` when locating points in an image.
`type` inserts text at the target's focused input.

Hidden Arc tabs initially accepted CDP input requests without delivering events.
Scoped `Emulation.setFocusEmulationEnabled` lets Chromium deliver trusted mouse
and text input without changing macOS foreground focus; the bridge disables
the focus override after each input command. Input can retain renderer/element
focus, which allows a subsequent text command to reach the clicked field.
Screenshot capture and JS
reads do not need focus emulation. This changes the target page's focus/visibility
semantics during input and can trigger its ordinary focus/visibility handlers.

Live regression probe (requires the localhost fixture and an explicitly launched
test agent):

```sh
bun tools/agent-fixture.ts
bun tools/agent-cdp.live-test.ts --agent probe --port 9223
```

The probe creates two disposable page IDs, checks a trusted click and trusted
input in B, checks A remains unchanged, awaits a Promise, captures a PNG, closes
B and verifies its old handle fails, and checks the macOS foreground app stays
unchanged. It closes only its own pages. Results and PNGs are saved under
`profiles/agent-<slug>/`. Session tab/CDP IDs are runtime handles, not durable IDs
across browser restarts.

Final packaged session `codex` also passed the fresh-CLI input probe, including
restored hidden-page visibility, on the signed build. It is running on loopback
port 9223 with its own fresh data. The disposable `probe` app has been stopped.

The [stdio MCP browser tools](computer-use-tools.md) now wrap this endpoint
with exclusive ownership, accessible state, scoped handles and awaited actions.
The Computer Use plugin does not currently auto-discover it as a browser provider.
Native CUA binding and the local CDP bridge are separate interfaces. The MCP adapter
is separately implemented and live-verified; Computer Use provider integration
remains a separate capability.

## Playwright in the everyday app

`tools/playwright-arcmod.ts` and `tools/tab-proxy.ts` (2026-12-22). Measured on a validation build with Arc Engine
v0.2.4, over Chromium's user-enabled remote debugging. The checks are the live group "Playwright in your browser".

- `Target.createTarget` with `background: true` leaves the selected tab and the front app alone. With no ArcMod window
  open it opens a bare Chrome window (`BrowserNativeWidgetWindow`) and comes to the front, so the proxy asks for no new one.
- Arc drops every pop-up of a tab that isn't on screen, the person's own included: no target is ever created, although
  `window.open` returns a window. `Page.windowOpen` still fires, and the proxy opens the tab from it.
- `alert`, `confirm` and `prompt` show an `_NSAlertPanel` sheet on the window, also for a background tab. The sheet
  stays after `Page.handleJavaScriptDialog`, and after its tab closes. That also happens in the tab on screen, so it
  isn't about agents. An HTTP password prompt shows a sheet too.
- File pickers and permission questions from a background tab showed nothing.
- Pages that a site asks to load ahead of time (speculation rules) never ran early here. In a background tab they weren't
  even fetched. On screen they were fetched early but opened as a normal load, with the proxy's scripts in them. The proxy
  turns the feature off for its tabs anyway, since such a page would start before those scripts are there.
- Back, by the tool or by the page's own `history.back()`, loads the page again, with the scripts in it.
- When the browser is killed during a call, the open calls are answered within 35 ms. The next one says that ArcMod isn't
  open, and works again once it's open and allowed.
- `Network.setBlockedURLs` doesn't stop a page from going to a web-accessible extension page. The proxy closes the tab
  when it gets there, which is too late for a script the agent registered earlier (`Page.addScriptToEvaluateOnNewDocument`),
  so every such script first checks what page it's in. Seen on 645a480 with a test extension: the script ran in its page
  and in its frame, and opened a tab through `chrome.tabs`.
- `Fetch` never offered an extension's page to the agent in the test, on 645a480 either. The proxy refuses it anyway.
- `Page.captureScreenshot` with `fromSurface: false` takes the picture from the window. On 645a480 it worked while the agent's
  tab was on screen. Once another tab was, it answered "Unable to capture screenshot" each time, 0 to 4 s after the
  switch. The proxy refuses it.
- Context numbers can be used again while a page is replaced, so scripts are sent with `uniqueContextId`.
- Bun reads `tsconfig.json` and `jsconfig.json` in the folder it starts in and above, and "paths" in them can replace any
  file it runs, also one given by its absolute path. `BUN_OPTIONS` can preload code. Both were tried on 7eec0c1 and ran
  code from the project. So `tools/playwright-arcmod.sh` moves to this repo first and starts Bun with a short, fixed
  environment. It takes the home folder from the account, because `$HOME` decides which browser is found.
- The number of an element (`backendNodeId`) counts for a whole process, and a frame can share one with the person's tab
  of the same site. The proxy only takes numbers that the browser named to that session, and only in `DOM.resolveNode`.
- A new tab belongs to the agent only if the browser says that one of its pages opened it (`openerId`). Its address
  isn't enough, since the person can open the same one.
- `Page.windowOpen` doesn't say which frame asked, so a pop-up's tab always goes to its address by `location.href` from a
  blank page. The site then sees `Sec-Fetch-Site: cross-site` and gets no `SameSite=Strict` cookie. On 4bd12a1 a pop-up
  from a sandboxed frame, a subdomain's or another port's arrived with `none` and that cookie, like a typed address.
- Picture-in-picture floats over the person's own tab: a form as a window of 500x434, a video as one of 320x160. ArcMod
  also starts it without a click, through the media session's `enterpictureinpicture`, when the person leaves the tab.
  A script in every page refuses both. That isn't enough: a `javascript:` link to a named window, and a pop-up that
  ArcMod opens itself, hand over the browser's own functions from a page no script of ours ran in. So a second script,
  in a script world of the proxy's, closes such a window when it opens. A video that isn't in the page sends no event
  that this script can see, so after a page's first pop-up the proxy also closes it from outside every 500 ms.
- A link that opens another app takes one of two ways. A page that goes there by itself, or a new tab opened there, is
  Arc's own business: an alert on the window, "“site” wants to open “app”", whatever tab it came from. Cancel, or Open, and
  the agent's tab works again. A server's redirect or a frame is Chromium's: its question stays inside that tab, which
  takes no clicks until it's answered, and `mailto:` opens the mail app without any question or click. All measured with
  an agent's tab in the background.
- After **Always open**, Arc's alert no longer comes for that site and app. An agent's page on the same site then opened
  the app by `window.open`, without any question or click. On another site the alert still came.
- The proxy's own script world stops what the page's `navigation` object reports: `location`, links, a refresh, forms.
  Four ways remain: a redirect, a frame that starts at such an address, a new tab that does, and another site's frame that
  moves the page. I found no debugging command that refuses those. By the source, `Fetch` could stop the redirect (not
  tried), but not the other three. So the refusal belongs in the engine, for tabs made by `Target.createTarget` and pages
  they open. Arc Engine commit `cefe7147` adds it. With that engine (build `5e40b656`) all of these ways were refused
  without a question, `mailto:` and a site with **Always open** included, and the tab kept working. That build still
  misses one case, found by its author: a tab that an agent opens before ArcMod has made any page. Commit `d28c4735`
  covers it (that case isn't measured here). Build `7dff7ff7` has both commits and refused all the ways above too. Arc
  Engine v0.2.4 and v0.2.5 have neither. When a release has both,
  change "can open some of your other apps" in the README.
- A person's own background tab asks over the tab on screen too, on Arc Engine and on Arc's. On Arc's, so do a redirect
  and a frame. So that isn't a fault of Arc Engine. But Arc Engine v0.2.4 only asks once per launch (v0.2.5
  has the same code), and later links to apps do nothing, the person's own included. Arc's asks each time.
- The proxy's address has a secret in it, and `ps -Eww` shows other programs' environments. Playwright gets it through an open
  file without a name, one client can connect at a time, and the secret is taken out of everything Playwright writes.
- Playwright writes to any `filename` in its working folder, so it doesn't get the project as one. Names are only
  accepted inside the session's folder, and files to upload are copied there first.
- Bun's WebSocket client gives up after 124 s without an answer to its request, which looks like Cancel. ArcMod's
  question can stay open longer, so `tools/patient-websocket.ts` waits without a limit. It gives each message
  its own turn of the event loop. Without that, events overtook answers and Playwright lost pop-ups (4 of 10 runs).
- On a busy Mac a click can fail, and the agent gets the error. Playwright gives up after 5 s by default. With the click's
  answer logged, 14 of 348 pop-ups never came, all from that limit, at loads of about 20 to 54: 12 of 116 on v0.2.4 and
  2 of 232 on `5e40b656`. At loads of 8 to 25, all 720 came. So `timeouts.action` is 15 s now. With
  that, all 184 came on engine `7dff7ff7` at loads of 26 to 62, the slowest after a click of 10.5 s. The likely cause is that
  macOS gives background tabs little time on a busy Mac; that wasn't tested apart.
- With no window to ask in, Chromium refuses the connection at once. The server takes a refusal within 500 ms for that.
- `newWindow: false` makes `Target.createTarget` fail when the profile has no window. `browserContextId` works only for the
  profile used last, so in another profile a pinned session gets an error instead of a tab with other logins. This is from
  Chromium's source and a stand-in browser, not from a live switch of profiles.
- Playwright MCP's own `--extension` mode wasn't used. From its source: it starts the browser by its path, shows a
  connect page in every session, and needs an extension in the person's profile.
