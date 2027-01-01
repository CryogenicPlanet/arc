# Live test runs

What the live tests (`tools/live/`) last covered. For what broke and why, see [incidents](../incidents/README.md).

## Full runs

| Date | Version | Engine | App changes | Passed | Failed |
|---|---|---|---|---|---|
| 2027-01-01 | v0.4.1 | `4C4C4410-5555-3144-A1E7-754A2E404130` | `38df5b2c95ff04a3` | 1083, and 3 known problems | 0 |
| 2026-12-31 | v0.4.1, first run | `4C4C4410-5555-3144-A1E7-754A2E404130` | `38df5b2c95ff04a3` | 1084 | 2 |
| 2026-12-27 | v0.4.0 | `4C4C4447-5555-3144-A178-FFA927ECD29F` | `38df5b2c95ff04a3` | 1082, and 3 known problems | 0 |
| 2026-12-22 | v0.2.4 | `4C4C4447-5555-3144-A158-86B20768851E` | `b10b3ea1c67e2203` | 616 | 0 |
| 2026-12-16 | everyday app, 22:47 | `4C4C448C-5555-3144-A16A-428E631FC51D` | `4c57ecc74aa2a61a` | 449 | 0 |
| 2026-12-16 | everyday app, 18:52 | `4C4C44AF-5555-3144-A1D0-CC7EA26F508D` | not recorded | 443 | 0 |

The Google sign-in check passed too in the first five.

The first v0.4.1 run had 2 failures, and nobody knows why: "right-clicking everything with an incognito window in front" and "a tab goes to your incognito window only if asked for both". The three known problems, about ArcMod coming to the front, didn't show up in it either, so the focus probably behaved differently on that Mac. Both checks then passed in five runs on this engine, five on v0.4.0's, and the second full run. A check that fails now also says which app and windows were in front.

Before the v0.4.1 release, going back and then scrolling was checked on a test build with the published engine (`resources/engine-release.json`), three times, with a v0.4.0 test build that stayed frozen each time. It wasn't checked in the finished app: that one asks for the real Keychain, and macOS's question about it was in the way on the test Mac, so no page loaded. The disk image check only showed that the finished app opens, keeps running and quits. v0.4.0's disk image check had the same limit.

The v0.2.4 run before this one had 3 failures, because a test extension answered after the 6 s limit on a busy Mac. An engine without the fixes was just as late. The limit is 20 s now.

A complete run on 2026-12-27 (engine `4C4C4447-5555-3144-A178-FFA927ECD29F`, 1079 passed) had 3 failures, "the test extension didn't load". The check reloads its extension and sometimes attached to the old worker, which never answers, and with the 20 s limit there was no time left for the new one. In 249 reloads the new worker started every time. The check now gives up on a silent worker after 3 s.

## What they don't cover

- Bluetooth and serial ports, because macOS asks a person first.
- Hidden buttons on Chromium's own pages.
- Anything that needs a real account.
- An infobar that is already showing when an extension moves its tab.
- Reopening a private window from an extension right after the last one closed.

The tests need an unlocked Mac, because they look at the windows.

Arc's own engine quits in some of them: an extension's pop-up, private, or sign-in window, `chrome://app-settings`, and `chrome://tab-search.top-chrome`.

## Known, and left as it is

| What | Why |
|---|---|
| An extension's pop-up and web sign-in windows are drawn by Chrome | They have a size and no sidebar, which Arc's windows don't offer. Arc's engine quits when an extension opens one |
| Quitting with unsaved Developer Tools edits doesn't ask | Arc's engine doesn't ask either |
| When a tool answers a page's question straight over DevTools, the question stays open on the window | The page gets the answer, but ArcMod can't quit until someone closes the question. Arc's own engine and v0.2.5 do the same (2026-12-23). With the real buttons it closes and quitting works. Playwright through `tools/tab-proxy.ts` never brings these questions up |
| ArcMod comes to the front when an agent opens a pop-up from a tab that you left on screen before going to another app | Arc's own code does it for any new tab that the page on screen opens (2026-12-27). An agent's page behind your tab doesn't, and the pop-up stays the agent's |
| ArcMod comes to the front when a page asks something: an alert, or "leave this page?" | No agent is needed, and a background tab does it too. Arc shows the question as a sheet on its window, and macOS brings the app forward for a sheet (`-[NSWindow _beginWindowBlockingModalSessionForSheet:…]` calls `activateIgnoringOtherApps:`). Arc's own engine, v0.3.0 and the next version all do it (2026-12-27) |
| Back sometimes loads a page again, if the cursor was still in a text field when you left it | Chromium 159 drops a stored page whose text field still reports (`RenderWidgetHostImpl::TextInputStateChanged`), and Google's newest code does too (2026-12-27). It happened in 3 of 30 tries, and in none of 15 with the cursor out of the field. The text in the form was still there all 45 times. What only a page's script kept is gone |

## Failed once, cause not found

- **2026-12-27, engine `4C4C4447-5555-3144-A178-FFA927ECD29F`:** "a script for new pages doesn't run in an extension's frame" failed because the agent's script hadn't run on the ordinary page one second after it opened. It didn't happen again in 317 tries on the same build: 60 of that page alone, 157 of the failing check and the one before it (37 with the Mac busy), and 100 of the script's registration (20 of them slowed by 400 ms). The page is normally there after 50 ms. The check now waits for the page to load, and says what it found if the script is still missing.

## At each Chromium update

Search again for `BrowserView::GetBrowserViewForBrowser`, `BrowserElementsViews::From`, `SidePanelUI::From`, `GetActiveTab()->`, and `NotFatalUntil::M<new version>`. The last one turns warnings into crashes.

## Smaller things closed without an incident

- **A link starts ArcMod, and the tabs from before seem gone** (2026-12-23): they aren't. If macOS doesn't bring the windows
  back, only Little Arc opens. Arc's own engine does the same, and the sidebar is back in the next ordinary window. The
  check used to look for the tabs without opening one. macOS lost most links that start an app on the test Mac,
  so these checks were often "not tested". It wasn't ArcMod: a bare app lost them too, signed with a certificate or not
  (14 of 18 and 16 of 18). macOS keeps a list of apps by process ID, and after a week without a restart that list still
  has old apps under IDs that are in use again. It then ignores the note that a link is coming. The system log says
  "Attempted to hint an app for which we already have an app" for each of the 9 lost links in a run of 10, and not for
  the one that arrived. Restarting that Mac helped (2026-12-24): the bare app got 10 of 10 links, and none of
  the start checks was "not tested". Three days later 45 of 60 were lost again, each with that message, and none of the
  15 others had it. Karabiner on that Mac starts a helper every 1.4 seconds, which uses up the IDs. So the checks now
  start ArcMod again until its link arrives, for up to 15 minutes, but only after a start with that message in the log.
  If one is still "not tested", restart the Mac.
- **Scrolling in incognito** (2026-12-17): reported, never reproduced. A long local page scrolled the same in both kinds of window. Real sites and a hand on a trackpad weren't tested.
- **Archive Tab after selecting a background tab** (2026-12-21): works, and has a check.
- **Agents followed your selected tab** (2026-12-21): Computer Use drives Arc's window, so it shares your selection. ArcMod's agent tools and Playwright address each page directly, and have a check.
- **Camera, microphone, and thumbnails** (2026-12-21): the engine reports the first camera and microphone states, and takes a tab's thumbnail when its window is covered, as Arc's does.
