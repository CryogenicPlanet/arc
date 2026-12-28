# A page could stay signed in after you deleted its cookies

**SEV-3** · Found 2026-12-27 · In v0.3.0 · Fixed in v0.4.0

ArcMod can show some streaming sites in Safari's engine. If such a page was open while you deleted your cookies, and it signed itself in again at once, ArcMod didn't notice. The page kept running, and its new login stayed.

## Detection

**Automated test.** The check that deletes the cookies of an open page in Safari's engine failed in a complete run before v0.4.0: the page didn't start over.

**Why not sooner:** it had been out for 3 days. The check was there from the start, but its page signed in only every 20 milliseconds. ArcMod usually looked before that, and noticed. The check had passed 7 times before.

**Finding the cause took** about half an hour. We had a good guess after ten minutes, from the code and from what macOS says about a cookie. But then 43 more tries in ArcMod all passed. Only a page that signs in without a pause showed it, on the fifth try.

## Who is affected

**Few people**, and nobody that we know of. All of this has to be true:

- a site is open in Safari's engine, which is the fallback for Netflix and Spotify
- you delete cookies for a limited time, such as the last hour ("All time" always worked)
- the page writes its login again within a few milliseconds, before ArcMod looks at what was deleted

**Workaround:** close the site's tabs before you delete cookies, or delete them for all time.

## Five whys

1. **Why did the login stay?** ArcMod ends the pages whose site lost something, then deletes once more. It thought that this site had lost nothing.
2. **Why?** It compares the cookies from before and after, and counts one as new if it was made at another time. The new cookie seemed to be made at the same time as the deleted one.
3. **Why?** macOS gives that time in whole seconds. In a test, 28 of 28 cookies that a page set again right away looked exactly like the deleted ones.
4. **Why didn't we know?** We had assumed that the time was exact, and never measured it. The unit test used made-up times that were always different.
5. **Why did the check pass so often?** The new login has to arrive in the few milliseconds between two steps. The check left that to chance, and nothing caused it on purpose.

## Immediate fixes

- **Done, v0.4.0:** a cookie made within the time you chose now counts as deleted, even if the same one is there again. ArcMod no longer has to tell the two apart.
- **Done, v0.4.0:** deleting cookies and cached files together no longer restarts a page that lost only cached files. We found this while reviewing the fix, in the code only.

## Structural fixes

### Stop it from happening

- **Done:** a unit test with a cookie that is set again within the same second. It fails without the fix.
- **Done:** the check's page now signs in without a pause, so it hits that moment far more often.

### Notice it sooner

- **Done:** a check that fails once in a complete run stops the release until we've looked into it, even if it passed before. That's how this one was found.

### Find the cause faster

- **Done:** when a check fails once, we now make its unlucky moment happen on purpose. Repeating it the same way would have taken hours.

### Do less harm

- **Done before this:** "All time" doesn't compare anything, so it wasn't affected.

## Details

- `NSHTTPCookie`'s `Created` is a number of whole seconds. Measured on macOS 15.8.4, with a page that sets its cookie every 20 ms and 300 deletions. In 272 of them the page hadn't written yet when we looked, 2 ms later. The other 28 had the same time and the same expiry as before.
- In ArcMod, with a page that signs in without a pause: the build without the fix kept the page and a login 0.6 seconds old on the fifth try. The fixed build passed 30 of 30.
- A page that keeps its login somewhere other than in cookies, and writes it again right after the deletion, still can't be told apart. We haven't seen a site do this.
