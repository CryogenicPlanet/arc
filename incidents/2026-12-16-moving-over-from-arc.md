# Moving over from Arc lost folders and logins

**SEV-2** · Found by 2026-12-16 · Affected releases not recorded · Fixed

When you imported your data from Arc, folders, names, and links could be missing. Saved logins couldn't be read, and some data went to the wrong profile.

## Detection

**The maintainer reported it,** while moving from Arc to ArcMod.

We had only tried the import on a small profile.

## Who is affected

**Probably most people who imported early.** You only have to have folders or saved logins in Arc, and bring them over. We didn't write down which versions had it.

## Five whys

We only wrote down one reason for each problem at the time:

1. **Why were folders missing?** We had only tried the import on a small profile, not on a real sidebar.
2. **Why couldn't logins be read?** Newer versions of Chromium lock them to the profile's folder. We updated without opening an older profile.
3. **Why did data go to the wrong profile?** We had assumed the folder's name.

## Immediate fixes

- **Done:** all three. The import window came at the same time.

## Structural fixes

- **Done:** tests cover folders, Spaces, titles, and the profile's folder name.
- **Done:** ArcMod refuses an engine that can't read a profile from Arc's engine.
- **Planned:** open an older profile at each Chromium update.

## Details

**Commits:** app `634ea15`, `38baf29`, and `306d3fb`.
