# Extensions that open or move tabs broke things

**SEV-2** · Found by 2026-12-16 · Never in a release · Fixed before v0.2.0

A window opened by an extension was a plain Chrome window. When an extension moved a tab, the tab didn't show up. When it switched tabs, the old page stayed on screen. After our first fix, closing such a window quit ArcMod.

## Detection

**Not recorded.** We only wrote down that we reviewed it on 2026-12-16.

Our tests made each call and looked for a crash or a Chrome window, not for the right page.

## Who is affected

**Few people, if any.** It was never in a release. You need an extension that opens windows, or that moves or switches tabs.

## Five whys

1. **Why did it quit?** Closing a page made Arc open a new one while Chromium was still changing the window's tabs.
2. **Why didn't a moved tab show?** Chromium changed its tabs, and nobody told Arc.
3. **Why not?** We had only connected one direction, from Arc to Chromium.
4. **Why did our tests miss it?** They made each call and looked for a crash or a Chrome window.
5. **Why was that all they checked?** We thought of extensions as Chromium's business, so nobody listed what they change in Arc.

## Immediate fixes

- **Done:** Arc hears about a moved or closed page once Chromium has finished.
- **Done:** a review of this fix found two more crashes and a lost page before anyone ran into them. Those are fixed too.

## Structural fixes

- **Done:** a test looks for the right page on screen after every such call.

## Details

**Commits:** engine `2c67ac99`; app `27d8f7a`. The private window case has no test, because a test extension can't see private windows. Arc's own engine quits whenever an extension opens a window.
