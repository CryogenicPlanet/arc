# Pinned tabs and favorites lost their icons after a restart

**SEV-2** · Found 2026-12-16 · In v0.1.0 · Fixed in v0.2.0

After a restart, pinned tabs and favorites you hadn't opened yet showed grey squares.

## Detection

**The maintainer reported it.**

Our test app always started with fresh data, so nothing looked at the sidebar after a restart.

## Who is affected

**Everyone with pinned tabs or favorites.** You only have to restart ArcMod.

**Workaround:** open the tab.

## Five whys

1. **Why grey squares?** Arc didn't show the icons it had saved.
2. **Why not?** It loads them while signing in, and ArcMod has no account.
3. **Why didn't we know?** We had gone through what Arc does without an account by feature. We hadn't looked at what signing in starts.
4. **Why did our tests miss it?** They never restored windows.
5. **Why not?** We thought of a restart as the same thing as a start.

## Immediate fixes

- **Done, v0.2.0:** ArcMod loads the saved icons at launch.

## Structural fixes

- **Done:** a test counts the icons after a restart. Before the fix, only 20% of their pixels were left.
- **Done:** we listed everything else Arc only does while signing in. [See what that found](2026-12-16-found-while-looking-for-more.md).

## Details

**Commits:** app `469a0ff` and `27d8f7a`.
