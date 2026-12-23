# SEV reviews

Every ArcMod crash, and every feature we knew was broken, gets a review here before the problem is closed. A fix
without a
check that fails on the old build isn't finished.

## The format

Newest first. Each review has:

1. **Severity**, and why it changed if it did.
2. **Detection:** who or what found it, when, how long it had been out (the first release with it), and why our own
checks
   didn't find it.
3. **Impact:** who was affected, what they couldn't do, and the workaround. There are no analytics in ArcMod, so this is
   always a guess: say what it's based on, and give no numbers.
4. **5 whys.**
5. **Fixes**, in two lists: **immediate fixes** for this bug, and **structural fixes** so that this kind of bug can't
come
   back. Each has its commit and a status: **done**, **running** or **planned**.

Write "not recorded" for anything nobody wrote down at the time, and leave browsing data out.

The reviews from 2026-12-21 and before were moved to this format on 2026-12-22, from what they already said, the git
history
and the status issues. They have no severity of their own: this file was for SEV-2 only, so they are all SEV-2. In them:

- **Not in a release** means that the problem was in Arc Engine while only the everyday ArcMod used it. ArcMod v0.1.0
  (2026-11-28) ran on Arc's own engine. The first release on ours is v0.2.0 (2026-12-20), with Arc Engine v0.2.1,
which has the fix.
- **The live tests** are `tools/live/`, added in `27d8f7a`. Commits with "engine" are in the
  [Arc Engine](https://github.com/CryogenicPlanet/arc-engine) repository.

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

2026-12-22, engine `4C4C4447-5555-3144-A158-86B20768851E` with app changes `b10b3ea1c67e2203` (v0.2.4), on the second Mac:
616 passed, 0 failed, 0 known problems, and the Google sign-in check passed. The run before it had 3 failures: a test
extension answered after the check's 6 s limit, because macOS gives extensions background priority and that Mac was busy.
An earlier v0.2.4 engine without the fixes was as late under the same load. The limit is 20 s now, and each run prints how late the answers were.

The run before those: 2026-12-16, optimized engine `4C4C448C-5555-3144-A16A-428E631FC51D` with app changes `4c57ecc74aa2a61a`, on
the second Mac: 449 passed, 0 failed, 0 known problems, and the Google sign-in check passed. Installed at 22:47.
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

## 2026-12-22: Edit > Paste and Match Style was off in web pages

**Severity:** SEV-3: the page's own menu has the same command, and it works. Nobody reported it.

**What happened:** Edit > Paste and Match Style is greyed out while a web page has the keyboard. With Arc's own engine it's on.
Ordinary Paste works.

**Detection:** the menu bar check on 2026-12-22 at 09:41, the first time it had to fail for a greyed-out item. The first release
with it is v0.2.0 (2026-12-20), the first on Arc Engine: the engine's source has never had the name. v0.1.0 used Arc's
engine. **Why our checks missed it:** the menu bar check asked for every item, and passed when an item was greyed out and nothing
happened.

**Impact (a guess):** anyone who uses this command in a web page. ⇧⌘V belongs to the same menu item, so it should do nothing
either; the checks send no keystrokes, so that wasn't tried. Based on the checks and on reading both engines.
**Workaround:** right-click the text field and choose Paste and Match Style. Tested on v0.2.4 with styled text: it arrives
without its style.

**5 whys**

1. **Why was it off?** Arc's menu item sends `pasteAsPlainText:`, and nothing in our engine answers it. macOS greys out such an
   item.
2. **Why doesn't our engine answer it?** Chromium's name is `pasteAndMatchStyle:`. Arc's engine answers both, with the same
   code. Ours had only Chromium's.
3. **Why did nobody notice the second name?** Our list of what Arc's engine offers covers its 146 classes with names starting
   with Arc. This command is on one of Chromium's own classes, the view that shows a page, which Arc had changed.
4. **Why did no check find it?** The menu bar check recorded that it had asked for the item, not that the item was on.
5. **Why was the check written like that?** Many items are rightly off with an ordinary page, and nobody had sorted those from
   the ones that shouldn't be. So the check accepted them all.

**Immediate fixes**

- **Running** (Arc Engine, branch `next-fixes`): the page answers `pasteAsPlainText:` too, and does what it does for
  `pasteAndMatchStyle:`. It passes its live check. Not in v0.2.4.

**Structural fixes**

- **Done** (`89469a6`): the menu bar check fails for a greyed-out item, unless the item is on a list with a reason. It reads
  the menus with a page open, and a second check turns on the items that only need the page or tab to change.
- **Done** (`89469a6`): "Paste and Match Style" in the live tests copies styled text, pastes it from the menu bar and from
  the page's menu, and looks for the style. On v0.2.4 the menu bar one fails and the page's menu passes. Both pass with
  Arc's engine and with the fixed one (engine `10238b33`).
- **Done**: every command in Arc's menu file was compared with both engines. This is the only one that Arc's engine answers and
  ours doesn't.

### Greyed-out items

Compared on 2026-12-22 on v0.2.4 and on Arc's own engine, both without an account, in nine situations: just started, a page,
back and forward, text selected in a field, text selected in the page, after copying, zoomed in, after closing a tab, and a
split view, and later with text selected with the mouse and with the find bar open. **Three items differ:** Paste and Match Style,
and the two in the next review.

**Rightly off, until something changes.** Each of these turned on in both engines when its need was met:

| Items | Need |
|---|---|
| File > Restore Last Closed Tab; Archive > Clear Archive | a closed tab |
| Archive > Go Back, Go Forward | a page to go to |
| Edit > Find > Find Next, Find Previous | the find bar |
| View > Zoom to Actual Size | a zoomed page |
| View > Close this Split Pane, Separate Page from Split View, Expand Current Split | a split view |
| Edit > Transformations > Make Upper Case, Make Lower Case, Capitalize; Substitutions > Smart Quotes, Smart Dashes, Text Replacement | text in a field |

**Off or gone while an incognito window is in front,** the same 16 with Arc's own engine: File > New Profile; View > Collapse
Pinned Tabs; Spaces > New Space, Edit Theme, Rename Space, Change Profile, Space 1; Tabs > Pin Tab, New Folder, Clear Today;
Archive > View Archive; Extensions > Add Extension, Manage Extensions; Window > Open Library, View Downloads, View Media.

**Rightly off by Arc's code.** Not turned on in a test:

| Items | Need |
|---|---|
| Arc > Show All | another app that is hidden |
| View > Stop Loading | a page that is loading |
| Spaces > Next Space, Previous Space, Manage Spaces… | a second Space |
| Tabs > Reset all tabs in this Space | a pinned tab that has left its page |
| Edit > Find > Find and Replace, Jump to Selection; Substitutions > Smart Copy/Paste, Smart Links, Data Detectors; Spelling and Grammar > Check Grammar With Spelling, Correct Spelling Automatically; Format > Font > Bold, Italic | one of macOS's own text fields. They're on in Arc's command bar |
| View > Appearance > "Websites, Easels, and Notes will use:" | nothing: it's a heading |
| ArcMod > Rename App… | the everyday app |

**Off without an Arc account.** These may be on in Arc for someone who is signed in, which we can't test: File > New Note,
New Easel, Send to Dia; Window > View Easels & Notes, View Boosts.

**Our fault:** Edit > Paste and Match Style, and, with text selected, Edit > Copy URL as Quote and, with the find bar open
too, Edit > Find > Use Selection to Find (next review).

## 2026-12-22: Arc never got the text selected in a page

**Severity:** SEV-3: it affects two less-used menu items, and nobody reported it.

**What happened:** with text selected in a page, Edit > Copy URL as Quote stays greyed out, and so does Edit > Find > Use
Selection to Find when the find bar is open. With Arc's own engine they turn on. Without the find bar, Use Selection to Find is
off with Arc's engine too.

**Detection:** sorting the greyed-out items from the review above, on 2026-12-22 at 11:42. The first release with it is v0.2.0
(2026-12-20), the first on Arc Engine; the code is older (engine `d94999ef`, 2026-10-23). **Why our checks missed it:** the
menu bar check accepted greyed-out items. Even in our first comparison both engines looked the same, because a script had made the selection, and Arc
isn't told about those. Earlier that day we had said that Copy URL as Quote works. That came from reading the code; nobody
had pressed it.

**Impact (a guess):** anyone who uses one of these two items, or their shortcuts, which belong to the same items. Not tested with keystrokes. Other
parts of Arc that use the selected text may be affected; nobody has looked for them all. Based on the checks and the code.
Copy URL as Quote needs no account: with Arc's engine and the fixed one it copies the quote and a link that points to the
selected text, and that is still on the clipboard 12 seconds later.
**Workaround:** for the search, copy the text, open Find and paste it. Not tested. There is none for Copy URL as Quote.

**5 whys**

1. **Why were they off?** Arc turns each one on only when the page's `selectedText` has something in it (`0x100321514`,
   `0x10031ddfc`).
2. **Why was it empty?** Our engine set it to nothing when a page was made, and never again.
3. **Why did nobody finish it?** The property was there and gave a valid answer, so nothing looked unfinished: no crash, and no line in the
   log, which only unwritten methods get.
4. **Why did no check find it?** The same as above: the menu bar check couldn't fail for a greyed-out item.
5. **Why did we believe it worked?** We took "Arc's code has a rule for it" as "it works", and wrote that down without trying it.

**Immediate fixes**

- **Running** (Arc Engine, branch `next-fixes`): the page's selected text is passed on to Arc whenever it changes. It passes its
  live checks. Not in v0.2.4.

**Structural fixes**

- **Done** (`89469a6`): a live check selects text with the mouse and presses both items, and looks for the quote and
  address on the clipboard and for the words in the find bar. Both pass with Arc's engine and with
  the fixed one (engine `10238b33`), and both fail on v0.2.4. The whole menu bar group passes on the fixed one: 125 passed,
  0 failed.
- **Running:** a search of the engine for other values that are set once and never updated.

## 2026-12-22: arc:// addresses didn't open Chrome's built-in pages

**Severity:** SEV-3. Handled as a SEV-2 at first, and lowered because the same pages open with chrome:// addresses.

**Detection:** another user, who asked about `arc://password-manager/passwords` on 2026-12-22 (time not recorded). The
cause was then found by reading the code. The first release with it is v0.2.0 (2026-12-20), the first on our engine; that
comes from the release history. A test build of v0.2.4 without the fix has it; the released versions weren't tested. **Why our checks missed it:** they opened built-in pages
only with chrome:// addresses, accepted either kind, and never looked at the address Arc is given.

**Seen in the app (2026-12-22):** the password manager, extensions, search engine settings, Settings help and a history
search, each opened by both addresses. Without the fix, every arc:// address gave an empty tab called "Untitled", and
every chrome:// address opened its page. Arc's own engine opens the page by either address and calls it arc://.

**Impact (a guess):** anyone on v0.2.0 to v0.2.3 who types an arc:// address, or uses one of Arc's own links to one. The
app contains arc:// addresses for the password manager, search engine settings, extensions, Settings help and history
search. Which buttons use them is inferred from nearby text in the app, not confirmed by pressing them. Built-in pages
were also shown as chrome://. Based on reading Arc's app. **Workaround:** type the same address with chrome://.

**5 whys**

1. **Why didn't the pages open?** Chromium doesn't know arc://, so it treated the address as a link for another app.
2. **Why didn't our engine translate it?** Arc's engine does that inside Chromium's own code, and we never rebuilt that
   part.
3. **Why didn't we know it was missing?** We compared the calls between the app and the engine, not what the addresses in
   them mean.
4. **Why didn't our notes catch it?** A note from 2026-10-22 (engine: `results/cef-mapping.md`) already said the app links
   to `arc://password-manager`. It was written to compare engine options, and nobody turned it into a task or a check.
5. **Why didn't the live tests catch it?** Their page list was written with Chromium's chrome:// addresses, not the ones
   Arc's app uses.

**Immediate fixes**

- **Done** (engine `2433d740`, v0.2.4): arc:// addresses open the chrome:// page, and Arc is told arc://.
  Reviewed, built and checked live on 2026-12-22 (engine `4C4C4447-5555-3144-A158-86B20768851E`).

**Structural fixes**

- **Done** (`a0e66e0`): "arc:// addresses" in the live tests opens every built-in page by both addresses, and covers back,
  forward, reload and restart, extensions, and 18 ways a web page could try to open one. Passes on the
  new engine: 90 passed, 0 failed. For 10 of the 67 pages, such as `welcome` and `dino`, chrome:// shows no normal page
  either, so there it only shows that both addresses do the same. The group itself hasn't run on the old engine.
- **Planned:** list every address built into Arc's app and check that each one opens. A suggestion, not agreed yet.

## 2026-12-22: a favorite's links, shortcuts and full screen stopped working

**Severity:** SEV-2. Handled as a SEV-1 at first, because links had stopped working in the everyday ArcMod and nobody
knew why or how far it went. Lowered once the trigger was known: it takes a split view opened from a favorite or
pinned tab, it affects that one tab, and nothing is lost. Correction, later that day: Duplicate, and Command-click on Back or Forward, do the
same in any tab. It stays a SEV-2: that's still one page at a time, and the page they start from keeps working.

**What happened:** in one favorite, links to other sites, the page menu's New Tab and New Window, ⌘C, ⌘F and a video's
full-screen button did nothing, with no error. Menu bar commands and every other tab worked.

**Cause:** when a favorite's or pinned tab's link opens in split view, Arc moves that tab's page into the split and asks the engine for a
copy to put back (`-[ArcWebContents clone]`). Our copy was never added to a browser window. Chromium sends links, unhandled
shortcuts and full-screen requests to a page's window, so for that page they went nowhere. Arc's own engine adds the copy.

**Proven:** the steps (favorite > Open Link in Split View > another tab > back) break links and the page menu on engines v0.2.2
and v0.2.4, and not on Arc's engine, one run each. Pinned tabs, also inside folders, break the same
way. Normal tabs don't after a split view: Arc makes no copy for them. In the everyday app, that favorite's page was missing from Pages in
`chrome://inspect`, as a page without a window is.
**Not proven:** that this is how the everyday app got there. The user "possibly" used split view on it. ⌘C, ⌘F and full
screen weren't run on the reproduction; they follow from the code.

**Detection:** the maintainer, in daily use, on 2026-12-22 at 00:39, with a recording. The first release with it is
v0.2.0 (2026-12-20), the first on Arc Engine; the code is older (engine `eea53761`, 2026-10-23). **Why our checks
missed it:** the split view check starts from a normal tab, which Arc doesn't copy, looks only at the new page, and
then restarts the app.

**Impact (a guess):** anyone on v0.2.0 to v0.2.3 who opens a link in split view from a favorite or pinned tab and then
goes back to that tab. Also anyone who chose Duplicate, or Command-clicked Back or Forward, in any tab, normal ones
included: there it's the copy that breaks, in the new tab, and the page it was made from keeps working. In a broken page, links to other sites, the page menu's New Tab and New Window, shortcuts and full screen
do nothing. Based on the reproduction, on reading the code, and on one report. **Workaround:** open that
site in a new normal tab. Other tabs and the menu bar kept working. Tested on the old build, after a split view from a favorite, a
pinned tab and a pinned tab in a folder: Refresh doesn't help. File > Close Tab and then opening
the tab again repairs both kinds of pinned tab, but not a favorite. Quitting and reopening ArcMod hasn't been tested as a workaround.

**5 whys**

1. **Why did links do nothing?** The page had no window to pass them to.
2. **Why not?** Our `clone` left the copy unattached, "until a browser takes it".
3. **Why did nothing take it?** Arc expects the engine to have done it, and never asks.
4. **Why did we get that wrong?** `clone` was written on 2026-10-23, in a batch of more than 100 methods that had only logged
   a line. Its spec left "how are clone ownership and view creation handled?" open, and none of the 72 recordings of Arc's
   engine had a `clone` call, so nothing showed the difference.
5. **Why didn't anything notice?** Nothing checks that a page on screen has a window, in the app or in the tests.

**Immediate fixes**

- **Done** (engine `7bd89a8f` to `71c5cb72`, v0.2.4): the copy joins its page's
  window, as Arc's engine does it (recorded 2026-12-22): right after the page, not active, same tab group and size,
  opened by the active tab, and without telling the app about a new tab. Reviewed, built
  and checked live on 2026-12-22 (engine `4C4C4447-5555-3144-A158-86B20768851E`, which also has `2433d740`).
  The first full build failed at 03:56 on 2026-12-22. The compiler found it: the build folder still had
  `tab_strip_model.cc` from an earlier version of the patches, and the build script didn't reset files that the final
  version no longer touches. The patches themselves had only been syntax-checked, on a clean copy, which can't show
  that. The build now checks that its folder matches the patches.

**Structural fixes**

- **Done** (same engine commits): a page the app gives to a window is never dropped. If the window is closing, is
  asking its pages whether it may close, or is changing its tabs, the page waits. If the window is gone, the page goes
  to the window that shows it. A page on screen that lost its window gets one back within a third of a second, with
  one log line and no address.
- **Done** (same engine commits): an incognito page is never added to an ordinary window. Review found that the
  engine didn't check. Forcing it on the old engine put the page there. We haven't seen Arc's app do it.
- **Done** (`89d5605`): live checks on the tab an action started from, for each kind of tab, and after every group
  of checks, that each page on screen belongs to a window. They fail on the old
  engine and pass on the new one: 25 passed, 0 failed.
- **Running** (first part in `78e280b`, not merged): a problem recorder for the maintainer's own build, off by default,
  which keeps the last few steps and says where a click or scroll got lost. The first part, for scrolling, has run
  live: 9 of 12 checks passed in a run that was cut off, two of the rest had passed on the same build earlier, and the
  Peek check failed because the test opened an ordinary tab. Its report on a tab has never run live.
- **Done** (`89469a6`): live checks for the other ways Arc asks for a copy: Duplicate in the sidebar menu, and
  Command-click on Back and on Forward, each from a favorite, a pinned tab and a normal tab. All 9 fail on the old engine
  and pass on the new one.
- **Done** (`89469a6`): the check that each page on screen belongs to a window runs after each check, not once per
  group, and fails when the app is gone. The full suite hasn't run with it yet.
- **Done** (`89469a6`): live checks that a tab still works after its page opened a window, a link was Command-clicked,
  an extension opened a tab, a download, Refresh, and Close Tab. They pass on the new engine. On the old one all but
  Close Tab passed too, so they aren't checks for this bug.

### Checks

| Check | Test build of v0.2.4, before the fix | With the fix |
|---|---|---|
| Favorite, pinned tab, pinned tab in a folder: Open Link in Split View, another tab, back | all 3 fail | passes |
| The same for New Tab, New Window and Little Arc, and all four from a normal tab | pass | passes |
| A page given to a closed window, for each kind of tab: link, page menu, full screen | all 4 fail | passes |
| An incognito page stays out of an ordinary window | fails | passes |
| A copy made while the tabs change goes next to its page | fails | passes |
| A page that comes while a window asks whether it may close, and the close is cancelled | passes | passes |
| Duplicate, Command-click on Back, Command-click on Forward: a favorite, a pinned tab, a normal tab | all 9 fail | passes |
| After each check (after each group in v0.2.4): each page on screen belongs to a window | fails | passes |

**Not covered:** a shortcut the page doesn't use, such as ⌘F, because the checks send no keystrokes. **Untested:** a copy
made by Reload into a new tab, one made by picking a page from the history menu, and a split view made by dragging a tab
into the page: the probe can't do a real drag. Add Split View in a favorite's or pinned tab's own menu does nothing, and that's the
same with Arc's own engine. View > Add Split View works for them.

### Timeline (2026-12-22, PST)

| Time | What |
|---|---|
| 00:39 | Reported with a recording |
| 00:45 | Tidy Tabs blamed. The user corrects the order at 00:46 |
| 00:47 | Peek blamed |
| about 01:15 | First test round done. **It opened a split view from a favorite and passed,** because it only looked at the new page |
| 01:23 | Next theory: Arc doesn't think the page is on screen. The next round waits for an engine build; the build is paused for it |
| 01:39 to 01:54 | The user reports what works and what doesn't: ⌘C, ⌘F, the menu bar, other tabs. That gives the lost-window explanation, and full screen failing is predicted before it's tried |
| 01:56 | The broken state is recreated by force on the other Mac |
| 02:16 | The real trigger is found |
| 02:28 | First version of the engine fix (`7bd89a8f`). Review rounds follow until 03:06 (`71c5cb72`) |
| 03:32 | The arc:// fix joins the same engine build (`2433d740`) |
| 03:56 | The first full build fails, because of a file left in the build folder |
| 04:03 | Second build starts, and is ready at 04:16 |
| 04:21 | The new checks pass on it: 25 of 25 |
| 05:30 | First full run: 613 passed, 3 failed, all in the extension checks. **The release is held** |
| 05:30 to 06:31 | The same extension checks, over and over, on the old and the new engine. Answers come late on both when the Mac is busy, because macOS runs an extension at background priority. The checks gave up after 6 s; now they wait 20 s and print the time. About 13 minutes of this went to a bug in the test script |
| 07:22 | Second full run: 616 passed, 0 failed |
| 07:32 | v0.2.4 released |

Report to trigger: 1 h 37 min. The useful symptoms arrived an hour in and gave the explanation in 15 minutes. Report to
release: 6 h 53 min.

### Every path looked at

| Idea | Why it was considered | What ended it |
|---|---|---|
| The link, its redirect or the network | One link failed, others seemed to work | All addresses answered; pages were dropped before loading |
| Tidy Tabs | Its groups were saved seconds after a failed click | The user ran it afterwards |
| Peek | The tab was a favorite, whose links open in Peek; Peek had broken before | Links from fresh favorites opened. New Tab, ⌘C and full screen don't use Peek |
| Sleep, long uptime, engine version, two windows | The app had run for 26 hours and just woken up | Not reproduced in short runs with simulated sleep |
| Arc doesn't think the page is on screen | Arc ignores links from such pages, and it fit the dropped renderers | ⌘C and full screen don't use that check; Arc was never asked |
| Keys going to a hidden page | ⌘C and ⌘F both failed | Links and the page menu failed too |
| **The page has no window** | Everything that failed goes through the window, and everything that worked doesn't | **Correct** |
| Our own refusal to add pages to a closing window | It leaves the same state | ⌘F worked in a new tab. A real weakness, but not the trigger |
| **Split view's copy** | The remaining way for Arc to get a page | **Reproduced** |

### Why did it take so long to find?

1. **We chased suspects before sorting symptoms.** File times and the last similar bug led. A list of what works and what
   doesn't came an hour in, from the user, one item at a time.
2. **Our test triggered the bug and passed.** It checked the page that opened, never the tab it came from. The release suite
   has the same gap: its split view check starts from a normal tab, looks at the new page and restarts the app.
3. **The app couldn't say what was wrong.** Its error output goes to `/dev/null`, and nothing shows a tab's window. The state
   had to be inferred from clicks.
4. **The machine was shared.** Test rounds queued behind an engine build until builds could be paused.

## 2026-12-22: New Window greyed out in the Dock menu

**Severity:** SEV-2.

**Detection:** another user, on 2026-12-22 (time not recorded). In every release: v0.1.0 (2026-11-28) already had the
list without these names. **Why our checks missed it:** the menu checks walk the menu bar and the pages' context
menus. None asked for the Dock menu.

**Impact (a guess):** everyone who right-clicks ArcMod in the Dock: "New Window" and "New Incognito Window" can't be
chosen. Based on the code, which doesn't depend on the person's setup, and on one report. **Workaround:** the same two
commands in the File menu.

**5 whys**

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

**Immediate fixes**

- **Done** (`aac4429`, v0.2.4): both names are on the list, whose size now follows from its contents. Works in the
  app (2026-12-22, engine `4C4C4447-5555-3144-A158-86B20768851E`).
- **Done** (`aac4429`): "Dock menu: …" in the live tests asks for the menu as macOS does, expects both items to be
  usable, presses each, and expects a new ordinary or incognito window, with a window open and with none. All
  four pass with the fix, and all four fail without it, because the item is greyed out.

**Structural fixes**

- **Done** (`aac4429`): "no other command is greyed out for want of an account" reads every command from Arc's app
  delegate while it runs, and fails for a refused one that isn't on a short list of known ones, whichever menu uses
  it. Its first run failed on `handleScreenParametersDidChange`, which macOS calls when the
  screens change and no menu uses. That was a fault in the check, corrected in `22d325b`; it
  has passed since. Without the fixes it names exactly the three commands that were missing: the two here and Copy.
- **Running** (branch `entry-points`): a list of every way into the app, the Dock menu included, and a check that
  tries each one. Being written.

Looked at for the same mistake, by reading Arc's code:

| Menu | Result |
|---|---|
| The rest of the Dock menu: Little Arc's "show all" and "close all" | Fine: ArcMod already decides these by whether a Little Arc is open |
| Sidebar, tab, space and toolbar menus | Fine: the Dock menu is the only menu built in code that uses the app delegate's commands. The others carry their own code, name their own target, or ask the window |
| Little Arc and browser window commands | Fine: those validators look at the window, not at the account |
| Status menu | Arc has none |
| Help Center, Contact the Team, Boost Gallery, Record Trace | Still refused, on purpose: they belong to Arc's services |

## 2026-12-22: Edit > Copy was off in Developer Tools and in questions

**Severity:** SEV-3: it affects two less-used windows, and nobody reported it. It's real: without the fix, Copy is greyed out in Developer Tools in its own
window and in a question with a text field. It was never off in browser windows or in Little Arc.

**Detection:** reading Arc's code for the list of every way into the app, on 2026-12-22, then a check on a test build without the fix. Nobody had reported it. By the code
it's in every release: v0.1.0 (2026-11-28) already had the list without this name. **Why our checks missed it:** they press Copy in the
menus of pages, and Edit > Copy only in the browser window, which answers it by itself.

**Impact (a guess):** everyone who copies in one of those two windows with Edit > Copy. ⌘C belongs to the same menu item, so
it should have been off too; the checks send no keystrokes, so that wasn't tried. Based on the checks and the code.
**Workaround:** Copy in the page's own menu, where there is one.

**5 whys**

1. **Why would Copy be off?** Arc has its own command for it, `copyAction:`. Three
   places answer it: the browser window, Settings, and the app itself for other windows. Developer Tools gets the app's
   answer, which is no without an account (`0x100235ad4`). For a question, the browser window behind it answers, and it
   said no too.
2. **Why didn't ArcMod allow it?** It was missing from the list of commands the app may do without an account
   (`ArcModLocalMenuAction`).
3. **Why was it missing?** Copy was fixed for the browser window on 2026-10-13 (`9409e71`), in that window's own list.
   Nobody asked which other windows answer the same command.
4. **Why did no check find it?** Every Copy check worked in a browser window.
5. **Why wasn't it caught when the Dock menu was fixed?** The new check for refused commands did list it, and we wrote it
   down as fine because "the window's own Copy is used". Nobody checked that for the windows that don't have one.

**Immediate fixes**

- **Done** (`b762a7d`, v0.2.4): the app may do `copyAction:` without an account. All it does is send the ordinary
  Copy to whatever has the keyboard (`0x100231b14`). Works in the app
  (2026-12-22, engine `4C4C4447-5555-3144-A158-86B20768851E`).

**Structural fixes**

- **Done** (`c4f4941`): "Edit > Copy" in the live tests selects text and uses the menu item in a browser window, in
  Developer Tools in its own window, in a question with a text field and in Little Arc. All four pass with
  the fix. Without it, Developer Tools and the question fail, and the other two pass.
- **Done** (`b762a7d`): the check for refused commands no longer accepts this one.
- **Running** (branch `entry-points`): a list of every way into the app, and a check that tries each one. Being written.

## 2026-12-21: AppleScript's execute javascript never ran a script

**Severity:** SEV-2.

**Detection:** an October note, which took it for Arc's own behaviour. How long it had been out: in ArcMod v0.2.0
(2026-12-20) to v0.2.2, whose engine calls every live page crashed; not recorded for v0.1.0. Until `306d3fb` the
script also hung (see 2026-12-20 below). **Why our checks missed it:** none ran JavaScript through Arc's app, and the
engine's recordings had no `errorStatus` call.

**Impact (a guess):** people who script ArcMod with `execute javascript`: they got no result, or an error. Nothing
else visible depends on it. Based on the code. **Workaround:** none recorded.

**5 whys**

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

**Immediate fixes**

- **Done** (engine `e1d6d8de`, app `4b53c55`): `errorStatus` is nil while the renderer runs. ArcMod runs scripts only
  when "Let apps run JavaScript in tabs" is on (off by default, on in agent builds), because Arc never checked
  Chrome's "Allow JavaScript from Apple Events". The same setting covers `set URL of tab to "javascript:…"`.

**Structural fixes**

- **Done** (`4b53c55`): the "AppleScript" group in the live tests. The probe runs the command through Arc's handler,
  as Cocoa does for a script's event; a real event can't be used, see the group's comment.

## 2026-12-21: Quit did nothing while a save offer was open

**Severity:** SEV-2.

**Detection:** the engine's own tests, whose quit timed out; date not recorded. It happens on Arc's own engine too, so
probably in every release up to v0.2.2. **Why our checks missed it:** the timeout was put down to the engine's
termination, and no live check quit with an offer open.

**Impact (a guess):** anyone who quits while Arc offers to save a password, address, card or extension: Quit only
beeps. Based on the code and the tests. **Workaround:** answer the offer first.

**5 whys**

1. **Why?** `-[NSApplication terminate:]` cancels Quit while a sheet that "prevents application termination when
   modal" is open, before asking Arc's delegate. Arc's save offers (password, address, card, extensions) are sheets
   of its own `Dialogs.SheetWindow` class, which keeps AppKit's default, so Quit only beeped.
2. **Why didn't Arc see it?** It happens on Arc's own engine too; most people answer the offer first.
3. **Why did the engine's tests blame the engine?** Their quit timed out at 15 s and was put down to termination; the
   recordings show Arc's engine never got `tryToTerminate:` either.

**Immediate fixes**

- **Done** (`4b53c55`): ArcMod says that sheets of Arc's class don't block Quit (`ArcModInstallSheetQuitFix`). The
  class is also used for Arc's own questions, like downloads in progress at Quit; Arc already ignores a second Quit
  while one shows.

**Structural fixes**

- **Done** (`4b53c55`): checks "Quit works while a save offer is showing" and "Quit again while Arc asks about a
  running download keeps the one question". Quitting takes about 8 s in the live tests on both engines.

## 2026-12-21: the command bar never suggested most visited sites

**Severity:** SEV-2.

Arc builds the list (`AppAction.indexSearchClient`: Chromium's top sites and site engagement) where the network process
connects (`0x10011b520`), only when the signed-in path has asked for it, and sends it as
`Just(action).delay(for: 1 s, scheduler: .main)` in the same chain of effects that restores windows. Whatever delay is
there, windows wait for it.

**Detection:** our audit of what Arc does only while signing in, by 2026-12-16. In every release up to v0.2.2: nothing
had turned it on. **Why our checks missed it:** nothing looked at what the command bar suggests. The sites need visits
first, and the tests start with new data.

**Impact (a guess):** everyone without an account, which is everyone: the command bar suggests fewer sites. Based on
the code. **Workaround:** none recorded.

**5 whys**

The first three are about why two earlier fixes failed. Why it was missing: Arc builds the list only on the signed-in
path.

1. **Why did the first try (at launch) fail?** It was a launch action, run before windows are restored.
2. **Why did the second (30 s after the connect) fail?** Restored windows stayed undrawn for those 30 s. "The open tab
   comes back after a restart" and "pinned tabs and favorites keep their icons after a restart" failed with it and
   passed without it (same engine, same tools).
3. **Why wasn't that seen at once?** The harness read the undrawn window as a locked Mac (now told apart), and the
   check had only been run on the group, not with a restart.

**Immediate fixes**

- **Done** (`4b53c55`): always built, with no delay (`mov w0, #0`, `tools/patch-local-mode.ts`), so the action goes
  out on the next turn of the main queue and holds nothing back. Arc repeats it every 4 hours.

**Structural fixes**

- **Done** (`4b53c55`): check "Arc gets the most visited sites without an account, and restores windows as usual"
  (visits, a restart, then Arc asks the engine and gets sites). The list itself lives in Arc's memory; the check sees
  the engine's answer, not the command bar.
- **Done** (`4b53c55`): the live tests say "the app hasn't drawn them" when every window is blank and the screen isn't
  locked.

## 2026-12-21: also closed

- **Archive Tab after selecting a background tab** works on the current engine. **Check:** "Archive Tab closes a tab you
  switched back to".
- **Computer Use followed your selected tab.** It drives Arc's window, which shares your selection. ArcMod's agent tools
  and Playwright address pages by their DevTools target. **Check:** "agent pages while you browse" (same URL in two tabs,
  Little Arc).
- **Engine:** the first camera and microphone states are sent (zeros included), and a tab's thumbnail is taken when its
  window is covered as well as when it's hidden, as in Arc's engine's recordings (and when a covered tab is hidden).
- **iCloud Passwords** stays impossible without Apple's `com.apple.developer.web-browser.public-key-credential`
  entitlement, which would also enable Touch ID passkeys.

## 2026-12-20: known broken features fixed for v0.2.0

**Severity:** SEV-2.

Each was a missing piece of Chrome's behaviour where Arc's app draws the window.

**Detection:** the status audit and the release review, 2026-12-18 to 2026-12-20. Not reported by anyone. Not in a
release. The passkeys item isn't tied to the engine; which releases had it isn't recorded. **Why our checks missed
it:** no check used an extension pop-up window, a service worker's DevTools, AppleScript JavaScript, ⌘⌥-click or the
eye dropper.

**Impact (a guess):** people who use one of the features below. Who and how many isn't recorded. **Workarounds:** not
recorded.

**5 whys**

1. **Why were these broken?** Each is Chrome behaviour that assumes a Chrome window (dialogs, DevTools, the eye dropper) or
   a disposition Arc never had (split view).
2. **Why weren't they found when the engine was built?** The engine was checked against what Arc's app asks for, and these
   are asked for by pages, extensions and scripts.
3. **Why didn't the live tests catch them?** No check used an extension pop-up window, a service worker's DevTools,
   AppleScript JavaScript, ⌘⌥-click or the eye dropper.
4. **Why not?** The checks were written from bugs as they were reported, not from a list of Chrome features.
5. **Why does that matter now?** Daily use reaches the long tail. The status audit listed every feature; each one fixed
   here has a check.

**Immediate fixes**

- **Done** (engine `2c67ac99`, app `306d3fb` and `424255a`): one fix for each item in the list below.

**Structural fixes**

- **Done** (`27d8f7a`): a check for each item in the list below, except where it says otherwise.
- **Done:** the status audit listed every feature; what it found broken is in this file.

What each one was:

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

Making AppleScript run the script was done a day later (2026-12-21 above).

## 2026-12-18: iCloud Passwords' helper is killed every time ArcMod starts it

**Severity:** SEV-2.

Since 2026-12-15 macOS has written a crash report for `PasswordManagerBrowserExtensionHelper` every time the iCloud
Passwords extension connects: about 160 by 2026-12-18, all with ArcMod as the parent and `SIGKILL (Code Signature
Invalid)`. The helper is killed about 2 ms after it starts, before any of its code runs. Arc's own copy, running alongside,
never triggers it.

**Detection:** macOS's crash reports, by 2026-12-18; they go back to 2026-12-15. Which releases had it isn't recorded.
**Why our checks missed it:** they looked only for crash reports of ArcMod and Chromium, and no test started a desktop
helper.

**Impact (a guess):** people with the iCloud Passwords extension: it can't work, and macOS writes a crash report each
time it tries. Based on the crash reports of one Mac. **Workaround:** ArcMod's own password manager.

**5 whys**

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

**Immediate fixes**

- **Done** (engine `2c67ac99`): when macOS kills a desktop helper as ArcMod starts it, the engine doesn't start it
  again until ArcMod restarts (`launch_context_posix.cc`, in `0010-extensions.patch`). The extension gets "Failed to
  start native messaging host." straight away.
- **Done:** the README says why iCloud Passwords can't work in ArcMod. That part can't be fixed.

**Structural fixes**

- **Done** (`27d8f7a`): check "extension: a desktop helper macOS stops at launch isn't started again". It uses a
  helper that kills itself the same way.

## 2026-12-17: scrolling bugs in an incognito tab, not reproduced

**Severity:** none given: nothing was found to fix.

A long local page scrolled the same in a normal and an incognito window (trackpad events sent to the page view: same
distance, no frame over 20 ms). Real sites, keyboard scrolling and a hand on a trackpad weren't tested. The user later
said the page "wasn't moving".

## 2026-12-17: an open tab came back empty after a restart

**Severity:** SEV-2.

**Detection:** the maintainer, in daily use, after a restart on 2026-12-16 at 22:47. Seen twice, and reproduced on
request at 07:23 and 08:53 the next day. How long it had been out isn't recorded: the flags are Arc's own, so v0.1.0
may have it too. **Why our checks missed it:** test builds start with no saved flags, so they ran with different flags
from the everyday app.

**Impact (a guess):** people whose ArcMod has those two flags on: after a restart the open tab has no page and no
address. Who has them on isn't known. **Workaround:** not recorded.

**5 whys**

1. **Why was the tab empty?** Arc never asked the engine for its page. The window and its browser were created normally.
2. **Why didn't Arc ask?** With the flags `use-session-restoration` and `use-session-restoration-writer` both on, Arc skips
   every tab of a restored window (`0x1028fe26c`, check at `0x1013f5800`). Local tracing of the 08:53 launch showed that
   check returning "on".
3. **Why is skipping wrong here?** Arc then waits for the engine to hand the tabs back, and nothing does.
4. **Why were the flags on?** Both default to off in Arc's code, and the app's overrides didn't set them, so the value is a
   remote one. LaunchDarkly is offline, and the only saved copy is from 2026-10-12. **Not proven:** how that copy applies.
   Its key doesn't match the app's current anonymous key, and test builds given the same copy kept the flags off.
5. **Why did no test catch it?** Test builds start with no saved flags, so they ran with different flags from the everyday app.

**Immediate fixes**

- **Done** (`306d3fb`): ArcMod overrides both flags to off at every start (`ArcModApplyFlagOverrides` in
  `mods/hello/ArcMod.m`). Installed in the everyday app at 17:07; its first launch showed the check returning "off"
  and the open tab loading.

**Structural fixes**

- **Done** (`27d8f7a`): check "the open tab comes back when Arc's session restoration flags were on". It fails on the
  build before the fix and passes after it.

**Validation:** the full live suite passed on the fixed build (450 passed, 0 failed, engine 4C4C448C, app `ba0f68286b5f1f2b`),
and so did the Google sign-in check.

**Still open:** where the "on" values came from. The everyday app looks up remote flags for an anonymous user, and no saved
copy matches that lookup. Other saved or remote flags may still differ between the everyday app and test builds.

## 2026-12-16: a tab goes dead and can't reload

**Severity:** SEV-2.

**Detection:** the maintainer, in daily use, on 2026-12-16. Not in a release. **Why our checks missed it:** the check
that unloads a tab only looked for a crash and never went back to the tab.

**Impact (a guess):** a tab that Chromium had unloaded in the background, often the first one, wouldn't open or
reload. Based on one Mac. **Workaround:** not recorded.

**5 whys**

1. Why was it dead? Nothing was behind the sidebar tab. Arc had been told that its page closed.
2. Why was it told that? To save memory, Chromium unloads tabs in the background. On a Mac it does so by swapping in a
   new page object, and our layer reported the old one as closed. Arc's engine keeps the same object.
3. Why didn't we handle the swap? `nativeContentsDestroyed` treated every page that goes away as a closed tab.
4. Why did we miss it? The check that unloads a tab only looked for a crash. It never went back to the tab.
5. Why was that enough? Every run is short and has memory to spare, so nothing showed what happens to a tab that
   Chromium unloads by itself.

**Immediate fixes**

- **Done** (engine `2c67ac99`): `WebContentsDiscard` is on, so an unloaded tab keeps its page object.

**Structural fixes**

- **Done** (`27d8f7a`): checks "come back to a tab that was unloaded to save memory" (fails on the engine installed
  that day), and "the open tab comes back after a restart, and reloads".

That memory was the trigger on the reporting Mac is likely, not proven: the tab had been in the background for eight minutes,
and unloading a tab by hand gives the same symptoms.

## 2026-12-16: pinned tabs and favorites lose their icons after a restart

**Severity:** SEV-2.

**Detection:** the maintainer, in daily use, on 2026-12-16. In v0.1.0 (2026-11-28), which had no code for it; fixed
for v0.2.0. **Why our checks missed it:** the test app starts with new data and didn't restore windows, and nothing
looked at the sidebar after a restart.

**Impact (a guess):** everyone, after each restart: tabs that haven't been opened show grey squares. Based on the
code. **Workaround:** opening the tab gives it its own icon.

**5 whys**

1. Why grey squares? A tab that hasn't been opened has no icon of its own, and Arc didn't show the one it had saved.
2. Why not? Arc asks for the saved icons in one place, while signing in. ArcMod has no account, so that never ran.
3. Why didn't we know? We went through what Arc does without an account by feature, not by what its sign-in step starts.
4. Why did we miss it? The test app starts with new data, and turns off the restoring of windows. Nothing looked at the
   sidebar after a restart.
5. Why? We took a restart to be the same as a start.

**Immediate fixes**

- **Done** (`469a0ff`): `tools/saved-icons-bridge.ts` runs that step of the sign-in at launch.

**Structural fixes**

- **Done** (`27d8f7a`): check "pinned tabs and favorites keep their icons after a restart" counts the icons' pixels:
  20% were left before the fix.
- **Done:** an audit of what Arc does only while signing in; see "found by looking for more of the same".

## 2026-12-16: a favorite's icon disappears while browsing

**Severity:** SEV-2.

**Detection:** the maintainer, in daily use, on 2026-12-16. Not in a release. **Why our checks missed it:** the tests'
server is on the same Mac and always answers, so no test had a network that fails.

**Impact (a guess):** a favorite, which is only its icon, turns blank after a reload that gets no answer. Based on one
report and the code; that this is what happened there is likely, not proven. **Workaround:** not recorded.

**5 whys**

1. Why did an icon disappear? Chromium deleted it, from the tab and from disk.
2. Why? It downloads the icon again on a reload. When that got no answer at all, such as after a wake from sleep or a
   network change, it treated the icon as gone from the site.
3. Why does that show in Arc? A favorite is only its icon.
4. Why did we miss it? No test had a network that fails.
5. Why? The tests' server is on the same Mac and always answers.

**Immediate fixes**

- **Done** (engine `2c67ac99`): only a server's answer (404) deletes an icon now.

**Structural fixes**

- **Done** (`27d8f7a`): check "an icon stays when downloading it again fails".

Two wrong turns, to avoid next time: a test script read the icon files itself, which looked like ArcMod reading them;
and a pixel count fell because a folder was closed, not because icons were missing. Look at the picture first.

## 2026-12-16: found by looking for more of the same

**Severity:** SEV-2.

| Problem | Cause | Check |
|---|---|---|
| A tab that an extension moves loses its icon, audio dot and color | The new wrapper started empty | what a tab shows |
| Arc isn't told about a new zoom level | Nothing observed it | what a tab shows |
| "Warn before quitting" does nothing | Only asked for a signed-in user | Arc without an account |
| Set as Default Browser is greyed out | Same | Arc without an account |

**Detection:** two audits after the two problems above: what Chromium changes without Arc hearing, and what Arc does
only while signing in. The first two rows: not in a release. The last two were in v0.1.0. **Why our checks missed
it:** not recorded one by one. The restored-tab problem below had passed because the install gate looked only at the
engine.

**Impact (a guess):** what the table says, for anyone who uses those features. Based on the code; nobody had reported
them. **Workarounds:** not recorded.

**5 whys**

Not recorded one by one; the causes are in the table.

**Immediate fixes**

- **Done** (engine `2c67ac99`): the extension and zoom rows.
- **Done** (`469a0ff`, `306d3fb`): the two rows about a signed-in user.

**Structural fixes**

- **Done** (`27d8f7a`): the check in each row.
- **Done** (`27d8f7a`): the install gate also compares ArcMod's own changes to Arc (`ArcModAppChanges`). A patch from
  this batch broke something itself: asking for the most visited sites (`.indexSearchClient`) at launch kept the last
  open tab from coming back, on an engine that had passed everything. A live check caught it; the gate wouldn't have.

Two more came from reading the source, and were changed, but never seen to happen: half of a split view staying blank
after an extension unloads it (the engine without the change showed it fine too), and a background tab that may notify
being unloaded when memory is very short (nothing lets a test cause that). They are precautions, and have no check.

Left out after review: that action where the network process connects (it holds up the restoring of windows by a second,
and Arc stops itself if a profile isn't loaded yet), and the Dock click's account check at `0x10012b498` (no proven
benefit, and it could open two windows).

Still open when this was written: Arc isn't told when a tab is frozen or unloaded (`state`), what the values mean
hasn't been recorded from Arc's engine; high background CPU is never reported; a new page's icon is empty for a moment,
and on an error page.

## 2026-12-16: Copy Link Address quits ArcMod

**Severity:** SEV-2.

**Detection:** the maintainer, in daily use, on 2026-12-16 at 06:43 and 06:44. Not in a release. **Why our checks
missed it:** the context menu check only pressed Reload, on an empty page.

**Impact (a guess):** anyone who uses Copy Link Address, Copy Image, Copy Video Frame or Translate from a page's menu:
ArcMod quits. Based on two crashes and the code. **Workaround:** not recorded.

**5 whys**

1. Why did it quit? `ToastController::CreateToast` found no window to attach its "Link copied" message to and hit
   `CHECK_IS_TEST()`.
2. Why was there no window? The message attaches to Chrome's toolbar area, which Arc's windows don't have.
3. Why did it try? Nothing told the toast code that Arc's app is the host. About 50 places in Chromium show toasts.
4. Why didn't a test find it? The context menu test only pressed Reload, on an empty page.
5. Why was that accepted? We counted a feature as covered once a test had its name, without asking what it did.

**Immediate fixes**

- **Done** (engine `2c67ac99`): no toasts when Arc's app is the host.

**Structural fixes**

- **Done** (`27d8f7a`): "context menus" presses every item on a link, image, video, selection, text field and page,
  and reads the clipboard.
- **Done** (engine `2c67ac99`): Chromium's "only tests get here" checks write a crash report and carry on, instead of
  quitting.

## 2026-12-16: crashes found by review and live tests before anyone reported them

**Severity:** SEV-2.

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

**Detection:** review and the new live tests, on 2026-12-16. Not reported by anyone. Not in a release. **Why our
checks missed it:** there was none for these steps. The side panel row had been listed as unreachable without pressing
the buttons on Chromium's own pages.

**Impact (a guess):** what the table says, for anyone who takes those steps: ArcMod quits. Based on the tests.
**Workarounds:** not recorded.

**5 whys**

Not recorded one by one; the causes are in the table, and the shared ones in "The causes behind all of them".

**Immediate fixes**

- **Done** (engine `188a6b8b` and `2c67ac99`): one fix for each row.
- **Done** (engine `2c67ac99`): "clear site data and reload" never reloaded, and quitting twice during "Leave site?"
  could hang.

**Structural fixes**

- **Done** (`27d8f7a`): the check in each row.
- **Done** (engine `2c67ac99`): toasts and tab dialogs are fixed where all callers meet (`toast_controller.cc`,
  `tab_dialog_manager.cc`).

## 2026-12-16: page menu links went to the wrong place

**Severity:** SEV-2.

"Open Link in New Window" and "Open Link in Incognito Window" opened a raw Chrome window, "Open Link in Split View"
opened a background tab, and "Open Link in Little Arc" was missing. "Open in Reading Mode" and "Create QR Code" did
nothing.

**Detection:** comparing every menu with Arc's engine, on 2026-12-16. Not in a release. **Why our checks missed it:**
the Split View check looked at the pressed item and for a Chrome window, not for the page.

**Impact (a guess):** anyone who opens a link from a page's menu. Based on the comparison. **Workaround:** not recorded.

**5 whys**

1. Why a Chrome window? Chromium opened the link itself.
2. Why did Arc not open it? Our engine only asked Arc about links clicked in the page, and left out the page's menu.
3. Why was the menu left out? A comment in our code said Arc's menus choose the destination themselves. That was a
   guess. A recording of Arc's engine shows it asks Arc for each of these items, with Arc's own numbers.
4. Why didn't the test catch Split View? It checked that the item was pressed and that no Chrome window appeared. It
   didn't look for the page.
5. Why were useless and missing items not noticed? Nobody had compared the two menus.

**Immediate fixes**

- **Done** (engine `2c67ac99`): menu links ask Arc first (`arc_link_opening.mm`). An incognito link that Arc doesn't
  take opens nothing, so it can't land in a normal window. A page that Chromium moves to another profile is never
  given to the page that asked for it.

**Structural fixes**

- **Done** (`27d8f7a`): "context menus" compares each menu with the one Arc's engine shows, and looks for the linked
  page on screen in the right kind of window.

The print dialog was listed here as floating. That was wrong: it is attached over its own tab. A check now requires it.

## 2026-12-16: windows and tabs changed by extensions

**Severity:** SEV-2.

A window an extension opened was a raw Chrome window. After we let Arc draw it, closing it from the extension quit the
browser, a moved tab didn't show up, and switching tabs from an extension left the old page on screen.

**Detection:** who found it isn't recorded; reviewed on 2026-12-16. Not in a release. **Why our checks missed it:**
the extension checks made each call and only looked for a crash or a Chrome window.

**Impact (a guess):** people whose extensions open windows, or move or select tabs. Based on the tests.
**Workaround:** not recorded.

**5 whys**

1. Why did it quit? A page closed, Arc answered by opening a new one, and Chromium stops if a window's tabs change while
   they are already changing.
2. Why did switching or moving a tab not show? Chromium changed its tabs and nobody told Arc, which decides what is on
   screen.
3. Why? We had only connected the direction from Arc to Chromium, plus links and pages that Chromium opens.
4. Why did we miss it? The extension checks made each call and only looked for a crash or a Chrome window.
5. Why was that accepted? Extensions were seen as Chromium's own area, so nobody listed which calls change what Arc shows.

**Immediate fixes**

- **Done** (engine `2c67ac99`): `arc_link_opening.mm`, `arc_browser.mm`, `arc_web_contents.mm` and `windows_api.cc`.
  Arc hears about a moved or closed page after the tab strip has finished changing.

**Structural fixes**

- **Done** (`27d8f7a`): "extensions" looks for the right page on screen after each window and tab call, including a
  window's only tab. The private window case has no check: a test extension has no access to private windows, so it
  isn't told when one closes.

Arc's own engine is no guide for windows: it quits on every `chrome.windows.create`. For tabs it is, and we copied a
recording of it.

A review of the fix then found two more crashes before anyone met them: moving the only tab out of a window, and opening
a private window right after the last one closed. It also found a page that got lost when moved out of a pop-up.

## 2026-12-16: no window when clicking the Dock icon, then a crash (02:04)

**Severity:** SEV-2.

**Detection:** a crash of the everyday ArcMod on 2026-12-16 at 02:04. The crash wasn't in a release. The click that
does nothing was in v0.1.0 too. **Why our checks missed it:** every test kept a window open.

**Impact (a guess):** anyone who closes the last window and clicks the Dock icon: no window opens, or ArcMod quits.
Based on one crash and the code. **Workaround:** not recorded.

**5 whys**

1. Why did it quit? Arc's app asked for its profile and got none, and treats that as fatal.
2. Why was there none? Chromium had unloaded the profile after the last window closed.
3. Why? `DestroyProfileOnBrowserClose` is on by default in Chromium 159. Arc keeps running with no windows.
4. Why did we miss it? Every test kept a window open, and the update from 148 to 159 was checked with those tests.
5. Why wasn't that gap known? No one listed what Arc does that Chrome doesn't.

**Immediate fixes**

- **Done** (engine `188a6b8b`): `DestroyProfileOnBrowserClose` is off.
- **Done** (`306d3fb`): ArcMod opens a window when Arc doesn't.

**Structural fixes**

- **Done** (`27d8f7a`): check "close the last window, then click the Dock icon".
- **Done** (engine `2c67ac99`): the app is told when a profile goes away. The incognito crash above was the same
  mistake in a second place: we had fixed the switch, not that rule.
- **Running** (branch `entry-points`): a list of every way into the app. This review covered the click and not the
  Dock's menu; see 2026-12-22.

## 2026-12-16: Google accounts signed out at every restart

**Severity:** SEV-2.

**Detection:** who and when isn't recorded; reviewed on 2026-12-16. Not in a release. **Why our checks missed it:** it
needs a signed-in profile and a restart, and test profiles are never signed in.

**Impact (a guess):** anyone signed in to a Google site, at every restart. Based on a made-up Google server that
counted the logouts. **Workaround:** signing in again.

**5 whys**

1. Why? Chromium's account check at launch logged out every Google account on the web.
2. Why did it run? Chromium thought browser sign-in was configured, and no account was signed in to the browser.
3. Why? Arc's app sets Google API client variables, which Chromium reads as "this is a build with sign-in".
4. Why did we miss it? It needs a signed-in profile and a restart. Our test profiles are never signed in.
5. Why was there no test? "Never put real sessions in test builds" was read as "sign-in can't be tested".

**Immediate fixes**

- **Done** (engine `7e67bb58`): no account check in Arc's app.

**Structural fixes**

- **Done** (`27d8f7a`): `tools/test-google-signin.ts` uses made-up cookies and a local server. It runs first in `bun
  run test:live`.

## 2026-12-16: links did nothing, Peek didn't open, pop-ups opened in Chrome windows

**Severity:** SEV-2.

**Detection:** who and when isn't recorded; reviewed on 2026-12-16. Not in a release. **Why our checks missed it:**
they clicked links that stay in the same tab.

**Impact (a guess):** anyone who clicks a link that opens somewhere else, such as from a pinned tab. Based on the
code. **Workaround:** not recorded.

**5 whys**

1. Why did a click do nothing? The engine asked Arc where to open the page, Arc answered, and the engine cancelled the
   click without opening anything.
2. Why? We took every answer except "here" to mean "Arc will do it". Arc expects the engine to open the page.
3. Why did we believe that? The interface was recovered from method names and types, not from a recording of a click.
4. Why did we miss it? Tests clicked links that stay in the same tab.
5. Why only those? Most links are like that, and nobody tried a pinned tab, where Arc's behavior differs most.

**Immediate fixes**

- **Done** (engine `188a6b8b`): recorded Arc's own engine and copied it.

**Structural fixes**

- **Done** (`27d8f7a`): "links, windows and video" looks for the new page's color on screen.

## 2026-12-16: full-screen video refused

**Severity:** SEV-2.

**Detection:** who and when isn't recorded; reviewed on 2026-12-16. Not in a release. **Why our checks missed it:**
the test tried a tab that had just opened, where it works, and asked the page, not the window.

**Impact (a guess):** anyone who opens a video full screen after switching tabs. Based on the code. **Workaround:** a
tab that has just been opened.

**5 whys**

1. Why? Chromium refuses full screen for a page without focus.
2. Why no focus? Chromium's own page view turns focus down, so Arc never focused a page it showed.
3. Why? Arc's engine puts its own view around the page to take the keyboard, and ours didn't have one.
4. Why did we miss it? The test tried one tab that had just opened, where it works, and not a switch between tabs.
5. Why wasn't the window checked? It asked the page, which can think it is full screen while the window isn't.

**Immediate fixes**

- **Done** (engine `188a6b8b`): the host view passes focus on.

**Structural fixes**

- **Done** (`27d8f7a`): "full-screen video" needs the window to be full screen and filled with the video.

## 2026-12-16: picture in picture was blank

**Severity:** SEV-2.

**Detection:** who and when isn't recorded; reviewed on 2026-12-16. Not in a release. **Why our checks missed it:**
the test read `document.pictureInPictureElement`, which was correct. No test could see a window's contents.

**Impact (a guess):** anyone who uses picture in picture. Based on the code. **Workaround:** not recorded.

**5 whys**

1. Why? The video was drawn outside the visible part of the window.
2. Why? Arc makes the video view larger than its window, then scales the picture down from the bottom-left corner.
   Our layer scaled from its center, in a view that was upside down by comparison.
3. Why? We built the view from its method names. How Arc positions it was only visible in Arc's code and on screen.
4. Why did we miss it? The test read `document.pictureInPictureElement`, which was correct.
5. Why? No test could see a window's contents.

**Immediate fixes**

- **Done** (engine `188a6b8b`): the same kind of layer and view as Arc's engine.

**Structural fixes**

- **Done** (`27d8f7a`): "picture in picture" needs a window filled with the video.

## 2026-12-16: ⌘O in Little Arc lost the page

**Severity:** SEV-2.

**Detection:** who and when isn't recorded; reviewed on 2026-12-16. Not in a release. **Why our checks missed it:**
the Little Arc test never opened the app, and its "inconclusive" didn't count as a failure.

**Impact (a guess):** anyone who moves a page from Little Arc to a normal window: the page is lost. Based on the code.
**Workaround:** not recorded.

**5 whys**

1. Why? Arc moved the page to a normal window, and the engine left it behind.
2. Why? Chromium doesn't move a tab between a pop-up and a normal window.
3. Why wasn't that handled? The method only covered windows of the same type.
4. Why did we miss it? The Little Arc test never opened the app and recorded "inconclusive".
5. Why did that pass? "Inconclusive" wasn't a failure.

**Immediate fixes**

- **Done** (engine `188a6b8b`): move the page, not the tab.

**Structural fixes**

- **Done** (`27d8f7a`): check "Little Arc, then move the page to the sidebar".
- **Done** (`27d8f7a`): there is no "inconclusive" result any more.

## 2026-12-16: crashed pages stayed blank

**Severity:** SEV-2.

**Detection:** who and when isn't recorded; reviewed on 2026-12-16. Not in a release. **Why our checks missed it:**
they only tested that the browser survives a page crash.

**Impact (a guess):** anyone whose page crashes: it stays blank, with no message. Based on the code. **Workaround:**
not recorded.

**5 whys**

1. Why? Arc draws its own "this page crashed" screen, and it never did.
2. Why? The engine never told Arc that a page's process had died, or that it was back.
3. Why? Arc's two methods for it were on our list of methods, as stubs that only write to a log.
4. Why did we miss it? We only tested that the browser survives a page crash.
5. Why did stubs stay? Nothing listed which stubs a person can notice.

**Immediate fixes**

- **Done** (engine `188a6b8b`): the engine tells Arc when a page's process has died and when it's back.

**Structural fixes**

- **Done** (`27d8f7a`): check "a crashed page comes back after a reload".
- **Planned**, with no owner: a list of the engine's stubs that a person can notice. The review named the gap and
  recorded no fix for it.

## 2026-12-16: moving over from Arc

**Severity:** SEV-2.

| Problem | Why it got through |
|---|---|
| Folders, names and links missing | The importer had been tried on a small profile, not on real sidebar data |
| Logins couldn't be read | Chromium 159 encrypts with an extra key tied to the profile folder. We updated Chromium without opening an existing profile |
| Data went to the wrong profile folder | The folder name was assumed |

**Detection:** who and when isn't recorded; reviewed on 2026-12-16. Which releases had it isn't recorded: ArcMod could
import from a terminal before v0.1.0. **Why our checks missed it:** the "Why it got through" column.

**Impact (a guess):** people who import their Arc data. Based on the importer's code. **Workaround:** not recorded.

**5 whys**

Not recorded one by one; the table has one reason for each.

**Immediate fixes**

- **Done**, commits not recorded one by one; the import window came with `634ea15`.

**Structural fixes**

- **Done** (`38baf29` and later): `tools/import-arc-data.test.ts` covers folders, spaces, titles and the profile
  folder's name.
- **Planned:** open an older profile in each Chromium update. The everyday and release builds already refuse an engine
  that can't read a profile Arc's engine wrote (`306d3fb`).

## 2026-12-16: passkeys didn't work

**Severity:** SEV-2.

**Detection:** who and when isn't recorded; reviewed on 2026-12-16. Which releases had it isn't recorded. **Why our
checks missed it:** we called the feature done when the bridge worked on our test setup.

**Impact (a guess):** people who use passkeys and haven't loaded the two helper extensions. Based on how it's set up.
**Workaround:** Chrome as a helper, with the two extensions loaded by hand ([passkeys](passkeys.md)).

**5 whys**

Not recorded.

**Immediate fixes**

- **Done** (`424255a`): the passkeys extension shows "!" and the reason when Chrome can't answer
  (`passkeys/arcmod/worker.ts`).

**Structural fixes**

- **Done** (`424255a`): `passkeys/worker.test.ts`.

## 2026-12-16: scrolling slower than in Arc

**Severity:** SEV-2.

**Detection:** who and when isn't recorded; seen on one busy site and reviewed on 2026-12-16. Not in a release. **Why
our checks missed it:** not recorded. The build without optimizations was in the notes, and not in what we said about
the build.

**Impact (a guess):** anyone on that build, on heavy pages. Based on one site. **Workaround:** not recorded.

**5 whys**

1. Why? The engine was built without Chromium's release optimizations (profile guided and link time).
2. Why? They need hours of build time and more memory than we gave the build.
3. Why wasn't that said? It was in the notes, and not in what we said about the build.

**Immediate fixes**

- **Done**, commit not recorded: the everyday ArcMod gets the optimized engine.

**Structural fixes**

- **Done**, commit not recorded: the scroll benchmark is run against Arc's engine.
