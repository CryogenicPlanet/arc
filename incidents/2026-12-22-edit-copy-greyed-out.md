# Edit > Copy was greyed out in Developer Tools

**SEV-3** · Found 2026-12-22 · In every version up to v0.2.3 · Fixed in v0.2.4

**Edit > Copy** was greyed out in two places: Developer Tools in their own window, and questions with a text field. It always worked in normal windows and in Little Arc.

## Detection

**Our own review.** We read Arc's code for a list of every way into the app. Nobody had reported it.

Our tests only used Copy in normal windows.

## Who is affected

**Few people.** You have to use **Edit > Copy**, or probably ⌘C, in Developer Tools in their own window, or in a question with a text field.

**Workaround:** Copy in the page's own menu.

## Five whys

1. **Why was it off?** Arc has its own Copy command, and turns it off when there's no account.
2. **Why didn't ArcMod allow it?** It wasn't on our list of allowed commands.
3. **Why not?** We had fixed Copy for normal windows in October, and nobody asked which other windows use it.
4. **Why did no test find it?** Every Copy test used a normal window.
5. **Why wasn't it caught with [the Dock menu](2026-12-22-dock-menu-new-window-greyed-out.md)?** The new test did list it. We wrote it off as harmless without checking.

## Immediate fixes

- **Done, v0.2.4:** Copy works in both.

## Structural fixes

- **Done:** a test uses Edit > Copy in a normal window, Developer Tools, a question, and Little Arc.
- **Done:** the test for refused commands no longer accepts this one.

## Details

**Commits:** app `b762a7d` and `c4f4941`. The command is `copyAction:` (`0x100231b14`).
