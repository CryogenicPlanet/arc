# Google accounts signed out at every restart

**SEV-2** · Found by 2026-12-16 · Never in a release · Fixed before v0.2.0

Every time ArcMod restarted, you were signed out of all your Google accounts.

## Detection

**The maintainer reported it.**

Our test profiles are never signed in, so no test could see it.

## Who is affected

**The maintainer only,** because it was never in a release. It would have hit nearly everyone: you only have to be signed in to Google and restart.

**Workaround:** sign in again.

## Five whys

1. **Why were you signed out?** Chromium checks accounts at launch, and that check signed out every Google account.
2. **Why did it run?** Chromium thought you could sign in to the browser itself, and saw that you hadn't.
3. **Why did it think that?** Arc passes Google settings that Chromium reads as "this build has sign-in".
4. **Why did our tests miss it?** It needs a signed-in profile and a restart. Our test profiles are never signed in.
5. **Why was there no test?** We took "never put real accounts in test builds" to mean that sign-in can't be tested.

## Immediate fixes

- **Done:** that check no longer runs in ArcMod.

## Structural fixes

- **Done:** a test uses made-up cookies and a made-up Google server. It runs before all the others.

We didn't ask whether *other* sites stay signed in. [Some didn't](2026-12-22-signed-out-after-quitting.md).

## Details

**Commits:** engine `7e67bb58`; app `27d8f7a` (`tools/test-google-signin.ts`).
