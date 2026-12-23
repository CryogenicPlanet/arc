# Moving over from Arc lost folders and logins

**SEV-2** · Found by 2026-12-16 · Affected releases not recorded · Fixed

| Problem | Why we missed it |
|---|---|
| Folders, names, and links were missing | We had only tried the import on a small profile |
| Logins couldn't be read | Newer versions of Chromium lock them to the profile's folder. We updated without opening an older profile |
| Data went to the wrong profile | We had assumed the folder's name |

## Who it affected

People who imported their Arc data. That's a guess from the code.

## What we fixed

- **Done:** all three. The import window came at the same time.
- **Done:** tests cover folders, Spaces, titles, and the profile's folder name.
- **Done:** ArcMod refuses an engine that can't read a profile from Arc's engine.
- **Planned:** open an older profile at each Chromium update.

## Details

**Commits:** app `634ea15`, `38baf29`, and `306d3fb`.
