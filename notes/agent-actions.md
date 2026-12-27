# ArcMod's own actions for agents

An agent the user allowed can use ArcMod itself: windows, Spaces, the sidebar and tabs. The engine carries `ArcMod.call` and `ArcMod.changed` and checks who
is calling; `mods/local/BrowserActions.m` has the actions, and `mods/local/ArcSidebar.m` the parts of Arc 1.168.0 they need.

Measured on 2026-12-25 and 26 in validation builds with made-up tabs. Most of it with engine 20edddd4 or next-5, which don't have the `ArcMod` domain, so the test's probe stood in for its methods.
At the end also over a real connection: a trial build with that domain and the `arcmod action` command, and the question answered with Allow.

## From a sidebar item to its page

Arc's objects for AppleScript (`-[NSApp.delegate appleScriptWindows]`) give windows, Spaces and tabs with the sidebar's IDs, but no pages. Arc's `execute javascript` command
does find the page, in the same call: it reads `evaluatedReceivers` and `evaluatedArguments`, sends a store action, and ends in
`-[ArcWebContents executeJavascript:reason:completion:]`. `ArcModPageOf` gives it a script with a random mark and catches it there, before it runs.

- Right page for: on screen, in the background, pinned, in a folder, favorite, both panes of a split view, incognito, and one tab in two windows (a page each).
- A tab that isn't loaded gives nothing and stays that way.
- No script ran, and the pages saw no event, DOM change, error or new global.
- `tab.list` says whether its window is incognito, from the same property as `window.list`. Without a window it lists the front one, which can be an incognito one.
- About a millisecond a tab. All of 306 tabs at once held the main thread for 268 ms, so `tab.list` does 25 a turn.
- Neither ArcMod's "Let apps run JavaScript in tabs" nor `isJavaScriptFromAppleEventsAllowed` is asked on this path.

**Arc's tab and Space objects have an unowned reference to their window's object.** `swift_unknownObjectUnownedLoadStrong` aborts the browser if that one is gone. It happened twice, in
`tab.load` and `tab.move`. `Keep` in `BrowserActions.m` ties them together, and the unit test's stand-ins fail in the same way.

## What Arc's methods do

| Method | Finding |
|---|---|
| `-[AppleScriptTabWrapper select:]` | At once; the page comes up in a later turn. Two in one turn, there and back, load a tab without drawing it. The page on the screen gets `blur`, `visibilitychange` four times and `focus` |
| `reload:`, `stopLoading:`, `goForward:`, `setURL:` | Don't load a tab that isn't loaded |
| `-[AppleScriptTabWrapper close:]` | Takes a pinned tab or a favorite **out of the sidebar**. `tab.close` refuses those |
| `-[AppleScriptSpaceWrapper focus:]` | Works between two Spaces, both ways |
| `toggleArcSidebar:` | Hidden, `Arc.SidebarView` sits in an `Arc.FloatingSidebarBackgroundView` left of the window; it's never `hidden` |
| `toggleSelectedItemsPinned:` | Works on the tab just selected in the same turn. Also takes a tab out of a folder |
| `separateTabFromSplitView:` | Works on the pane with the focus |
| `maximizeCurrentSplitViewPane:` | 516 + 516 becomes 812 + 220; a second time changes nothing. Not used |

These go to the window's controller. Sent to the window itself, most raise "unrecognized selector".

## Arc's menu for an item, without a click

`SidebarMenuControllerMac` (0x1001835bc, the second entry of the table at 0x104172180) takes an item's ID and returns the finished `NSMenu`. `Arc.SidebarView` has it in `menuProvider`. The
items work without showing the menu, as long as the menu is kept. Used for "Move to" and "Open in Split View". There is no Pin in it, only "Remove Pin" for a pinned tab, which isn't used.

If the item is one of several selected ones, the menu is for all of them, and `toggleSelectedItemsPinned:` works on all of them too. So the actions refuse then.

## Split views

A pane's parent in the sidebar is the split view, which has an item and a menu of its own: "Separate All Tabs", then a submenu for each tab, in the sidebar's order, with "Separate from Split View".

- Arc shortens a long title there ("Page a-very-long-name-that-no-…"), and two tabs can have the same title. So `tab.unsplit` goes by the place, and refuses if a title doesn't fit its place.
- "Open in Split View" for a pinned tab or a favorite moves it to Today or copies it, and a tab of another Space moves over. `tab.split` only takes two Today tabs of one Space.
  Two pinned tabs weren't tried; it refuses those too.
- Pin and unpin on a pane also change its partner. "Move to" on a pane moves only that one. If it was one of two, the other stays behind in a split view of one tab, also after a restart. ArcMod refuses all three.

## The command bar

`CommandBar.CommandBarView` is always in the window, and hidden while the bar is closed. Arc opens the bar by itself in a window that shows no tab. What closes an open one:

| Closes it | Leaves it open |
|---|---|
| selecting a tab or a Space, building an item's menu, closing the tab shown | closing another tab, the lists, the sidebar, a new window, the settings |

In a second window with a text typed in its bar, only closing the tab **that window** shows closes the bar, since the windows share a sidebar. Moving, pinning, unpinning, splitting, unsplitting,
loading and showing tabs or Spaces in the first window leaves it open, also if both show the same tab. So `tab.close` asks every window that shows the tab, and the others ask only their own.

"Move to" for the tab a window shows takes the window to the other Space, both from Arc's menu alone and through `tab.move`.

## Another profile

"Move to" with a Space of another profile brings up Arc's own question and waits for the user. `ArcModProfileOf` reads `SpaceModel.profile`, so ArcMod refuses before that.

## How long the browser waits

Longest wait on the main thread with 300 tabs. Arc rebuilds the menu each time, as it does for a right click.

| | ms |
|---|---|
| Arc alone: a tab's menu | 52 to 70 |
| Arc alone: a split view's menu | 107 to 124 |
| Arc alone: showing another tab | 115 to 126 |
| Arc alone: "Open in Split View" | 130 to 132 |
| `tab.split` | 141 |
| `tab.unsplit` | 132 to 136 |
| `tab.unsplit` on a tab that isn't in a split view | 6 |

So the limit is on ArcMod's own share: less than 50 ms on top of what Arc needs for the same step.

## What plays in the tab shown

`tab.load`, `tab.pin` and `tab.unpin` select another tab and come back in the same turn. Nothing is drawn, but Arc brings up what it shows when the user leaves a tab that plays with sound, and doesn't take
it away again: a picture-in-picture window for a video from a file, its player at the bottom of the sidebar for a live stream or audio. Nothing comes up for paused media. Muted media
bring up nothing either, except a live stream that has a sound track: it brings up the player.

Coming back later instead (pictures of the window, about 100 a second):

| Back after | Other page drawn | Audio | Video from a file | Live stream |
|---|---|---|---|---|
| the same turn | no | stays | stays | stays |
| 1 turn | yes | stays | stays | stays |
| 3 turns | 130 to 170 ms | gone | gone | gone |
| 30 ms | yes | stays | stays | stays |
| 100 ms | yes | gone | stays | gone |

No way was found to load a tab without selecting it. So these three refuse while a tab on the screen, or the other pane of its split view, plays with sound. `ArcModPagePlays` asks the page's media session for
its players that can make sound. That leaves out muted files and muted streams without sound, but has a muted stream that has a sound track. If there are any, the engine's `arcmodMediaIsPlaying` on `ArcWebContents` says
whether one plays. An engine without it only has a playback rate, and 0 counts as paused there. It has none for a live stream or for several players at once, so ArcMod takes those as playing.

What Arc brings up when the user leaves such a tab, and what ArcMod does, agree in these cases (engine 2726d590):

| In the tab shown | Arc brings up | `tab.load` |
|---|---|---|
| a stream or a file that began muted and was unmuted | player, picture in picture | refused |
| a file muted after it began | player | refused |
| a sounding stream beside a muted one, a silent picture or a paused file | player or picture in picture | refused |
| two sounding streams | player | refused |
| a muted stream that has a sound track | player | refused |
| a stream with sound only, or Web Audio | nothing | loads |
| a muted file, a muted stream without sound, a paused file or stream | nothing | loads |
| a video that waits for more data | player | refused (loads with an engine without `arcmodMediaIsPlaying`) |

## The saved sidebar

Pin, unpin, unpin from a folder, move to a Space, move a pinned tab, split and unsplit: after each one ArcMod quit by itself, `StorableSidebar.json` had every item in exactly one place, and after a
restart every tab had the same place and Space.

## Exceptions

Chromium runs the main thread's later turns, so an Objective-C exception there ends the browser. The engine catches those of the turn it calls an action in; `Guarded` catches those of every later turn, also
objects that aren't an `NSException`, and answers with an error. `Visit` and `tab.split` go back to the user's tab even then.

A window the user closes during an action stays in Arc's list until the action lets go of it, at most 4 seconds. The action answers with an error.

## Events

Arc posts no notification for a Space, tab or sidebar change. While a connection wants events, ArcMod compares what the windows show twice a second; reading it takes about 0.2 ms.
