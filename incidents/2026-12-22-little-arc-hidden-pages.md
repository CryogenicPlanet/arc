# Little Arc kept old pages running where you couldn't see them

**SEV-2** · Found 2026-12-22 · In v0.1.0 to v0.3.0 · Fixed in the next version

When a link opened in Little Arc, the page that was there before disappeared but kept running, sound included. Each new link added one more hidden page, and you couldn't get back to any of them. They only stopped when you closed Little Arc.

If you opened three links or files at once, you saw only the last one.

This comes from **One Little Arc** in **Settings → ArcMod**, which is on by default.

## Detection

**Automated test.** A new test opened three files at once and looked for all three. We wrote it from a list of every way to start something in Arc, and "several files at once" was on that list. Nobody had reported it.

**Why not sooner:** it had been out for 24 days, since v0.1.0. Our automated tests only ever opened one link in Little Arc. When we built this, we tried several by hand and called it working, because one window showed the newest link. We never asked which pages were still running.

**Finding the cause took about 5 hours,** nearly all of it waiting. Some of the new tests were wrong themselves, and each try waited in line for the test Mac. Trying again with One Little Arc off settled it, and we should have done that first. Hours later, asking each page whether it was still running showed that single links do it too.

## Who is affected

**Many people.** All you need is:

- One Little Arc is on. It is, unless you turned it off.
- Arc's setting that opens links from other apps in Little Arc is on. It is, unless you changed it. Files open there either way.
- You open a link or file from another app while Little Arc is still open from the last one.

**Workaround:** close Little Arc when you're done with a page. That also ends the hidden ones. Or turn off **One Little Arc** in **Settings → ArcMod**, and each link gets its own window, as in Arc.

## Five whys

1. **Why did the pages disappear?** Little Arc showed each new link in place of the last one. The page before it stayed open inside the window, out of reach.
2. **Why did it stay open?** Arc adds the new page to the window's own list of tabs. Little Arc never shows that list, and we found nothing that takes the old page off it.
3. **Why doesn't Arc have this problem?** Arc only reuses a Little Arc for the link you opened it with. We made it do so for every link.
4. **Why didn't we notice?** We looked at the window, not at the pages: one window, showing the new link, counted as working.
5. **Why did no test find it?** When we change which window a page opens in, nothing makes us check where the page before it went. No test looked for a page that runs without a window or a tab.

## Immediate fixes

Our first version of the fix closed the old page every time. That could have ended a call or thrown away text you had typed, which is worse than a hidden page, so we held it back.

- **Done:** a link takes the old page's place only when nothing can be lost. The old page closes and goes to your Archive, as when you close Little Arc yourself. Otherwise the link opens in its own window.
- **Done:** links and files you open together each get their own Little Arc, a little apart.
- **Done:** the engine tells ArcMod when a page has something to lose: text you typed or a form you changed, a call, a shared screen, a download, sound, or a sign-in window that is still open. When it can't tell, the page stays. A PDF always stays, because nothing can tell whether you filled in a form there.

## Structural fixes

### Stop it from happening

- **Done:** tests that open links and files together, a second apart and a minute apart, and fail if a page is left with no window or tab. One asks every page whether it's still running. Nine more put something to lose on a page and check that it stays.

### Notice it sooner

- **Done:** the list of every way to start something in Arc, which found this one. It fails when a way has neither a test nor a written reason.
- **Planned:** look for pages running with no window or tab after every group of tests, not only the Little Arc ones.

### Find the cause faster

- **Done:** the new tests name the pages that are running unseen, instead of only saying that one is missing.
- **Planned:** when a test fails on something ArcMod changed on purpose, run it again with that setting off before anything else.

Nothing is planned for the wait for the test Mac.

### Do less harm

- **Done:** a page that gives up its place is closed, so it can't go on running where you can't see it.

You could already turn One Little Arc off, but nothing told you that pages were missing.

## Details

**Timeline:** the test failed on 2026-12-22 at 19:05. At 20:46 we knew it was the same on Arc's engine. At 23:50 the run with the setting off showed all three. On 2026-12-23 at 04:09 we measured single links, five seconds and then about a minute apart: the first page was still running and playing after 75 seconds, and closing Little Arc ended them all.

How it works, with the addresses in Arc's code, is in [local-mode.md](../notes/local-mode.md).
