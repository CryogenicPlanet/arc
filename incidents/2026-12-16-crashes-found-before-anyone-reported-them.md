# Eleven crashes we found before anyone reported them

**SEV-2** · Found 2026-12-16 · Never in a release · Fixed before v0.2.0

After [the Copy Link Address crash](2026-12-16-copy-link-address-crash.md), a review and new tests looked for more. Each of these could quit ArcMod:

| What you'd have done | Why it crashed |
|---|---|
| Open a second incognito window after closing the first | ArcMod used a profile that was already gone |
| Visit a site that only works over HTTP | The warning needs a Chrome window |
| Press Cancel or Delete in Clear Browsing Data | It talks to a part of Chrome's window |
| Use find, then have a tab open in the background | Arc has no Chrome find bar |
| Save a card, or get a leaked password warning | Same kind of dialog as the HTTP one |
| Open Chrome's own new tab page | Its footer and side panel don't exist |
| Use some extension features in a window with no tabs | Chrome windows always have a tab |
| Open a downloaded extension in a window with no tabs | Same |
| Press Cancel on "Leave site?" with unsaved Developer Tools edits | Only Chrome's app knows that command |
| Press a button in Chrome's appearance settings | It opens Chrome's side panel |
| Run out of disk space | The warning belongs to Chrome's toolbar |

## Why it happened

They share one cause: Chromium expects a Chrome window, and Arc draws its own. [More on that](README.md#what-keeps-causing-these).

## What we fixed

- **Done:** all eleven. The shared code for messages and dialogs is fixed in one place.
- **Done:** a test for each, except the Developer Tools one. ArcMod now quits without asking about those edits, and so does Arc.
- **Done:** "clear site data and reload" now reloads, and quitting twice during "Leave site?" no longer hangs.

## Details

**Commits:** engine `188a6b8b` and `2c67ac99`; app `27d8f7a`.
