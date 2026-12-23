# Stopping an update at the wrong moment broke ArcMod

**SEV-2** · Found 2026-12-23 · In v0.1.0 to v0.2.5 · Fixed in the next version

If you build ArcMod from source and stopped an update in its very last moment, ArcMod was left half deleted and wouldn't open. Your tabs, Spaces, and logins weren't touched.

It isn't a SEV-1 because nothing is lost, and running the update again brings ArcMod back.

## Detection

**Automated test.** Before the next release, we stopped the updater on purpose at the moment it replaces the app. All 8 tries left a broken app. Nobody had reported it.

**Why not sooner:** it had been out since the first release. Our tests of this update used a stand-in for the build and ended before the app is replaced. Our notes already said that the whole update had never been run for real.

**Finding the cause took** a few minutes. We were already looking at that step.

## Who is affected

**Few people.** You have to do all of this:

- Build ArcMod from source. The app you download has a different updater, which isn't affected.
- Press Ctrl-C, or close the Terminal window, during an update or a rebuild.
- Do it in the short moment when the old app is being replaced. That took less than a tenth of a second on our test Mac. It takes longer if your copy of the source is on a different disk than ArcMod.

**Workaround:** let the update finish once it says it's asking ArcMod to quit. If ArcMod is already broken, run the update again from your copy of the source: `bun tools/update.ts`.

## Five whys

1. **Why wouldn't ArcMod open?** The update had deleted part of it, and the new one wasn't there yet.
2. **Why was it deleted first?** The updater was made to survive a build that fails. Putting the new app in place came after that, and nothing protected that step.
3. **Why did nobody see it?** The updater in the downloaded app has kept the old app until the new one is in place since v0.2.0. That's separate code, and the change never made it over to this one.
4. **Why didn't a test find it?** No test replaced a real app, or stopped the update while it did.
5. **Why not?** We could release an updater without ever having run it from start to finish.

## Immediate fixes

- **Done, in the next version:** the old app is only moved aside. It's deleted once the new one is in its place. If that fails, the old one comes back.
- **What's left:** a forced kill or a power cut in exactly the moment between moving the old app aside and putting the new one in its place still leaves no ArcMod there. The old app is then beside it under a hidden name, and the new one is still in the source's `build` folder. Running the update again puts ArcMod back.

An update always runs the updater you already have. So this helps from the first update you make after you get the next version.

## Structural fixes

### Stop it from happening

- **Done, in the next version:** tests that stop the replacement, make it fail, and clear up after one that was stopped.
- **Done, in the next version:** both updaters now replace the app in the same order.

### Notice it sooner

- **Done, for this release:** we ran both updaters for real, with a stand-in for GitHub: finished, cancelled, and with a failed download.
- **Planned:** make that run part of the project, and require it for every release that changes an updater.

### Find the cause faster

Nothing to change. The test pointed straight at the step.

### Do less harm

- **Done, in the next version:** the next update first puts back an app that a stopped one had moved aside, and removes what it left behind. Our first version of this did that too late: the update finished, but with Arc's own engine in place of ArcMod's. We found that before the release.

We can't fix the updater people already have. That's why the workaround is on this page.

## Details

**The code:** `swapInStagedApp` in `tools/build-paths.ts`, from `318fde0` (2026-10-24). `bun tools/build-mod.ts` uses it too. Fixed in `9cf5510` with `replaceApp`, and in `2564f82` with `putBack`.

**How we tested:** with copies of a real app, stopped 0 to 60 ms after the first file was gone, four times with Ctrl-C's signal and four times with a forced kill. With the fix, those tries left a complete app every time. In a later run of the whole update, one forced kill hit the moment between the two moves and left no app in its place. The finished new one was still complete. We then set up that state on purpose and ran the update again: it left a complete new app, on ArcMod's own engine, that opened and quit normally. Replacing across two disks also works, and a full disk leaves the old app alone.

**If the update chooses Arc's engine:** that happens when the file that names the engine was deleted too. Then run `bun tools/build-mod.ts --engine release` instead. For v0.2.5 and older, add `--untested`. We haven't tried this on a broken app.

**Running the update again repairs a broken app:** tested with a v0.2.5 that had lost its main program and its signature, but still had the file that names its engine. The update left a complete app that opened and quit normally.
