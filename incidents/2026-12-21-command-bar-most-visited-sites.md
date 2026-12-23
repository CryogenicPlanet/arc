# The command bar didn't suggest your most visited sites

**SEV-2** · Found by 2026-12-16 · In every version up to v0.2.2 · Fixed in v0.2.3

In Arc, the command bar suggests the sites you visit most. In ArcMod it never did.

## Who it affected

Everyone, because it depended on having an Arc account. That's from the code.

## How we found it

By listing what Arc only does while you sign in. Our tests never looked at what the command bar suggests.

## Why it took three tries

Arc builds this list only for signed-in people, so ArcMod has to ask for it. The timing turned out to be the hard part.

1. **Why did the first try fail?** We asked at launch, before your windows were restored, and that kept the last open tab from coming back.
2. **Why did the second fail?** We asked 30 seconds later, but windows stayed blank for those 30 seconds. Arc waits for this step before it draws them.
3. **Why didn't we see that at once?** The test took blank windows for a locked Mac.

## What we fixed

**Right away**

- **Done, v0.2.3:** ArcMod asks with no delay, so nothing has to wait. Arc then refreshes the list every 4 hours.

**So it can't come back**

- **Done:** a test visits sites, restarts, and checks that Arc gets the list and restores your windows.
- **Done:** the tests can now tell blank windows from a locked Mac.

## Details

**Commit:** app `4b53c55` (`tools/patch-local-mode.ts`). In Arc: `AppAction.indexSearchClient`, `0x10011b520`. The test sees what the engine answers, not the command bar itself.
