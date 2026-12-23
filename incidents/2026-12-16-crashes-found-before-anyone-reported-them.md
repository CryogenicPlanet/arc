# Eleven crashes we found before anyone reported them

**SEV-2** · Found 2026-12-16 · Never in a release · Fixed before v0.2.0

Each of these could quit ArcMod:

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

## Detection

**Our own review and automated tests.** After [the Copy Link Address crash](2026-12-16-copy-link-address-crash.md), we looked for more. Nobody had reported these.

## Who is affected

**Nobody that we know of.** They were never in a release. Some were easy to reach, such as opening a second incognito window or a site that only works over HTTP. Others were rare, such as a full disk.

## Five whys

We didn't write down five whys for each one at the time. Most share these:

1. **Why did they crash?** Chromium looked for a part of a Chrome window, and stopped when it wasn't there.
2. **Why wasn't it there?** Arc draws its own windows.
3. **Why hadn't we found these places?** We fixed crashes one at a time, and nobody had searched for the rest.
4. **Why did our tests miss them?** None took these steps. We had written off the side panel as unreachable without pressing the buttons that open it.

## Immediate fixes

- **Done:** all eleven.
- **Done:** "clear site data and reload" now reloads, and quitting twice during "Leave site?" no longer hangs.

## Structural fixes

- **Done:** the shared code for messages and dialogs is fixed in one place.
- **Done:** a test for each, except the Developer Tools one. ArcMod now quits without asking about those edits, and so does Arc.

## Details

**Commits:** engine `188a6b8b` and `2c67ac99`; app `27d8f7a`.
