# ⌘O in Little Arc lost the page

**SEV-2** · Found by 2026-12-16 · Never in a release · Fixed before v0.2.0

Pressing ⌘O in Little Arc should move the page to a normal window. The page disappeared.

## Detection

**The maintainer reported it.**

Our Little Arc test never opened the app, and its "inconclusive" didn't count as a failure.

## Who is affected

**The maintainer only,** because it was never in a release. It would have hit everyone who moves a page out of Little Arc.

## Five whys

1. **Why did it disappear?** Arc moved the page, and the engine left it behind.
2. **Why?** Chromium doesn't move tabs between a pop-up and a normal window.
3. **Why wasn't that handled?** Our code only covered windows of the same kind.
4. **Why did our test miss it?** It never opened the app, and recorded "inconclusive".
5. **Why did that pass?** "Inconclusive" didn't count as a failure.

## Immediate fixes

- **Done:** the engine moves the page itself, not the tab.

## Structural fixes

- **Done:** a test moves a page from Little Arc to the sidebar.
- **Done:** there's no "inconclusive" anymore. A test passes or fails.

## Details

**Commits:** engine `188a6b8b`; app `27d8f7a`.
