# Edit > Copy was greyed out in Developer Tools

**SEV-3** · Found 2026-12-22 · In every version up to v0.2.3 · Fixed in v0.2.4

**Edit > Copy** was greyed out in two places: Developer Tools in their own window, and questions with a text field. It always worked in normal windows and in Little Arc.

## Who it affected

Anyone who copied in one of those two windows, probably with ⌘C too. That's a guess from the code and tests. Nobody reported it.

**Workaround:** Copy in the page's own menu.

## How we found it

By reading Arc's code for a list of every way into the app. Our tests only used Copy in normal windows.

## Why it happened

1. **Why was it off?** Arc has its own Copy command, and turns it off when there's no account.
2. **Why didn't ArcMod allow it?** It wasn't on our list of allowed commands.
3. **Why not?** We had fixed Copy for normal windows in October, and nobody asked which other windows use it.
4. **Why did no test find it?** Every Copy test used a normal window.
5. **Why wasn't it caught with [the Dock menu](2026-12-22-dock-menu-new-window-greyed-out.md)?** The new test did list it. We wrote it off as harmless without checking.

## What we fixed

**Right away**

- **Done, v0.2.4:** Copy works in both.

**So it can't come back**

- **Done:** a test uses Edit > Copy in a normal window, Developer Tools, a question, and Little Arc.
- **Done:** the test for refused commands no longer accepts this one.

## Details

**Commits:** app `b762a7d` and `c4f4941`. The command is `copyAction:` (`0x100231b14`).
