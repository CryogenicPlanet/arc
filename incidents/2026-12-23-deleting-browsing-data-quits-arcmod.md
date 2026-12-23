# Deleting cookies or a profile made ArcMod quit

**SEV-2** · Found 2026-12-23 · Never in a release · Fixed in the next version

If you deleted your cookies and site data, or a profile, ArcMod could quit right away. After deleting cookies, it could quit again just after you reopened it.

It never reached a release. One person had it: the maintainer, who runs new versions early.

## Detection

**Automated test.** The last full test run before the release deletes browsing data. ArcMod quit, and so did the 11 checks after it.

**Why not sooner:** the fault was in the engine for about five hours. In that time a new engine was installed on the maintainer's Mac after a shorter set of tests, without the ones that delete data.

**Finding the cause took** about 15 minutes. The crash report named the call at once. We first looked for it in ArcMod, because ArcMod makes the same call. It was in the engine.

## Who is affected

**One person that we know of,** and only until they update. It took:

- a test version of ArcMod from 2026-12-23
- deleting "Cookies and other site data", or deleting a profile
- not having used Safari's engine since opening ArcMod. An incognito window probably counted as using it.

We've seen the crash on macOS 15. We haven't tried it on macOS 26.

**Workaround:** none needed for released versions.

## Five whys

1. **Why did ArcMod quit?** It asked macOS which websites' data is stored for Safari's engine. If nothing has used that engine yet, macOS crashes instead of answering.
2. **Why did it ask?** Netflix and Spotify in a normal tab keep a little data of their own. Deleting your cookies or a profile deletes that too.
3. **Why did it ask when that feature was off, or never used?** Someone may have used it before and switched it off, and their data still has to go. So the cleanup always ran.
4. **Why didn't we know that macOS crashes there?** Apple doesn't say so. Chromium's own code has a comment about it, but in the iPhone version, which we don't use.
5. **Why was it installed without the test that finds it?** Before installing a test version, we picked the tests by hand: those for the feature that had changed. Nothing told us that a change to the player also touched deleting data.

## Immediate fixes

- **Done, in the next version:** the engine starts Safari's engine first, and then asks.
- **Done, in the next version:** ArcMod had the same fault in its own cleanup, 10 seconds after opening. It could have made ArcMod quit every time you opened it. That part was never installed anywhere.

## Structural fixes

### Stop it from happening

- **Done:** the existing check that deletes browsing data covers the engine's half.
- **Done:** a new check opens ArcMod with a deleted profile's data still to remove, for the other half.

### Notice it sooner

- **Done:** a release needs a complete test run without a single failure, for exactly that engine and that app. That's what kept this one from going out.
- **Planned:** the same rule for a test version that goes on someone's own Mac, or at least every test that deletes something.

### Find the cause faster

- **Planned:** when a crash happens inside macOS, list which of our parts contain that call, the engine included. That would have saved the detour.

### Do less harm

- **Planned:** ArcMod notes a cleanup as started before it runs, and skips one that made it quit last time. Then a crash in a cleanup can't come back at every launch.

## Details

**The call:** `+[WKWebsiteDataStore fetchAllDataStoreIdentifiers:]`, on macOS 15.8.4. In a small program it crashed 6 out of 6 times as the first use of WebKit, and answered 30 out of 30 times after `nonPersistentDataStore`.

**The code:** in the engine, `WebKitPlayerPage::ClearDataStore`, from `98d33ce0`, fixed in `a4446f38`. In ArcMod, `ArcModRemoveStores`, from `ca78c43`, fixed in `edd6ded`.

**Not proven:** that it really crashed twice in a row for someone. The engine notes a deletion before it starts and clears the note just after the call that crashes, so either can win. Our test for the second launch writes that note itself.
