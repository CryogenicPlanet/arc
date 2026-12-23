# Live test runs

What the live tests (`tools/live/`) last covered. For what broke and why, see [incidents](../incidents/README.md).

## Full runs

| Date | Version | Engine | App changes | Passed | Failed |
|---|---|---|---|---|---|
| 2026-12-22 | v0.2.4 | `4C4C4447-5555-3144-A158-86B20768851E` | `b10b3ea1c67e2203` | 616 | 0 |
| 2026-12-16 | everyday app, 22:47 | `4C4C448C-5555-3144-A16A-428E631FC51D` | `4c57ecc74aa2a61a` | 449 | 0 |
| 2026-12-16 | everyday app, 18:52 | `4C4C44AF-5555-3144-A1D0-CC7EA26F508D` | not recorded | 443 | 0 |

The Google sign-in check passed too in the first two.

The v0.2.4 run before this one had 3 failures, because a test extension answered after the 6 s limit on a busy Mac. An engine without the fixes was just as late. The limit is 20 s now.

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
| Several files or links opened at once: you only see the last one | Until the One Little Arc fix. The others keep running where you can't see them, in every version so far: [what happened](../incidents/2026-12-22-little-arc-hidden-pages.md). The checks are "three files opened at once are all open" and "two links at once start ArcMod". With One Little Arc off, both pass |

## At each Chromium update

Search again for `BrowserView::GetBrowserViewForBrowser`, `BrowserElementsViews::From`, `SidePanelUI::From`, `GetActiveTab()->`, and `NotFatalUntil::M<new version>`. The last one turns warnings into crashes.

## Smaller things closed without an incident

- **A link starts ArcMod, and the tabs from before seem gone** (2026-12-23): they aren't. If macOS doesn't bring the windows
  back, only Little Arc opens. Arc's own engine does the same, and the sidebar is back in the next ordinary window. The
  check used to look for the tabs without opening one. macOS loses most links that start an app on the test Mac,
  so these checks are often "not tested". It isn't ArcMod: a bare app loses them too, signed with a certificate or not
  (14 of 18 and 16 of 18). macOS keeps a list of apps by process ID, and after a week without a restart that list still
  has old apps under IDs that are in use again. It then ignores the note that a link is coming. The system log says
  "Attempted to hint an app for which we already have an app" for each of the 9 lost links in a run of 10, and not for
  the one that arrived. Restarting that Mac should help; not tried.
- **A page in Safari's engine that outlived its profile** (2026-12-23): found by our own tests, never reported. Leave a
  Netflix or Spotify tab for another tab, come back, and delete its profile: the page went on running and playing sound
  with no window, until ArcMod quit. Closing the tab the ordinary way was never affected. Fixed in `c68d58f`. Not tested:
  closing such a tab during picture in picture, and a sign-in window with a video in full screen. We don't know what
  still holds the page, or whether v0.2.5 did the same. The profile's empty folder goes at the next launch.
- **Scrolling in incognito** (2026-12-17): reported, never reproduced. A long local page scrolled the same in both kinds of window. Real sites and a hand on a trackpad weren't tested.
- **Archive Tab after selecting a background tab** (2026-12-21): works, and has a check.
- **Agents followed your selected tab** (2026-12-21): Computer Use drives Arc's window, so it shares your selection. ArcMod's agent tools and Playwright address each page directly, and have a check.
- **Camera, microphone, and thumbnails** (2026-12-21): the engine reports the first camera and microphone states, and takes a tab's thumbnail when its window is covered, as Arc's does.
