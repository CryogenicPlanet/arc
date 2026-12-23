# Zoom and Slack links worked only once

**SEV-2** · Found 2026-12-22 · In v0.2.0 to v0.2.5 · Fixed in the next version

The first link that opened another app, such as Zoom or Slack, worked. After that, every such link in every tab did nothing until you restarted ArcMod. Nothing told you why.

"Always open" didn't help, and neither did pressing Cancel the first time.

## Detection

**Automated test.** A test for Claude's tabs clicked the same link three times, on our engine and on Arc's. Only the first click worked on ours. Nobody had reported it.

**Why not sooner:** it had been out for two days, since v0.2.0, and in our engine for two months. Our older tests never clicked a link to another app.

**Finding the cause took a few minutes.** Clicking three times on both engines showed that only ours stopped asking.

## Who is affected

**Probably most people who join meetings from the browser.** You only have to open a second Zoom, Slack, or Figma link without restarting ArcMod in between. It looks like the site's fault, so people may not have told us.

**Workaround:** restart ArcMod.

## Five whys

1. **Why did the second click do nothing?** Chromium lets a page ask to open an app once, and then not again until you click or type. Our engine told Arc that this one time was used up.
2. **Why was it still used up after a click?** We kept our own note of it, and nothing ever cleared it. Arc's engine uses Chromium's note, which every click clears.
3. **Why did we keep our own?** Our description of Arc's engine said it reads one shared value. It didn't say which value, or that something else clears it.
4. **Why did nobody ask?** The code did what the description said, and the first call gave the right answer.
5. **Why did it stay hidden for two months?** The first link after each start works, so nobody suspected a count since the start.

## Immediate fixes

- **Done, in the next version:** every click asks again, as in Arc.
- **Done, in the next version:** links inside frames, forms, and redirects now show Arc's question. Before, Chrome's own question could stay hidden behind another tab.
- **Done, in the next version:** the old bug also happened to stop pages in Claude's tabs from asking you over and over. Those pages now can't open other apps, unless you've just clicked in them yourself.

## Structural fixes

### Stop it from happening

- **Done:** tests that click three times in a row, with Open, Cancel, and "Always open", from links, frames, forms, redirects, and new tabs. They fail on v0.2.4 and pass with the fixes.
- **Done:** we looked at every other value in our engine that is set once and never set back. None of the others causes a problem you'd run into.
- **Planned:** when our notes mention a shared value, list everything that changes it before writing code.

### Notice it sooner

- **Done, in the next version:** the same tests are in the full run that every new engine has to pass.

### Do less harm

Nothing is planned. Saying when a link is ignored would be wrong most of the time: Arc also stays quiet on purpose when a page tries it by itself.

## Details

**Commits:** engine `e8a2f72a`, `cefe7147`, `d28c4735`, and `babc6cad`.

Keeping Claude's tabs from opening apps took three tries. The first missed links that open a new page. The second missed a tab that is the first page after a start. Tests for all of these pass on builds with every fix (engines `7dff7ff7` and `08dc524e`): 30 of 30. On v0.2.4, 28 of 30 fail.

We checked 213 yes/no values in the engine, and 38 of them only ever change one way. [The full list](../notes/engine-searches-2026-12-22.md#values-that-are-set-once) says what each one does. One other is worth knowing: if the on-device AI service fails to load, it can't be tried again until ArcMod restarts. We left that as it is.
