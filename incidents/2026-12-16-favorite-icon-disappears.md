# A favorite's icon disappeared while browsing

**SEV-2** · Found 2026-12-16 · Never in a release · Fixed before v0.2.0

A favorite is only its icon, and one of them turned blank.

## Detection

**The maintainer reported it.**

None of our tests had a network that fails.

## Who is affected

**The maintainer only,** because it was never in a release. You have to reload a favorite while the network doesn't answer, for example right after your Mac wakes up.

## Five whys

1. **Why did the icon disappear?** Chromium deleted it.
2. **Why?** On a reload, it downloads the icon again. When nothing answered, it decided the site had no icon anymore.
3. **Why was it so visible?** A favorite shows nothing else.
4. **Why did our tests miss it?** None had a network that fails.
5. **Why not?** The test server runs on the same Mac and always answers.

## Immediate fixes

- **Done:** an icon is only deleted when the site says it's gone.

## Structural fixes

- **Done:** a test checks that the icon stays when the download fails.

**Next time, look at the picture first.** We took two wrong turns: a test script that looked like ArcMod reading the icons, and "missing" icons that were only in a closed folder.

## Details

**Commits:** engine `2c67ac99`; app `27d8f7a`. That this is what happened to the maintainer is likely, but not proven.
