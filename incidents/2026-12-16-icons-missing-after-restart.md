# Pinned tabs and favorites lost their icons after a restart

**SEV-2** · Found 2026-12-16 · In v0.1.0 · Fixed in v0.2.0

After a restart, pinned tabs and favorites you hadn't opened yet showed grey squares.

## Who it affected

Everyone, after each restart. That's from the code.

**Workaround:** open the tab.

## How we found it

The maintainer saw it in daily use. Our test app always started with fresh data, so nothing looked at the sidebar after a restart.

## Why it happened

1. **Why grey squares?** Arc didn't show the icons it had saved.
2. **Why not?** It loads them while signing in, and ArcMod has no account.
3. **Why didn't we know?** We had gone through what Arc does without an account by feature. We hadn't looked at what signing in starts.
4. **Why did our tests miss it?** They never restored windows.
5. **Why not?** We thought of a restart as the same thing as a start.

## What we fixed

- **Done, v0.2.0:** ArcMod loads the saved icons at launch.
- **Done:** a test counts the icons after a restart. Before the fix, only 20% of their pixels were left.
- **Done:** we listed everything else Arc only does while signing in. [See what that found](2026-12-16-found-while-looking-for-more.md).

## Details

**Commits:** app `469a0ff` and `27d8f7a`.
