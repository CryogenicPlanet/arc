# Clicking the Dock icon did nothing, then crashed

**SEV-2** · Found 2026-12-16 · The click was in v0.1.0, the crash never in a release · Fixed in v0.2.0

If you closed the last window and clicked ArcMod in the Dock, no window opened. On our engine, it could also quit.

## How we found it

It crashed for the maintainer at 02:04. Every test kept a window open.

## Why it happened

1. **Why did it quit?** Arc asked for your profile and got nothing.
2. **Why?** Chromium had put the profile away when the last window closed.
3. **Why?** Newer versions of Chromium do that by default. Arc keeps running without windows.
4. **Why did our tests miss it?** They always had a window open, also when we checked the Chromium update.
5. **Why didn't we know about that gap?** Nobody had listed what Arc does that Chrome doesn't.

## What we fixed

- **Done, v0.2.0:** your profile stays loaded, and clicking the icon opens a window.
- **Done:** a test closes the last window and clicks the Dock icon.
- **Done:** Arc is told when a profile goes away.
- **Running:** a list of every way into ArcMod. This time we checked the click, and missed [the Dock menu](2026-12-22-dock-menu-new-window-greyed-out.md).

## Details

**Commits:** engine `188a6b8b` and `2c67ac99`; app `306d3fb` and `27d8f7a`. The Chromium feature is `DestroyProfileOnBrowserClose`.
