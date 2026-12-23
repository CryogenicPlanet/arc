# Links and shortcuts stopped working in a favorite

**SEV-2** · Found 2026-12-22 · In v0.2.0 to v0.2.3 · Fixed in v0.2.4

In one favorite, links to other sites did nothing. Neither did New Tab in the page's menu, ⌘C, ⌘F, or a video's full-screen button. There was no error. The menu bar and every other tab still worked.

We treated it as a SEV-1 at first, because links had stopped working and nobody knew why. We lowered it once we found the cause: it needs a split view opened from a favorite or pinned tab, it affects only that tab, and nothing is lost.

## Detection

**The maintainer reported it,** on 2026-12-22 at 00:39, with a recording.

**Why not sooner:** it had been out for two days, since v0.2.0. Our split view test started from a normal tab and only looked at the new page.

**Finding the cause took 1 hour 37 minutes,** for four reasons:

1. **We chased suspects before sorting symptoms.** The list of what worked and what didn't came an hour in, from the person using it. It gave the answer in 15 minutes.
2. **Our own test triggered the bug, and passed.** It looked at the page that opened, not the tab it came from.
3. **ArcMod couldn't say what was wrong.** Its errors went nowhere.
4. **The test Mac was busy** with an engine build.

## Who is affected

**Few people.** You need all of this:

1. Start in a favorite or pinned tab.
2. Choose **Open Link in Split View**.
3. Go to another tab, then come back.

Only that tab breaks. Normal tabs are fine.

**Workaround:** use a normal tab for that site.

## Five whys

1. **Why did links do nothing?** Chromium sends links, shortcuts, and full screen to the page's window. This page had no window.
2. **Why didn't it have one?** When you open a split view from a favorite, Arc asks the engine for a copy of the page. Our copy was never put in a window.
3. **Why not?** Arc expects the engine to do that, and never asks for it.
4. **Why did we get that wrong?** We wrote it in October, in a batch of more than 100 methods. "Who owns the copy?" was an open question in our notes, and no recording of Arc's engine showed the answer.
5. **Why did nothing notice?** Nothing checked that a page on screen has a window.

## Immediate fixes

- **Done, v0.2.4:** the copy joins its page's window, as in Arc's engine.

## Structural fixes

### Stop it from happening

- **Done, v0.2.4:** an incognito page is never added to an ordinary window. We found that gap on the way.
- **Planned:** tests for the other ways Arc asks for a copy.

### Notice it sooner

- **Done:** after every group of tests, we check that each page on screen belongs to a window.
- **Done:** we also test the tab a link was opened *from*, starting in favorites and pinned tabs.

### Find the cause faster

- **Done, v0.2.4:** ArcMod writes a line to its log when a page has lost its window.
- **Done:** our guide for incidents now starts with two lists: what works, and what doesn't.
- **Running:** a problem recorder for the maintainer's own build, which can say where a click got lost.

Nothing is planned for the busy test Mac.

### Do less harm

- **Done, v0.2.4:** a page on screen that loses its window gets one back within a third of a second.

## Details

**Commits:** engine `7bd89a8f` to `71c5cb72`; app `89d5605`. The method is `-[ArcWebContents clone]`.

**Not proven:** that this is exactly how the maintainer's tab broke. They "possibly" used split view on it.

**Every idea we looked at**

| Idea | Why we considered it | What ruled it out |
|---|---|---|
| The link or the network | One link failed while others seemed to work | Every address answered |
| Tidy Tabs | Its groups were saved seconds after a failed click | It ran afterwards |
| Peek | Favorites open links in Peek, which had broken before | New Tab, ⌘C, and full screen don't use Peek |
| Sleep, or a long time running | The app had run for 26 hours | We couldn't reproduce it |
| Arc thinks the page isn't on screen | Arc ignores links from such pages | ⌘C and full screen don't check that |
| Keys going to a hidden page | ⌘C and ⌘F both failed | Links failed too |
| **The page has no window** | Everything that failed goes through the window | **Correct** |
| A page refused by a closing window | It leaves the same state | ⌘F worked in a new tab. A real weakness, but not the cause |
| **Split view's copy** | The last way left for Arc to get a page | **Reproduced** |

**Timeline, 2026-12-22**

| Time | What |
|---|---|
| 00:39 | Reported, with a recording |
| 00:45 | We blame Tidy Tabs, then Peek |
| 01:15 | Our first test triggers the bug, and passes |
| 01:39 | The list of what works and what doesn't comes in |
| 01:56 | We recreate the broken state by force |
| 02:16 | We find the real trigger |
