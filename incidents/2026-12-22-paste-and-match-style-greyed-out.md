# Paste and Match Style was greyed out on web pages

**SEV-3** · Found 2026-12-22 · In v0.2.0 to v0.2.5 · Fixed in the next version

**Edit > Paste and Match Style** was greyed out while you were on a web page. In Arc it works. Ordinary Paste was fine.

## Who it affected

Anyone who uses this command on a web page, and probably its shortcut, ⇧⌘V. That's a guess from the code. Nobody reported it.

**Workaround:** right-click the text field and choose Paste and Match Style.

## How we found it

We changed the menu test so that it fails for a greyed-out item. This was the first thing it caught. Until then, it had passed when an item was greyed out and nothing happened.

## Why it happened

1. **Why was it off?** Arc's menu uses its own name for this command, and nothing in our engine answered to it.
2. **Why not?** Chromium calls it something else. Arc's engine answers to both names.
3. **Why did nobody notice the second name?** Our list covered the parts Arc added, not the Chromium parts Arc had changed.
4. **Why did no test find it?** The test recorded that it had asked for the item, not that the item was on.
5. **Why was it written like that?** Many items are rightly off on an ordinary page, and nobody had sorted out which.

## What we fixed

**Right away**

- **Done, in the next version:** the page answers to both names.

**So it can't come back**

- **Done:** the menu test fails for any greyed-out item that isn't on a list with a reason.
- **Done:** a test copies styled text, pastes it both ways, and checks the style.
- **Done:** we compared every command in Arc's menus with both engines. This was the only one missing.

## Details

**Commits:** engine `b63eb959`; app `89469a6`. Arc's name is `pasteAsPlainText:`, Chromium's is `pasteAndMatchStyle:`.

We compared all menus in nine situations with Arc's engine. Only three items wrongly differed: this one, and [the two for selected text](2026-12-22-selected-text-not-seen.md). Five items may need an Arc account, which we can't test: New Note, New Easel, Send to Dia, View Easels & Notes, and View Boosts.
