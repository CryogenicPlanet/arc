# SEV-2 reviews

Every ArcMod crash, and every feature we knew was broken, gets five whys, a fix, and a check that stops it coming
back. Add the review before closing the problem. A fix without a check that fails on the old build isn't finished.

## The causes behind all of them

Arc's app draws its own windows. Chromium thinks every browser window is a Chrome window, with a toolbar, a side
panel, at least one tab and a views widget. Where an Arc window lacks one of these, Chromium either stops on purpose
(`CHECK`) or reads a null pointer.

1. **No one had searched for that assumption.** Each crash was fixed on its own when it was found.
2. **Tests asked the page, or compared engine calls, and never looked at the window.** A blank page still says it's
   visible. A pop-up still opens, in a raw Chrome window.
3. **Tests used fresh profiles and one quick run.** Signing out on restart, or a second incognito window, needs a
   second step.
4. **"Built" was reported as "works".** The menu test pressed Reload on a blank page. The Little Arc test was a draft
   that never opened the app.

| What changed | Where |
|---|---|
| Tests press every context menu item and menu bar item, make every request a page can make, and read the window's pixels. A crash, a crash report, a stuck app or a Chrome window on screen fails the run | `tools/live/` |
| An engine can't go into the everyday ArcMod, or a release, until it has passed all of them | `tools/build-mod.ts` |
| Chromium's "only tests get here" checks write a crash report and carry on, instead of quitting | engine: `base/check_is_test.h` |
| Code that shows toasts and tab dialogs is fixed where all callers meet, not caller by caller | engine: `toast_controller.cc`, `tab_dialog_manager.cc` |

At each Chromium update, search again for `BrowserView::GetBrowserViewForBrowser`, `BrowserElementsViews::From`,
`SidePanelUI::From`, `GetActiveTab()->` and `NotFatalUntil::M<new version>`. The last one turns warnings into crashes.

## Last full run

2026-12-16, optimized engine `4C4C448C-5555-3144-A16A-428E631FC51D` with app changes `4c57ecc74aa2a61a`, on
The second Mac: 449 passed, 0 failed, 0 known problems, and the Google sign-in check passed. Installed at 22:47.
Installed before that, at 18:52: `4C4C44AF-5555-3144-A1D0-CC7EA26F508D`, 443 passed, 0 failed.

Not covered by a check: an infobar that is already showing when an extension moves its tab, and reopening a private
window from an extension right after the last one closed.

Arc's own engine quits in some of these tests too: an extension's pop-up, private or sign-in window,
`chrome://app-settings` and `chrome://tab-search.top-chrome`.

The run needs an unlocked Mac, because it looks at the windows. It leaves out Bluetooth and serial ports (macOS asks a
person first), hidden buttons on Chromium's own pages, and anything that needs a real account.

## Known, and left as it is

| What | Why |
|---|---|
| An extension's pop-up and web sign-in windows are drawn by Chrome | They have a size and no sidebar, which Arc's windows don't offer. Arc's own engine quits when an extension opens one |
| Quitting with unsaved DevTools edits doesn't ask | Arc's engine doesn't ask either |

## 2026-12-22: New Window greyed out in the Dock menu

Right-clicking ArcMod in the Dock showed "New Window" and "New Incognito Window" greyed out, for everyone, in every
release so far. The same two commands in the File menu worked.

1. **Why greyed out?** macOS asks the app whether each item may be used, and Arc says no to almost every app command
   without an account (`-[AppDelegate validateMenuItem:]`, `0x100235ad4`).
2. **Why didn't ArcMod say yes, as it does for the File menu?** It allows a list of commands by name
   (`ArcModLocalMenuAction`). The Dock menu uses other names for the same thing: `createNewWindow` and
   `createNewIncognitoWindow`, not `newWindow:` and `newIncognitoWindow:` (`0x10023d938`).
3. **Why weren't those names on the list?** The list came from reading Arc's menu bar file (`MainMenu.nib`) and the
   shortcuts Arc adds in code. The Dock menu is in neither: Arc builds it each time macOS asks, and its items have no
   shortcuts.
4. **Why did no check open the Dock menu?** The menu checks walk the menu bar and the pages' context menus. "Dock" was
   ticked off because clicking the icon was checked, after the 2026-12-16 crash. That was the bug we had had, and nobody
   listed what else the Dock icon does.
5. **Why did we not notice the list was incomplete?** Nothing compared it with what Arc has. A missing name only shows as
   a grey item in a menu somebody happens to open, and ArcMod's own launch code already called `createNewWindow`
   without anyone asking which menu it belongs to.

**Fix:** both names are on the list, whose size now follows from its contents.

**Check:** "Dock menu: …" in the group "Arc without an account" asks for the menu as macOS does, expects both items to be
usable, presses each, and expects a new ordinary or incognito window, with a window open and with none. **For the other
menus:** "no other command is greyed out for want of an account" reads every command from Arc's app delegate while it
runs and fails for a refused one that isn't on a short list of known ones. It doesn't matter which menu uses it.
Neither check had run when this was written (2026-12-22): they wait for the next engine build.

Looked at for the same mistake, by reading Arc's code:

| Menu | Result |
|---|---|
| The rest of the Dock menu: Little Arc's "show all" and "close all" | Fine: ArcMod already decides these by whether a Little Arc is open |
| Sidebar, tab, space and toolbar menus | Fine: the Dock menu is the only menu built in code that uses the app delegate's commands. The others carry their own code, name their own target, or ask the window |
| Little Arc and browser window commands | Fine: those validators look at the window, not at the account |
| Status menu | Arc has none |
| Help Center, Contact the Team, Boost Gallery, Record Trace | Still refused, on purpose: they belong to Arc's services |

## 2026-12-21: the known problems, worked through

### AppleScript's execute javascript never ran a script

1. **Why no answer?** Arc's app asks ADK to run the script, and ADK first checks `-[ArcWebContents errorStatus]`.
   Any status there means "the web content process crashed" unless it maps to 8, so ADK answered nil at once.
2. **Why a status for a live page?** Arc's engine returns nil while the renderer runs (ArcCore 1.168 `0x419d3f0`,
   status 4). Arc Engine always returned an object.
3. **Why wasn't that seen?** Nothing visible depends on it: the crashed-tab screen reads it only after a crash.
   Every Arc feature that runs JavaScript through ADK was refused the same way, silently.
4. **Why did no test catch it?** No check ran JavaScript through Arc's app. The engine's scenarios compared calls, and
   errorStatus was never in a recorded transcript.
5. **Why was it filed as Arc's own behaviour?** The October note said it failed on Arc's engine too, which was never
   rechecked; the October benchmark on stock Arc shows it did run there.

**Fix:** `errorStatus` is nil while the renderer runs (engine `arc_web_contents_page.mm`). ArcMod runs it only when
"Let apps run JavaScript in tabs" is on (off by default, on in agent builds): Arc never checked Chrome's "Allow
JavaScript from Apple Events". The same setting covers `set URL of tab to "javascript:…"`. **Check:** "AppleScript" group (the probe runs the command through Arc's handler, as
Cocoa does for a script's event; a real event can't be used, see the group's comment).

### Quit did nothing while a save offer was open

1. **Why?** `-[NSApplication terminate:]` cancels Quit while a sheet that "prevents application termination when
   modal" is open, before asking Arc's delegate. Arc's save offers (password, address, card, extensions) are sheets
   of its own `Dialogs.SheetWindow` class, which keeps AppKit's default, so Quit only beeped.
2. **Why didn't Arc see it?** It happens on Arc's own engine too; most people answer the offer first.
3. **Why did the engine's tests blame the engine?** Their quit timed out at 15 s and was put down to termination; the
   recordings show Arc's engine never got `tryToTerminate:` either.

**Fix:** ArcMod adds `preventsApplicationTerminationWhenModal` = NO to that class only (`ArcModInstallSheetQuitFix`).
The class is also used for Arc's own questions, like downloads in progress at Quit; Arc already ignores a second Quit
while one shows. **Checks:** "Quit works while a save offer is showing" (forms), and "Quit again while Arc asks about a
running download keeps the one question". Quitting takes about 8 s in the harness on both engines.

### The command bar never suggested most visited sites

Arc builds the list (`AppAction.indexSearchClient`: Chromium's top sites and site engagement) where the network process
connects (`0x10011b520`), only when the signed-in path has asked for it, and sends it as
`Just(action).delay(for: 1 s, scheduler: .main)` in the same chain of effects that restores windows. Whatever delay is
there, windows wait for it.

1. **Why did the first try (at launch) fail?** It was a launch action, run before windows are restored.
2. **Why did the second (30 s after the connect) fail?** Restored windows stayed undrawn for those 30 s. "The open tab
   comes back after a restart" and "pinned tabs and favorites keep their icons after a restart" failed with it and
   passed without it (same engine, same tools).
3. **Why wasn't that seen at once?** The harness read the undrawn window as a locked Mac (now told apart), and the
   check had only been run on the group, not with a restart.

**Fix:** always built, with no delay (`mov w0, #0`, `tools/patch-local-mode.ts`), so the action goes out on the next
turn of the main queue and holds nothing back. Arc repeats it every 4 hours. **Check:** "Arc gets the most visited
sites without an account, and restores windows as usual" (visits, a restart, then Arc asks the engine and gets sites).
The list itself lives in Arc's memory; the check sees the engine's answer, not the command bar.

The harness now says "the app hasn't drawn them" when every window is blank and the screen isn't locked.

### Also closed

- **Archive Tab after selecting a background tab** works on the current engine. **Check:** "Archive Tab closes a tab you
  switched back to".
- **Computer Use followed your selected tab.** It drives Arc's window, which shares your selection. ArcMod's agent tools
  and Playwright address pages by their DevTools target. **Check:** "agent pages while you browse" (same URL in two tabs,
  Little Arc).
- **Engine:** the first camera and microphone states are sent (zeros included), and a tab's thumbnail is taken when its
  window is covered as well as when it's hidden, as in Arc's engine's recordings (and when a covered tab is hidden).
- **iCloud Passwords** stays impossible without Apple's `com.apple.developer.web-browser.public-key-credential`
  entitlement, which would also enable Touch ID passkeys.

## 2026-12-16: a tab goes dead and can't reload

Reported in daily use: a tab, often the first one, wouldn't open or reload, and ⌘R acted as if it had no address.

1. Why was it dead? Nothing was behind the sidebar tab. Arc had been told that its page closed.
2. Why was it told that? To save memory, Chromium unloads tabs in the background. On a Mac it does so by swapping in a
   new page object, and our layer reported the old one as closed. Arc's engine keeps the same object.
3. Why didn't we handle the swap? `nativeContentsDestroyed` treated every page that goes away as a closed tab.
4. Why did we miss it? The check that unloads a tab only looked for a crash. It never went back to the tab.
5. Why was that enough? Every run is short and has memory to spare, so nothing showed what happens to a tab that
   Chromium unloads by itself.

That memory was the trigger on the reporting Mac is likely, not proven: the tab had been in the background for eight minutes,
and unloading a tab by hand gives the same symptoms.

**Fix:** `WebContentsDiscard` is on, so an unloaded tab keeps its page object. **Check:** "come back to a tab that was
unloaded to save memory" (fails on the engine installed that day), and "the open tab comes back after a restart, and
reloads".

## 2026-12-16: pinned tabs and favorites lose their icons

Reported in daily use: pinned tabs have no icons, and the X favorite's icon goes away sometimes. Two causes.

**After a restart**

1. Why grey squares? A tab that hasn't been opened has no icon of its own, and Arc didn't show the one it had saved.
2. Why not? Arc asks for the saved icons in one place, while signing in. ArcMod has no account, so that never ran.
3. Why didn't we know? We went through what Arc does without an account by feature, not by what its sign-in step starts.
4. Why did we miss it? The test app starts with new data, and turns off the restoring of windows. Nothing looked at the
   sidebar after a restart.
5. Why? We took a restart to be the same as a start.

**Fix:** `tools/saved-icons-bridge.ts` runs that step at launch. **Check:** "pinned tabs and favorites keep their icons
after a restart" counts the icons' pixels: 20% were left before the fix.

**While browsing**

1. Why did an icon disappear? Chromium deleted it, from the tab and from disk.
2. Why? It downloads the icon again on a reload. When that got no answer at all, such as after a wake from sleep or a
   network change, it treated the icon as gone from the site.
3. Why does that show in Arc? A favorite is only its icon.
4. Why did we miss it? No test had a network that fails.
5. Why? The tests' server is on the same Mac and always answers.

**Fix:** only a server's answer (404) deletes an icon now. **Check:** "an icon stays when downloading it again fails".
That this is what happened to the X icon is likely, not proven.

Two wrong turns, to avoid next time: a test script read the icon files itself, which looked like ArcMod reading them;
and a pixel count fell because a folder was closed, not because icons were missing. Look at the picture first.

## 2026-12-16: found by looking for more of the same

Two audits followed the two causes above: what Chromium changes without Arc hearing, and what Arc does only while
signing in.

| Problem | Cause | Check |
|---|---|---|
| A tab that an extension moves loses its icon, audio dot and color | The new wrapper started empty | what a tab shows |
| Arc isn't told about a new zoom level | Nothing observed it | what a tab shows |
| "Warn before quitting" does nothing | Only asked for a signed-in user | Arc without an account |
| Set as Default Browser is greyed out | Same | Arc without an account |

Two more came from reading the source, and were changed, but never seen to happen: half of a split view staying blank
after an extension unloads it (the engine without the change showed it fine too), and a background tab that may notify
being unloaded when memory is very short (nothing lets a test cause that). They are precautions, and have no check.

A patch from this batch broke something itself: asking for the most visited sites (`.indexSearchClient`) at launch kept
the last open tab from coming back, on an engine that had passed everything. "The open tab comes back after a restart" caught it. The
install gate looked only at the engine, so it would have let that build through. It now also compares ArcMod's own
changes to Arc (`ArcModAppChanges`).

Left out after review: that action where the network process connects (it holds up the restoring of windows by a second,
and Arc stops itself if a profile isn't loaded yet), and the Dock click's account check at `0x10012b498` (no proven
benefit, and it could open two windows).

Still open: the command bar doesn't know the most visited sites. Arc isn't told when a tab is frozen or unloaded (`state`), what the values mean hasn't been recorded from
Arc's engine; high background CPU is never reported; a new page's icon is empty for a moment, and on an error page.

## 2026-12-16: Copy Link Address quits ArcMod

Seen twice in daily use (06:43, 06:44). Copy Image, Copy Video Frame and Translate crashed the same way.

1. Why did it quit? `ToastController::CreateToast` found no window to attach its "Link copied" message to and hit
   `CHECK_IS_TEST()`.
2. Why was there no window? The message attaches to Chrome's toolbar area, which Arc's windows don't have.
3. Why did it try? Nothing told the toast code that Arc's app is the host. About 50 places in Chromium show toasts.
4. Why didn't a test find it? The context menu test only pressed Reload, on an empty page.
5. Why was that accepted? We counted a feature as covered once a test had its name, without asking what it did.

**Fix:** no toasts when Arc's app is the host. **Check:** "context menus" presses every item on a link, image, video,
selection, text field and page, and reads the clipboard.

## 2026-12-16: crashes found by review and live tests before anyone reported them

| Trigger | Cause | Check |
|---|---|---|
| A second incognito window after closing the first | Chromium deletes the incognito profile with its last window. We never told the app, which then used the dead profile and stopped itself | past bugs |
| A public site that only works over HTTP | The "use HTTP?" question is a dialog for Chrome's window | past bugs |
| Clear Browsing Data, then Cancel or Delete | The page notifies a Chrome view that doesn't exist | past bugs |
| Find in page, then a tab opening in the background | Chromium's find bar is null in Arc | past bugs |
| "Save and fill" on a card form; the leaked password warning | Same dialog code as the HTTP question | forms |
| Chrome's new tab page, for example from an extension | Its footer and side panel don't exist | built-in pages |
| Extensions: turning off the blocked count, or opening a popup, in a window without tabs | An Arc window can have no tabs | extensions |
| Opening a downloaded `.crx` in a window without tabs | Same | "open a downloaded extension without any tabs" |
| Cancel on "Leave site?" with unsaved DevTools edits | Only Chrome's app class has `cancelTerminate:` | none: ArcMod quits without asking about DevTools edits, and so does Arc's engine (checked 2026-12-16) |
| Pressing a button on `chrome://settings/appearance` | It opens Chrome's side panel. The audit had listed side panel commands as unreachable, without pressing the buttons on Chromium's own pages | built-in pages |
| A nearly full disk | The warning attaches to Chrome's toolbar | "warning for a nearly full disk" |

Also fixed: "clear site data and reload" never reloaded, and quitting twice during "Leave site?" could hang.

## 2026-12-16: page menu links went to the wrong place

"Open Link in New Window" and "Open Link in Incognito Window" opened a raw Chrome window, "Open Link in Split View"
opened a background tab, and "Open Link in Little Arc" was missing. "Open in Reading Mode" and "Create QR Code" did
nothing. Found by comparing every menu with Arc's engine.

1. Why a Chrome window? Chromium opened the link itself.
2. Why did Arc not open it? Our engine only asked Arc about links clicked in the page, and left out the page's menu.
3. Why was the menu left out? A comment in our code said Arc's menus choose the destination themselves. That was a
   guess. A recording of Arc's engine shows it asks Arc for each of these items, with Arc's own numbers.
4. Why didn't the test catch Split View? It checked that the item was pressed and that no Chrome window appeared. It
   didn't look for the page.
5. Why were useless and missing items not noticed? Nobody had compared the two menus.

**Fix:** menu links ask Arc first (`arc_link_opening.mm`). An incognito link that Arc doesn't take opens nothing, so it
can't land in a normal window. A page that Chromium moves to another profile is never given to the page that asked for
it. **Check:** "context menus" compares each menu with the one Arc's engine shows, and looks for the linked page on
screen in the right kind of window.

The print dialog was listed here as floating. That was wrong: it is attached over its own tab. A check now requires it.

## 2026-12-16: windows and tabs changed by extensions

A window an extension opened was a raw Chrome window. After we let Arc draw it, closing it from the extension quit the
browser, a moved tab didn't show up, and switching tabs from an extension left the old page on screen.

1. Why did it quit? A page closed, Arc answered by opening a new one, and Chromium stops if a window's tabs change while
   they are already changing.
2. Why did switching or moving a tab not show? Chromium changed its tabs and nobody told Arc, which decides what is on
   screen.
3. Why? We had only connected the direction from Arc to Chromium, plus links and pages that Chromium opens.
4. Why did we miss it? The extension checks made each call and only looked for a crash or a Chrome window.
5. Why was that accepted? Extensions were seen as Chromium's own area, so nobody listed which calls change what Arc shows.

Arc's own engine is no guide for windows: it quits on every `chrome.windows.create`. For tabs it is, and we copied a
recording of it.

A review of the fix then found two more crashes before anyone met them: moving the only tab out of a window, and opening
a private window right after the last one closed. It also found a page that got lost when moved out of a pop-up.

**Fix:** `arc_link_opening.mm`, `arc_browser.mm`, `arc_web_contents.mm` and `windows_api.cc`. Arc hears about a moved or
closed page after the tab strip has finished changing. **Check:** "extensions" looks for the right page on screen after
each window and tab call, including a window's only tab. The private window case has no check: a test extension has no
access to private windows, so it isn't told when one closes.

## 2026-12-16: no window when clicking the Dock icon, then a crash (02:04)

1. Why did it quit? Arc's app asked for its profile and got none, and treats that as fatal.
2. Why was there none? Chromium had unloaded the profile after the last window closed.
3. Why? `DestroyProfileOnBrowserClose` is on by default in Chromium 159. Arc keeps running with no windows.
4. Why did we miss it? Every test kept a window open, and the update from 148 to 159 was checked with those tests.
5. Why wasn't that gap known? No one listed what Arc does that Chrome doesn't.

**Fix:** that feature is off. The incognito crash above is the same mistake in a second place: we fixed the switch, not
the rule "tell the app when a profile goes away". **Check:** "close the last window, then click the Dock icon".

## 2026-12-16: Google accounts signed out at every restart

1. Why? Chromium's account check at launch logged out every Google account on the web.
2. Why did it run? Chromium thought browser sign-in was configured, and no account was signed in to the browser.
3. Why? Arc's app sets Google API client variables, which Chromium reads as "this is a build with sign-in".
4. Why did we miss it? It needs a signed-in profile and a restart. Our test profiles are never signed in.
5. Why was there no test? "Never put real sessions in test builds" was read as "sign-in can't be tested".

**Fix:** no account check in Arc's app. **Check:** `tools/test-google-signin.ts` uses made-up cookies and a local
server. It runs first in `bun run test:live`.

## 2026-12-16: links did nothing, Peek didn't open, pop-ups opened in Chrome windows

1. Why did a click do nothing? The engine asked Arc where to open the page, Arc answered, and the engine cancelled the
   click without opening anything.
2. Why? We took every answer except "here" to mean "Arc will do it". Arc expects the engine to open the page.
3. Why did we believe that? The interface was recovered from method names and types, not from a recording of a click.
4. Why did we miss it? Tests clicked links that stay in the same tab.
5. Why only those? Most links are like that, and nobody tried a pinned tab, where Arc's behavior differs most.

**Fix:** recorded Arc's own engine and copied it. **Check:** "links, windows and video" looks for the new page's color
on screen.

## 2026-12-16: full-screen video refused

1. Why? Chromium refuses full screen for a page without focus.
2. Why no focus? Chromium's own page view turns focus down, so Arc never focused a page it showed.
3. Why? Arc's engine puts its own view around the page to take the keyboard, and ours didn't have one.
4. Why did we miss it? The test tried one tab that had just opened, where it works, and not a switch between tabs.
5. Why wasn't the window checked? It asked the page, which can think it is full screen while the window isn't.

**Fix:** the host view passes focus on. **Check:** "full-screen video" needs the window to be full screen and filled
with the video.

## 2026-12-16: picture in picture was blank

1. Why? The video was drawn outside the visible part of the window.
2. Why? Arc makes the video view larger than its window, then scales the picture down from the bottom-left corner.
   Our layer scaled from its center, in a view that was upside down by comparison.
3. Why? We built the view from its method names. How Arc positions it was only visible in Arc's code and on screen.
4. Why did we miss it? The test read `document.pictureInPictureElement`, which was correct.
5. Why? No test could see a window's contents.

**Fix:** the same kind of layer and view as Arc's engine. **Check:** "picture in picture" needs a window filled with
the video.

## 2026-12-16: ⌘O in Little Arc lost the page

1. Why? Arc moved the page to a normal window, and the engine left it behind.
2. Why? Chromium doesn't move a tab between a pop-up and a normal window.
3. Why wasn't that handled? The method only covered windows of the same type.
4. Why did we miss it? The Little Arc test never opened the app and recorded "inconclusive".
5. Why did that pass? "Inconclusive" wasn't a failure.

**Fix:** move the page, not the tab. **Check:** "Little Arc, then move the page to the sidebar". There is no
"inconclusive" result any more.

## 2026-12-16: crashed pages stayed blank

1. Why? Arc draws its own "this page crashed" screen, and it never did.
2. Why? The engine never told Arc that a page's process had died, or that it was back.
3. Why? Arc's two methods for it were on our list of methods, as stubs that only write to a log.
4. Why did we miss it? We only tested that the browser survives a page crash.
5. Why did stubs stay? Nothing listed which stubs a person can notice.

**Check:** "a crashed page comes back after a reload".

## 2026-12-16: moving over from Arc

| Problem | Why it got through | Prevention |
|---|---|---|
| Folders, names and links missing | The importer had been tried on a small profile, not on real sidebar data | `tools/import-arc-data.test.ts` covers folders, spaces and titles |
| Logins couldn't be read | Chromium 159 encrypts with an extra key tied to the profile folder. We updated Chromium without opening an existing profile | open an older profile in each Chromium update |
| Data went to the wrong profile folder | The folder name was assumed | same test |

## 2026-12-16: passkeys didn't work

Passkeys need Chrome as a helper with two extensions, and those have to be loaded by hand. We called the feature done
when the bridge worked on our test setup. **Still open:** nothing tells a person that the extensions are missing.

## 2026-12-16: Twitter scrolling slower than in Arc

1. Why? The engine was built without Chromium's release optimizations (profile guided and link time).
2. Why? They need hours of build time and more memory than we gave the build.
3. Why wasn't that said? It was in the notes, and not in what we said about the build.

**Prevention:** the everyday ArcMod gets the optimized engine, and the scroll benchmark is run against Arc's engine.

## Reported 2026-12-16 and 2026-12-17

- **The X favorite is empty after the 22:47 restart**: cause found and fixed; see "Empty favorite after a restart" below.
- **AppleScript `execute javascript` never answers**, on both builds, also for `1+1` on a local page. Found while looking at
  the X tab. There is no check for it.

### iCloud Passwords' helper is killed every time ArcMod starts it (2026-12-18)

Since 2026-12-15 macOS has written a crash report for `PasswordManagerBrowserExtensionHelper` every time the iCloud
Passwords extension connects: about 160 by 2026-12-18, all with ArcMod as the parent and `SIGKILL (Code Signature
Invalid)`. The helper is killed about 2 ms after it starts, before any of its code runs. Arc's own copy, running alongside,
never triggers it.

1. **Why is it killed?** Apple signs the helper with a parent launch constraint. Only a parent that has Apple's
   `com.apple.developer.web-browser.public-key-credential` entitlement, or is one of the listed browsers (Chrome, Edge,
   Firefox, Arc and Dia under The Browser Company's team `S6N382Y83G`, Brave, Vivaldi, Opera and others), may start it.
   Shown by decoding the constraint in the helper's signature (`codesign -dvvv` reports "Has Parent Launch Constraints").
2. **Why doesn't ArcMod qualify?** It's re-signed with a personal certificate, so it has neither the entitlement nor
   Arc's team. This is Apple's enforcement and we don't work around it.
3. **Why does it happen over and over?** The extension reconnects, and Chromium starts the helper again each time.
4. **Why didn't a test catch it?** The crash reports belong to Apple's helper, not to ArcMod or Chromium, and the live
   tests looked only for those. No test started a desktop helper.
5. **Why wasn't it known to be impossible?** We checked passkeys against Apple's entitlement, but not the password
   extension, which needs a separate helper app.

**Fix:** when macOS kills a desktop helper as ArcMod starts it, the engine doesn't start it again until ArcMod restarts
(`launch_context_posix.cc`, in `0010-extensions.patch`). The extension gets "Failed to start native messaging host."
straight away. The README says why iCloud Passwords can't work in ArcMod.
**Check:** "extension: a desktop helper macOS stops at launch isn't started again" in `tools/live/checks.ts`. It uses a
helper that kills itself the same way.

### Known broken features fixed for the v0.2.0 release (2026-12-18 to 2026-12-20)

Found by the status audit and the release review rather than reported. Each was a missing piece of Chrome's behaviour where
Arc's app draws the window; the shared why is at the end.

- **⌘⌥-click opened nothing in the background.** The engine turned Chrome's "new split view" into a background tab only
  after asking Arc, so Arc was asked about a disposition it doesn't know and answered as for a current-tab link.
  **Fix:** swap first, then ask (`arc_link_opening.mm`). **Check:** "Cmd-Option-click on a link opens it and keeps the page".
- **`alert()`/`confirm()` in an extension's pop-up window returned at once.** Pages Arc's app doesn't host got the engine's
  dialog manager, which has nowhere to show them. **Fix:** Chromium's own manager for those pages (`arc_ui_javascript.mm`).
  **Check:** "extension: a page in its pop-up window can show confirm()". It passes while the dialog is pending; it doesn't
  yet look for the dialog's window.
- **The eye dropper (`EyeDropper.open()`) never opened.** `OpenEyeDropper` returned nothing in Arc's window. **Fix:**
  macOS's colour sampler, which needs no Chrome window (`arc_browser_window.mm`). **Check:** "the eye dropper opens".
- **Inspecting an extension's service worker showed no DevTools,** and neither did Inspect on a page in a Chrome-drawn
  window. Every DevTools window was handed to Arc's app, which has no page to put it beside. **Fix:** the hook returns
  false when Arc has no page for it, and Chrome opens its own window (`DevToolsShowHook`, `arc_webextras_devtools.mm`).
  **Check:** "extension: inspecting its service worker opens DevTools".
- **AppleScript `execute javascript` never returned.** Arc's handler answers the command, with no result, before it
  pauses it, so the script waited for an answer that had already been given. A second path pauses and never answers.
  **Fix:** ArcMod holds an early answer until Arc has paused, gives an error instead of no result, and ends any command
  still waiting after 20 s (`ArcModInstallAppleScriptFix`). Making it run the script is still open: Arc never asks the
  engine, even with `--enable-applescript-javascript` and "Allow JavaScript from Apple Events" on. **Check:** checked by hand
  with `osascript` on a test build; no live check yet.
- **Passkey extensions missing gave no sign.** **Fix:** the passkeys extension shows "!" and the reason when Chrome can't
  answer (`passkeys/arcmod/worker.ts`). **Check:** `passkeys/worker.test.ts`.
- **Agent tools couldn't attach to a running ArcMod.** Not broken, but unchecked: after "Allow remote debugging" in
  chrome://inspect, Chrome asks before each connection, and that question is a Chrome dialog. **Check:** "an agent can
  connect once remote debugging is allowed in chrome://inspect" (developer tools group) presses Allow and expects the tabs.

Release review fixes in the same build: the desktop-helper check no longer collects a helper that exits normally (that
could free its process ID while Chromium still held it), and `chrome.windows.create` with a moved tab holds only weak
references while the app hears about the move.

1. **Why were these broken?** Each is Chrome behaviour that assumes a Chrome window (dialogs, DevTools, the eye dropper) or
   a disposition Arc never had (split view).
2. **Why weren't they found when the engine was built?** The engine was checked against what Arc's app asks for, and these
   are asked for by pages, extensions and scripts.
3. **Why didn't the live tests catch them?** No check used an extension pop-up window, a service worker's DevTools,
   AppleScript JavaScript, ⌘⌥-click or the eye dropper.
4. **Why not?** The checks were written from bugs as they were reported, not from a list of Chrome features.
5. **Why does that matter now?** Daily use reaches the long tail. The status audit listed every feature; each one fixed
   here has a check.

### Empty favorite after a restart: fixed and installed (2026-12-17)

The open tab came back with no page and no address. Seen twice in the everyday app and reproduced on request at 07:23 and
08:53.

1. **Why was the tab empty?** Arc never asked the engine for its page. The window and its browser were created normally.
2. **Why didn't Arc ask?** With the flags `use-session-restoration` and `use-session-restoration-writer` both on, Arc skips
   every tab of a restored window (`0x1028fe26c`, check at `0x1013f5800`). Local tracing of the 08:53 launch showed that
   check returning "on".
3. **Why is skipping wrong here?** Arc then waits for the engine to hand the tabs back, and nothing does.
4. **Why were the flags on?** Both default to off in Arc's code, and the app's overrides didn't set them, so the value is a
   remote one. LaunchDarkly is offline, and the only saved copy is from 2026-10-12. **Not proven:** how that copy applies.
   Its key doesn't match the app's current anonymous key, and test builds given the same copy kept the flags off.
5. **Why did no test catch it?** Test builds start with no saved flags, so they ran with different flags from the everyday app.

**Fix:** ArcMod overrides both flags to off at every start (`ArcModApplyFlagOverrides` in `mods/hello/ArcMod.m`).
**Check:** "the open tab comes back when Arc's session restoration flags were on" in `tools/live/checks.ts`. It fails on the
build before the fix and passes after it.

**Validation:** the full live suite passed on the fixed build (450 passed, 0 failed, engine 4C4C448C, app `ba0f68286b5f1f2b`),
and so did the Google sign-in check. Installed in the everyday app at 17:07. In its first launch, local tracing showed the
flags check returning "off" and the open tab getting a page that loaded.

**Still open:** where the "on" values came from. The everyday app looks up remote flags for an anonymous user, and no saved
copy matches that lookup. Other saved or remote flags may still differ between the everyday app and test builds.

### Reported 2026-12-17: scrolling bugs in an incognito tab, not reproduced

A long local page scrolled the same in a normal and an incognito window (trackpad events sent to the page view: same
distance, no frame over 20 ms). Real sites, keyboard scrolling and a hand on a trackpad weren't tested. The user later said the page \"wasn't moving\".
