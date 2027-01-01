# After you went back, a page scrolled but the window didn't show it

**SEV-2** · Found 2026-12-28 · In v0.2.0 to v0.4.0 · Fixed in the next version

After you went back or forward to a page, its picture could freeze. The page itself kept working: it scrolled and took clicks, but you couldn't see that.

## Detection

**GitHub issue.** [A user reported it](https://github.com/CryogenicPlanet/arc-engine/issues/5), with exact steps and a good guess at the cause.

**Why not sooner:** it had been out for 8 days, since the first release on Arc Engine. Our tests go back to pages, but none looked at the window afterwards. They asked the page, and the page was fine.

**Finding the cause took** little time once we looked, because the report named the right function. The first fix came three days after the report. It cured the freeze, but a review found that it let go of more than it had to. We replaced it before anyone got it.

## Who is affected

**Everyone** who goes back to a page that is still in memory, which is most pages.

**Workaround:** switch to another tab and back, or change the window's size.

## Five whys

1. **Why did the picture freeze?** The page was drawing in a new place, and the window still showed the old one.
2. **Why a new place?** Chromium gives a page one when it puts it in memory for Back. It tells the window about it when the page is shown again.
3. **Why wasn't the window told?** Chromium does that while it sets up drawing for the page again. We keep that set up while a page is hidden, as Arc's engine does, so there was nothing to set up.
4. **Why did we miss that?** We didn't look for what else relied on the step we skip. Switching tabs works without it, because a tab keeps its place.
5. **Why didn't a test notice?** No test looked at the window after Back. One look wouldn't have been enough either: a frozen picture looks right until the page changes.

## Immediate fixes

- **Done, next version:** when a page is shown again, the window is always told where it draws now.

## Structural fixes

### Stop it from happening

- **Done:** a live check goes back to a page, scrolls it and looks at the window. It fails on v0.4.0.

### Notice it sooner

- **Done:** the same check is in the complete run that every release has to pass.

### Find the cause faster

- **Nothing to add.** The report had everything we needed.

### Do less harm

- **Done:** a second review compared other kinds of Back, links and covered windows with v0.4.0, not only the broken case.

## Details

- Our change is in `RenderWidgetHostViewMac::WasOccluded()`, which keeps the compositor of a page that is hidden but still in a window. `BrowserCompositorMac::DidEnterBackForwardCache()` gives the page a new surface ID. On Back the compositor was already there, so nothing embedded that surface.
- The fix embeds it in `NotifyHostAndDelegateOnWasShown()`, if the compositor was kept. Engine commit `688d3b9f`.
- The first fix, `7f8c6fee`, let go of the compositor whenever a page was hidden. That also dropped the old page's picture, which Chromium can show until the new page has drawn, and it might have kept a pop-up from closing (from reading the code, not seen).
- With either fix, Back to a page with 12,000 shadowed boxes shows its bare background for about 0.3 seconds, and then the boxes. v0.4.0 doesn't, probably because it keeps showing the old picture, which is this bug. Plain pages don't show it.
