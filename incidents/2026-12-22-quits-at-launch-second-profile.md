# ArcMod quit at every launch with a second profile

**SEV-1** · Found 2026-12-22 · In v0.2.0 to v0.2.4 · Fixed in v0.2.5

If you had two or more profiles, ArcMod could quit right after launch, every time you opened it. Your tabs, Spaces, and logins were still on disk, but you couldn't get to them.

It's a SEV-1 because starting ArcMod again didn't help, and an app that doesn't start can't update itself either.

## When it happened

Either of these was enough:

1. A Space used a second profile, and you closed the last window before quitting.
2. You had a second profile that no Space used, and you quit.

If you only had the Default profile, you were safe.

## Who it affected

Probably anyone with a second profile, from the first quit in one of those two ways. That's a guess: ArcMod has no analytics, and nobody reported it.

To get the fix, people had to run the install command again. The release notes say so.

## How we found it

A new automated test for deleting a profile hit it, in a test build for the next version. The same crash then showed up in the released v0.2.4.

Our older tests missed it because none of them started ArcMod with a second profile.

## Why it happened

1. **Why did ArcMod quit?** Arc asked for a profile that wasn't loaded, and Arc stops when that happens.
2. **Why wasn't it loaded?** Chromium loads only the profiles it thinks it needs. Arc asks for all of them, but our engine ignored that request.
3. **Why did it ignore it?** The engine accepted every launch setting Arc passes, but used only two of the nine. Nothing marked the others as unused.
4. **Why did nobody notice?** Our own notes listed it as an open question two months earlier. It never became a task.
5. **Why didn't a test find it?** Tests always began with a fresh profile, and we had no list of the states ArcMod must be able to start from.

## What we fixed

**Right away**

- **Done:** the engine loads every profile at launch, as Arc's does. Launch isn't any slower.

**So it can't come back**

- **Done:** two tests start ArcMod again with a second profile, one for each case above. They fail on v0.2.4 and pass now.
- **Done:** when the app quits while starting, the tests say so. Before, they called it "stuck".
- **Done:** we checked every launch setting Arc passes. That turned up a second one we ignored, which caused [lost sign-ins](2026-12-22-signed-out-after-quitting.md).
- **Planned:** a check that fails when the engine stores something Arc passes and never uses it.
- **Planned:** a list of every state ArcMod must start from, with a test for each.

## Details

**Workaround for v0.2.0 to v0.2.4.** With ArcMod closed, this tells Chromium that every profile had a window. It keeps a copy of the file it changes, and lasts until the next quit in one of the two ways. The change worked on a broken test profile, but we ran this exact command only on a copy of the file.

```sh
cd ~/Library/Application\ Support/ArcMod/User\ Data && cp "Local State" "Local State before" && plutil -replace profile.last_active_profiles -json "[$(plutil -extract profile.info_cache raw "Local State" | sed 's/.*/"&"/' | paste -sd, -)]" "Local State"
```

**The error:** `Expected a loaded profile 'Profile 1' to be available`. The ignored field is `shouldLoadAllProfilesAtStartup`.

**Commits:** engine `71c78158` (v0.2.5) and `34526cb7` (next version); app `06fd2b0` and `bd7c023`.

**Not proven:** that Arc's own engine starts in both cases. Its code loads every profile (`0x2d3d020`), but we haven't run it that far. v0.2.0, v0.2.2, and v0.2.3 weren't tested either.

**What Arc passes at launch** (`0x1004ad314`, called from `0x1000035a4`):

| Field | Arc passes | Our engine |
|---|---|---|
| `argc` | the number of arguments | Not needed: it counts `argv` |
| `argv` | the command line | Used |
| `profilePath` | ArcMod's data folder | Used |
| `applicationID` | 0, for Arc | Not needed: our engine is only for Arc |
| `isProduction` | yes | Not used. Arc's engine reads it in 7 places we haven't compared |
| `sessionRestorationPolicy` | 0, "open where I left off" | Ignored up to v0.2.5. Used in the next version |
| `shouldLoadAllProfilesAtStartup` | yes | Ignored up to v0.2.4. Used since v0.2.5 |
| `quitRunLoopOnTermination` | no | Not needed: Chromium ends that way anyway |
| `userDefaultsSuiteName` | nothing | Not needed |

**Timeline, 2026-12-22**

| Time | What |
|---|---|
| 12:25 | A test crashes. It reports the app as "stuck" |
| 12:36 | We find the crash report |
| 12:41 | We read the cause in the code |
| 12:46 | The released v0.2.4 crashes the same way |
| 13:15 | A build with the fix opens the broken data |
| 13:53 | We find the second way to trigger it |
| 15:35 | Both tests fail on v0.2.4 and pass with the fix |
