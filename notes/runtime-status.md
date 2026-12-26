# ArcMod runtime status

Known problems are listed in the [status issue](https://github.com/CryogenicPlanet/arc/issues/1). This file records what has been
checked, how, and the limits of each check.

Target: Arc 1.168.0 (88413), arm64. Most of this was verified on 2026-10-13; later
changes are listed first. It is not a known-good shortcut baseline.

## Since 2026-10-13

- `tools/import-arc-data.ts` moves all of stock Arc over, sidebar included (2026-12-16). Checked live in an agent
  build with a scrambled copy of a real Arc 1.177.0 sidebar (titles and addresses replaced): 5 spaces, 22 folders,
  132 tabs, 2,082 archived tabs and an added second profile all loaded and survived a restart. Custom profiles
  carry the install's `machineID`; without translating it, or without the profile in `Local State`, Arc shows
  "Missing Profile!" and moves the space to Default. Arc 1.177.0 is on Chromium 159, ArcMod on 155: `Web Data`,
  `Account Web Data` and `DIPS` need a newer engine, so ArcMod keeps its own.
- **Import from Arc…** opens a window of its own, `Contents/Helpers/ArcMod Import.app` (2026-12-16), because ArcMod has
  to be closed while its profile is replaced. `tools/build-import-app.ts` builds it: `mods/import/ImportWindow.swift`
  plus `tools/import-arc-data.ts` compiled with Bun (137 MB, 67 MB compressed), so it needs no Terminal, Bun or
  checkout. With `--importer <executable>` it builds one that runs a stand-in and never closes real browsers; every
  page, cancelling and a full import into a disposable home folder were checked that way. Opening it from the menu,
  quitting the real browsers and opening ArcMod at the end haven't been tried live.
- Clicking the Dock icon with no window open opens one. Arc keeps the closed window, hidden, and its own handler
  relies on account state (2026-12-16).
- Performance, from the `neon-perf` branch (2026-12-15): the app icon is written only when it changed, Sentry never
  starts, analytics uses Arc's own no-op client, and the Metal window background is on. Measured on a heavy
  synthetic profile, 5 runs each: engine ready 802 → 556 ms, about 8% less CPU switching tabs, 183 → 0 blocked
  telemetry requests, 12 MB less memory at launch; sidebar scrolling is about 3% slower with the Metal background.
- `bun tools/build-mod.ts --engine <ArcCore.framework>` builds ArcMod on another engine,
  such as [Arc Engine](https://github.com/CryogenicPlanet/arc-engine), our engine built
  from Chromium (2026-10-23). Its status is in that repo's README and `NEXT.md`.
- Agent native tools can perform an element's advertised accessibility action, and
  `agent-cdp activate` selects a tab through DevTools (2026-10-23).

- 2026-12-16: on Arc Engine, every launch signed out of Google on the web. Arc's app sets
  `GOOGLE_DEFAULT_CLIENT_ID` and `GOOGLE_DEFAULT_CLIENT_SECRET`, which made Chromium manage Google accounts and
  log out those without a browser sign-in. The engine now turns browser sign-in off (arc-engine 7e67bb58).
  `bun run test:google-signin` checks it on the validation build against a fake Google server: the fixed engine
  sends no logout and stays signed in after a restart; the engine before it fails. Also confirmed once with a
  real sign-in on the everyday ArcMod. Extensions' `chrome.identity.getAuthToken` is refused as a result.
- 2026-12-16: pages now take keyboard focus on Arc Engine, so full-screen video works in every tab. Leaving
  full screen while the window is still entering isn't checked live.

## Written 2026-12-22, not run yet

Fixes after v0.2.4. They come from reading Arc's code and AppKit's; no build has run them. Each names the live check
that fails without it.

- **The first window of a launch with nothing to restore** came after a fixed 3 s (1 s with "restore windows" off).
  It now opens once four things are true: the launch has ended, macOS calls it a default launch, AppKit is done
  restoring, and the engine has called `didConnectToNetworkProcess`. AppKit reports a launch as not default in just the
  cases where another window is coming: it sets one bit when it starts restoring saved windows
  (`_reopenWindowsAsNecessaryIncludingRestorableState:`) and another when the first Apple event isn't a plain "open"
  (a link or a file). Those launches keep the clock, so a restored window can't get a second one beside it. Arc keeps
  the windows AppKit wants restored until that same engine call (0x100115078, the loop at 0x10011b804), so a window can
  be opened from then on. The clock doesn't ask for a second window within 2 s of the first; it looks again after that. Quitting with only closed windows can leave saved state behind, and then it's the clock again.
  Checks: "a new install opens its window as soon as Arc is ready", "a restart brings one window, not two" and
  "opening a link starts the app with one window" (`restarts`). A fresh start of the test app first removes the windows
  macOS saved for it (`tools/live/saved-state.ts`), or the launch isn't a plain one. On macOS 26 they're in a folder with
  a random name, found in macOS's own list by the exact bundle ID. If macOS refuses, the run says so.
- **An update could hang for good.** curl had no limits, and a killed installer left a lock that blocked every later
  update. The installer (`site/install.sh`) now gives up when it can't connect in 20 s or gets under 1 KB/s for 30 s,
  its lock names its owner, and the "Downloading…" window has Cancel, which ends the installer and waits until it's
  gone. The installed app isn't touched before ArcMod has quit, and from then on signals are ignored, so it's never left
  halfway. Only a power cut or `kill -9` between the two renames could do that: the old app is then next to where it
  was, as `.ArcMod-old.<number>.app`. If the old app can't be moved back after a failed swap, the alert says where it is and
  how to get it back. An ArcMod that was closed and opened again during the download, or opened during an install from
  Terminal, isn't replaced under its user: the update stops and says so. `tools/install.test.ts` runs the real script with stand-ins for curl, hdiutil and
  the rest. An update uses the installer inside the *old* app, so this helps from the release after the one it ships in.
  No live check covers the window: with a `--dist` build whose `ArcModVersion` is older than the newest release, choose
  ArcMod → Update to vX, press Update, then Cancel while it downloads. The window has to close within a few seconds, no
  `arcmod-install.sh` or `curl` may still run, nothing named `.ArcMod-*` may be left, and Update has to work again.

- **Building from source needed `--untested`.** The builder asked for live test results, which stay on the Mac that ran
  them. A checkout of a release can build the everyday app from the tested pair in `resources/engine-release.json`.
  Other local installs need a passing full run or `--untested`. A failed run of the released pair stops it too.
  - Distributions always need local results for the current suite, engine and app, including the synthetic login.
    The check inventory lives in `resources/live-checks.json`. Update it with any new, renamed or retired checks.
    Register exceptions for unavailable checks by exact group, name and reason in `tools/live/exceptions.ts`.
  - Making a release: once the live tests have passed, put the pair in `tested`. `build-mod.ts --dist` (also
    called by `tools/build-dmg.ts`) requires the matching tag version and pinned engine. It refuses to build a
    versioned release while it's wrong, and prints the right one. It also refuses when an updater changed since both were
    last run for real: `bun tools/update-rehearsal/run.ts` does that in about 20 minutes, with a stand-in for GitHub, and
    records it in `resources/update-rehearsal.json`. An engine that isn't on GitHub yet goes in with `--engine`. So
    does any other engine while the pin is still the last release's, or the run can't show that an update replaces the
    engine. The downloaded app asks the real GitHub for the newest version, so those parts need a connection.
  - The last full run (2026-12-24) went from v0.3.0 to this commit and on to a release after it, with another compiled
    engine for the new ones. All 15 parts passed. The parts with the downloaded app's Update button and its question first
    failed because the test Mac had lost its connection, and passed when it was back. They now say so.
  - The value for v0.2.4 is computed from its tag with today's list of files. No checkout can match it, because the
    builder itself counts and has changed since. v0.2.4 has the old builder, so its own checkout still needs
    `--untested`; all of this holds from the next release on.
  - `tools/update.ts` moves a checkout that can to the release, and builds there. If the checkout has more than the
    release (later commits, changed or new files), it builds the release in a temporary worktree
    (`build/release-source`, `tools/release-build.ts`) that's removed afterwards, also after a failure, Ctrl-C or a closed
    Terminal window. The checkout, its branch and its files stay as they are, and ArcMod keeps updating from it. Changes
    that were only in that checkout aren't in the updated ArcMod.
  - Stopping an update from source while it replaced the app (Ctrl-C, or closing its Terminal window) left a broken app:
    the old one was deleted before the new one was moved in. Deleting takes about 60 ms on the test Mac, so by hand it's
    hard to hit; stops aimed at that moment hit it 8 out of 8 times (2026-12-23). With the checkout on another disk than
    the app, it was the whole time the copy took.
    Now the old app is only moved aside until the new one is in its place (`replaceApp` in `tools/build-paths.ts`), and
    the next update clears up what a stopped one left. An update runs the updater of the version it starts from, so this
    helps from the release after the one it ships in.
  - Check, in a fresh clone of a release with no `build/live-tests`: `bun tools/build-mod.ts --engine release --stage-only
    --debug` has to build. With one line changed in `mods/`, it has to refuse, and `bun tools/update.ts` with an older
    ArcMod still has to update to the release.

- **alert() and confirm() on a page in Safari's engine stopped every window**, because they ran as app-modal alerts. They
  are sheets on the window the page is in now, a sign-in pop-up's own window included.
  - The sheet says who asks, in Chromium's words, as in Arc's other tabs: "netflix.com says", or "An embedded page at … says" for a
    frame from another site. (Safari's words are "From “netflix.com”:".) A very long text is cut, so the buttons stay on
    the screen.
  - One from a tab that isn't shown waits until it is, as in Safari, and an open one goes and comes back with its tab. A
    tab counts as shown when its view is in a visible window and not hidden, as Chromium decides it.
  - From the third dialog of one page load on, it offers "Prevent this page from creating additional dialogs", also
    Chromium's words. A stopped page hears Cancel, half a second late, so an endless loop doesn't keep the app busy.
  - If the tab, the window or the page's process goes first, or the page is replaced, it hears Cancel: WebKit raises an
    exception when a dialog is never answered. Quit isn't blocked by one. Closing a sign-in pop-up now ends its page, which
    used to keep running unseen.
  - Checks: "a page's dialog in Safari's engine is a sheet that names its site, and closing the tab answers it", "a dialog
    from a background tab …" and "a page in Safari's engine that keeps asking can be stopped". Not covered by a check: two
    pages in a split asking at once, a pop-up's dialog, and closing the window. prompt() was never handled and still
    answers null.

- **A question that ArcMod asked by itself held up Arc.** The import offer, the result of "Check for Updates…" and "Couldn't
  open the import window" ran their alert inside a block of the main dispatch queue, so nothing else on that queue ran until
  someone answered. Pages loaded, but Arc kept the old title, or showed the address for a new tab. Quit did nothing while the
  import offer or the update question was open.
  - The import offer is now a sheet on the front window that isn't incognito. A window shows its sheets one after
    another, so the offer makes way for any other, such as Arc's question about quitting or a save panel, and comes back
    after it. It asks the window for its list of sheets four times a second, because sheets are opened in several ways. A
    save or open panel that waits isn't in that list, so for those it makes way as they open.
    If the other sheet stays open for more than about a minute, ArcMod quits, or that window closes before the offer is
    answered, the next launch asks again. It also stays away once Arc has started to quit
    (`applicationShouldTerminate:`), and returns if Arc calls that off.
  - The other two run from the run loop (`ArcModAsk`). They and the update question let ArcMod quit
    (`preventsApplicationTerminationWhenModal`), so AppleScript's quit works, and the Dock's Quit should too. The Quit
    menu item stays greyed out while they're open, as in any app with an open alert.
  - Checks, all in `restarts`: "a new install offers the import from Arc, and pages behind the offer get their titles",
    "the import offer makes way for a save panel, and never comes on an incognito window", "Quit in the menu asks while
    the import offer is open, and the offer comes back if you stay", "Quit works while the import offer is open, and the
    next launch asks again", "closing the window with the import offer is no answer: the next launch asks again" and "the
    import offer comes back after a quit that was called off because of a download".
  - Not tested: that the offer stays away while Arc is slow to quit, and "Couldn't open the import window", which only
    the everyday ArcMod shows. Test builds don't check for updates, so the live tests can't reach the update question or
    its result. The rehearsal of the updaters does (`questions`). In both the main queue stood still on v0.3.0's app and
    went on with this change, and Quit by AppleScript no longer waited for the update question.
- **Deleting a profile left its Netflix, Spotify and other logins from Safari's engine on disk.** Arc deletes a profile
  with `-[ArcBrowserApplication deleteBrowserContext:error:]`, but that only starts it: Chromium closes the profile's tabs
  first and keeps the profile when someone stays on a page with unsaved changes. So ArcMod waits until the profile is off
  the engine's list (`availableBrowserContextAttributes`, for 2 minutes, and whenever Arc asks for that list). Then it
  closes that profile's pages in Safari's engine, empties their WebKit data store and removes it. The first list after a
  launch settles what an earlier session left: a profile that's gone loses its logins, and one that's still there keeps
  them and isn't waited for any more.
  - WebKit refuses to remove a store that's in use, so ArcMod tries for 30 s and again 10 s after each launch
    (`ArcModSafariStreamingRemovedStores` lists what's left). Before macOS 14 all profiles share one store, which stays.
  - Checks: "a profile whose deletion is called off at "Leave site?" keeps its logins in Safari's engine" and "deleting
    a profile deletes its logins in Safari's engine and ends its page there". The page plays a tone when its profile
    goes. If its tab had been left and come back before, something in the app still holds the page, and it went on
    playing with no window. ArcMod now closes the page itself. The same happened, also in v0.2.5, when such a tab was
    closed and no other was left in its Space: "a page in Safari's engine ends with its tab, with its sound, also if no
    other tab is left". A deleted profile's empty folder still waits for the next launch then. The two deletion checks move the test app's
    space to a new profile by editing `StorableSidebar.json` and call the engine directly, as Arc's settings do last.
    Arc first moves the profile's tabs elsewhere, and the checks don't. If Arc itself trips over a space whose profile
    is gone, that's the check's doing.
- **Clear Browsing Data left the logins in Safari's engine.** Arc opens Chromium's own page for it, so the app never
  learned what was cleared. Arc Engine now says so once Chromium is done (`ArcModBrowsingDataCleared`: the profile's
  folder, site data, cache, and since when; from the release after v0.2.4), and ArcMod clears the same from that profile's
  store, also if nothing has opened the store in this session. With an older engine nothing changes.
  - "Cached images and files" is WebKit's disk, memory and offline application cache. "Cookies and other site data" is
    everything else it keeps, so also the files a site stores by itself, as in Chromium.
  - What's to be deleted is saved first (`ArcModSafariStreamingClearing`) and taken off the list when it's done, so a quit
    halfway finishes at the next launch.
  - Pages whose site lost something start over, and their sign-in pop-ups close. Others go on, also after the cache alone,
    because a film would stop. Which sites lose something shows only once it's deleted. So ArcMod deletes, ends those
    pages, and deletes again with whatever they wrote in between. Then it opens their address anew, without the part after
    "#": a reload could send a sign-in form again, and that part can hold a sign-in. Their back list starts empty.
  - A range like "Last hour" leaves older cookies in Chromium, and ArcMod brings a site's cookies over when Safari's engine
    has none. That could undo the deletion, so ArcMod keeps the time of it for that profile
    (`ArcModSafariStreamingNoCopyBefore`, no site names) and brings over only newer cookies, until someone deletes "All
    time". That needs `arcmodCreationDate` on the engine's cookies. Without it, none are brought over. WebKit counts from
    when a cookie arrived in Safari's engine, so one brought over in the last hour goes too, even if Chromium's own is
    older. In both cases people sign in once more.
  - Before macOS 14 all profiles share one store, so clearing in one signs the others out of those sites too. The sign-in
    is the same one, and leaving it where someone just deleted it would be worse. It's ArcMod's own store, not Safari's or
    another app's.
  - Checks: "Delete browsing data also deletes a profile's logins in Safari's engine, and only what was chosen", "a sign-in
    deleted from Safari's engine doesn't come back from Chromium", "Delete browsing data starts a page in Safari's engine
    over if its site lost something, and only then" and "logins that were being deleted when ArcMod quit are gone at the
    next launch". The first and third ask Chromium's page to delete, as its button does, and fail with an engine that
    doesn't report it. The second posts the report itself, since a test can't make an old cookie in Chromium. The old
    cookies in WebKit are made with the date they carry (`Created`); if macOS ignores it, the first check says it checked
    nothing.

- **Arc's bug reports and performance traces could leave the Mac**, because three of the company's services weren't on
  the blocked list. They are now; `notes/local-mode.md` says what Arc uses each for. Unit tests cover the list and the
  refusal. No live check: Arc only sends either when someone uses its bug reporter or records a trace.

- **Nothing checked that Safe Browsing works.** Chromium gets its lists from Google with the key Arc's executable sets
  (`GOOGLE_API_KEY`, 0x100003138). If Google ever refuses it, warnings stop without a sign. The live tests couldn't notice:
  the harness starts the app with `--disable-background-networking`, which turns list updates off. The new group
  `Safe Browsing` starts it without that switch (`start({ googleUpdates: true })`), and with Chromium's
  `--safebrowsing-fast-initial-lists-update`, which asks for the first list after 10 to 20 s instead of 1 to 5 minutes and
  changes nothing else. It then opens Google's harmless test page until the red warning is on screen, for up to 3 minutes,
  and checks that an ordinary page still opens. It's part of the normal run, so that run needs the internet now; without
  it, the check fails and says so. To see it fail, start it without `googleUpdates`.

Two reports turned out wrong when checked against the code. Each has a live check now. The first one passes; the second
hasn't run yet:

- **"Copy URL as Quote copies an arc.net link": it doesn't.** The command writes `"quote"`, an empty line and the page's
  own address with a text fragment to the clipboard first (0x1003e1a70, 0x1003e1c78). Then it asks Arc's server for a
  short link (0x1003e1cec), and only an answer would replace the clipboard (0x1003e230c). That server is blocked, so the
  error path (0x1003e24c4) leaves it alone. The arc.net address at 0x1003e2554 is only the preview picture in the command
  bar's tooltip. With nothing selected the command does nothing. Check: "Copy URL as Quote copies the selected text and
  the page's own address" (`Edit > Copy`). It passes (2026-12-22, engine 4C4C449C): 6 s after the command, the clipboard
  still has the quote, the empty line and the page's own address. The check has to select the text with the mouse, as a
  person does. With a selection made by a script in the page, the command does nothing, on Arc's engine too.
- **"Clicking the Dock icon does nothing when the only window is minimized": AppKit brings it back.** Arc's handler
  always returns YES (0x1002300ec), and then `-[NSApplication _handleAEReopen:]` restores a minimized window if no other
  window is open. That fails only when some other ordinary window is visible. Check: "clicking the Dock icon brings back a
  minimized window" (`Arc without an account`).

## Agent sessions

`--agent <slug>` creates separate app/data/preferences ownership and routes
external links and the Little Arc menu action to full browser windows. The local
`arcmod` stdio MCP adapter now exposes 15 browser/native tools, exclusive kernel
session leases, fresh page/element handles, accessible page state, trusted
background input, awaited navigation, explicit waits and inline screenshots.
Native UI inspection stays bound to the exact agent PID; badge AX labels and a
PID-bound native-readiness record are installed in new agent builds.

Two independent MCP clients passed concurrent localhost workflows, navigation,
async results, screenshot/native state, stale/foreign handle and competing CLI
checks with zero agent foreground observations in 240 samples. A cold-start crash
preceded the native-readiness barrier; two reruns passed after it. Source checks
and the full suite pass with stable Bun 1.4.3. See [computer-use-tools.md](computer-use-tools.md)
for setup, evidence and limits, and [agent-sessions.md](agent-sessions.md) for the
native/shared-state diagnosis. The MCP adapter is registered in local Codex
configuration; clients must load it. Computer Use itself still exposes native
apps, with no custom browser-provider adapter installed.

## Implemented and checked

- Full shortcut audit covers 162 NIB actions, 19 generated native window bindings,
  two generated alternates and dynamic Space selection. Eighteen omitted local
  selectors now pass the finite nil-session bridge while retaining native state
  checks. Normal ArcMod was rebuilt/signed; 72 live context/action checks cover
  editing, rich text/spelling, tab/window navigation, splits, pinning, browser tools
  and repaired local dialogs. Inventory drift and missing local/service routing
  fail tests/builds. See [shortcut-audit.md](shortcut-audit.md) for every case,
  generated command ownership, source fingerprints and live limits.
- Local browsing without an account, vendor service filtering, separate ArcMod data,
  the bottom `ARC MOD` marker and reuse of one Little Arc are implemented. Details
  and earlier runtime evidence are in `local-mode.md`.
- Cmd+T opens the native command bar. Its nil-session path now cleans up the native
  state snapshot before continuing to the local action.
- Cmd+L then Cmd+C now copies the selected URL. Arc's ordinary Edit → Copy item
  uses `copyAction:`, which was missing from the finite local shortcut policy.
  Admitting that wrapper preserves the existing validator continuation and native
  `copy:` responder dispatch; no binary patch or new hook was added. Rebuilt,
  signed normal ArcMod passed live full-URL and partial-selection clipboard checks,
  Edit → Copy was enabled, and Shift+Cmd+C still copied the full URL. With an empty
  selection the native command-bar path produced an empty clipboard; this change
  does not add new empty-selection semantics. Native policy tests also retain
  unavailable-service binding precedence for the new selector.
- Cmd+, opens Settings. Shortcuts and Profiles load, and Settings can be closed and
  reopened. The crash report traced the previous failure to eager CloudKit account
  status access; the local patch supplies `couldNotDetermine` to the existing reducer.
- Storable JSON encoding is compact. The indirect Foundation result is initialized
  through `x8`, verified by a native ABI probe. A read-only Codable surrogate measured
  36.7% fewer bytes across five captured stores; this does not establish an overall
  browser speedup. Existing data is rewritten through ordinary native saves.
- LaunchDarkly starts offline. No LaunchDarkly requests appeared after startup in
  the measured mod runs. Other blocked SDKs can still retry locally.
- Six verified telemetry defaults are disabled while preserving unrelated overrides.
- The finite local shortcut classifier and native menu-validation bridge are
  implemented and covered by native and binary tests.
- Cmd+W removes loaded disposable unpinned tabs, and Cmd+Shift+T restores the closed
  tab. The shared close helper previously rejected nil `currentUserID` derived from
  `WindowsState.authSession`. A scoped bridge at `0x102a3ade8` supplies a native small
  String only for that presence check, then resumes `0x102a3adec`. It preserves existing
  nonnil IDs and leaves global account getters unchanged. The helper only releases
  the fallback; it does not persist it or use it as an archive owner.
- Cmd+[ and Cmd+] navigated between local fixture pages in the current mod. Back also
  worked immediately after a failed close in the earlier build. No history patch was
  needed for these checks.
- The account requirement in the native saved-session restoration action is removed
  at `0x102ab2f48`, after state destruction. Saved-data checks and global authentication
  getters remain intact. This passes binary tests and fresh review; automatic startup
  restoration is not established by the current runtime checks.

## Open regressions

- The bounded account-guard audit is complete; see `local-guard-audit.md` for exact
  paths and preserved service checks. The complete shortcut inventory and priority
  live matrix are recorded in `shortcut-audit.md`; destructive commands and every
  possible profile/Space/modal combination remain outside live verification.
- Automatic startup restoration still opened a fresh window during restart testing.
  This remains a separate unresolved behavior after removing the confirmed account
  gate; upstream encoding/dispatch did not expose another account rejection.
- The initial Rename Space menu attempt after a rebuild was a transient no-op.
  Subsequent command-bar/menu checks and a fresh-launch first-dialog retest passed.
  No further account guard was found; the initial transient cause is unproven.

## Validation boundaries

Typecheck, lint, twelve Bun binary tests, native service-policy tests and native shortcut
policy tests pass. The native ABI probe checks both Foundation formatting and the local
close fallback String representation. Build signing passed before launch. A fresh
read-only review verified bridge branches, register preservation, ownership and padding.
Do not describe those checks as proof that every shortcut works.

The back-forward-cache experiment did not produce persisted page restoration; no
bfcache change is retained. Command-bar captures used different workloads and cannot
be compared as a measured speedup. Raw profiles and browser data remain local and
are ignored by Git.
