# Links did nothing, and Peek didn't open

**SEV-2** · Found by 2026-12-16 · Never in a release · Fixed before v0.2.0

Clicking a link that opens somewhere else, such as from a pinned tab, did nothing. Peek didn't open, and pop-ups opened in plain Chrome windows.

## Detection

**The maintainer reported it.**

Our tests only clicked links that stay in the same tab.

## Who is affected

**The maintainer only,** because it was never in a release. It would have hit nearly everyone: you only have to click a link to another site in a pinned tab.

## Five whys

1. **Why did a click do nothing?** The engine asked Arc where to open the page, got an answer, and then didn't open it.
2. **Why not?** We thought Arc would open it. Arc expects the engine to.
3. **Why did we think that?** We had worked it out from names in the code, not from watching a real click.
4. **Why did our tests miss it?** They clicked links that stay in the same tab.
5. **Why only those?** Most links are like that. Nobody tried a pinned tab, where Arc differs most.

## Immediate fixes

- **Done:** we recorded what Arc's own engine does, and copied it.

## Structural fixes

- **Done:** a test looks for the new page on screen.

## Details

**Commits:** engine `188a6b8b`; app `27d8f7a`.
