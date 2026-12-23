# Copy Link Address quit ArcMod

**SEV-2** · Found 2026-12-16 · Never in a release · Fixed before v0.2.0

Choosing **Copy Link Address** from a page's menu quit ArcMod. By the code, Copy Image, Copy Video Frame, and Translate would have too.

## Detection

**The maintainer reported it,** after two crashes within a minute.

Our menu test only pressed Reload, on an empty page.

## Who is affected

**The maintainer only,** because it was never in a release. It would have hit many people: you only have to right-click a link and copy its address.

## Five whys

1. **Why did it quit?** Chrome shows a small "Link copied" message. It found no window to show it in, and stopped the app.
2. **Why was there no window?** The message belongs to Chrome's toolbar, which Arc doesn't have.
3. **Why did it try?** Nothing told that code that it runs inside Arc.
4. **Why did our test miss it?** The menu test only pressed Reload, on an empty page.
5. **Why did we accept that?** We counted a feature as tested once a test had its name.

## Immediate fixes

- **Done:** Chrome's small messages are off inside Arc. About 50 places could have shown one.

## Structural fixes

- **Done:** a test presses every item in the menus of links, images, videos, text, and pages.
- **Done:** a whole class of Chromium checks now write a crash report and carry on, where they used to quit the app.

## Details

**Commits:** engine `2c67ac99`; app `27d8f7a`. The check was `CHECK_IS_TEST()`.
