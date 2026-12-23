# The command bar didn't suggest your most visited sites

**SEV-2** · Found by 2026-12-16 · In every version up to v0.2.2 · Fixed in v0.2.3

In Arc, the command bar suggests the sites you visit most. In ArcMod it never did.

## Detection

**Our own review.** We listed what Arc only does while you sign in. Nobody had reported it.

Our tests never looked at what the command bar suggests.

## Who is affected

**Everyone.** ArcMod has no accounts, and Arc only builds this list for people who are signed in. It's easy to miss, because the command bar still suggests other things.

## Five whys

1. **Why were they missing?** Arc builds this list only for signed-in people, and ArcMod never asked for it.
2. **Why did our first fix fail?** We asked at launch, before your windows were restored, and that kept the last open tab from coming back.
3. **Why did the second fail?** We asked 30 seconds later, but windows stayed blank for those 30 seconds. Arc waits for this step before it draws them.
4. **Why didn't we see that at once?** The test took blank windows for a locked Mac.

## Immediate fixes

- **Done, v0.2.3:** ArcMod asks with no delay, so nothing has to wait. Arc then refreshes the list every 4 hours.

## Structural fixes

- **Done:** a test visits sites, restarts, and checks that Arc gets the list and restores your windows.
- **Done:** the tests can now tell blank windows from a locked Mac.

## Details

**Commit:** app `4b53c55` (`tools/patch-local-mode.ts`). In Arc: `AppAction.indexSearchClient`, `0x10011b520`. The test sees what the engine answers, not the command bar itself.
