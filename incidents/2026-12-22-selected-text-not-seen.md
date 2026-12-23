# ArcMod didn't notice text you selected on a page

**SEV-3** · Found 2026-12-22 · In v0.2.0 to v0.2.5 · Fixed in the next version

With text selected on a page, **Edit > Copy URL as Quote** stayed greyed out. So did **Edit > Find > Use Selection to Find** when the find bar was open. In Arc, both turn on.

## Detection

**Our own review.** We compared every greyed-out menu item with Arc's engine, after an automated test found [Paste and Match Style](2026-12-22-paste-and-match-style-greyed-out.md). Nobody had reported it.

Our menu test accepted greyed-out items. We had even said that Copy URL as Quote worked, from reading the code. Nobody had pressed it.

## Who is affected

**Few people.** You have to select text and then use one of two less-known items in the Edit menu, or probably their shortcuts.

**Workaround:** for the search, copy the text and paste it into Find. There's none for Copy URL as Quote.

## Five whys

1. **Why were they off?** Arc turns them on only when the engine tells it which text is selected.
2. **Why didn't it know?** Our engine said "nothing selected" when a page was made, and never updated that.
3. **Why did nobody finish it?** It gave a valid answer, so nothing looked unfinished.
4. **Why did no test find it?** The menu test couldn't fail for a greyed-out item.
5. **Why did we think it worked?** We took "Arc has a rule for it" to mean "it works".

## Immediate fixes

- **Done, in the next version:** the engine tells Arc whenever your selection changes.

## Structural fixes

- **Done:** a test selects text with the mouse, presses both items, and checks the clipboard and the find bar.
- **Running:** a search for other values that are set once and never updated.

## Details

**Commits:** engine `307cf02a`; app `89469a6`. Arc reads `selectedText` (`0x100321514`, `0x10031ddfc`).
