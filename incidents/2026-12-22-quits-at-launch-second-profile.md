# ArcMod quit at every launch with a second profile

**SEV-1** · Found 2026-12-22 · In v0.2.0 to v0.2.4 · Fixed in v0.2.5

If you had two or more profiles, ArcMod could quit right after launch, every time you opened it. Your tabs, Spaces, and logins were still on disk, but you couldn't get to them.

It's a SEV-1 because starting ArcMod again didn't help, and an app that doesn't start can't update itself either.

## Detection

**Automated test.** A new test for deleting a profile hit it, in a test build for v0.3.0. The released v0.2.4 then crashed the same way. Nobody had reported it.

Our older tests missed it because none of them started ArcMod with a second profile.

## Who is affected

**Few people, but they can't use ArcMod at all.** You need a second profile, and then one of these:

- A Space uses that profile, and you close the last window before you quit.
- No Space uses that profile, and you quit.

If you only have the Default profile, you're safe. Most people probably do.

**Workaround:** run the install command again to get the fix. The release notes say so.

## Five whys

1. **Why did ArcMod quit?** Arc asked for a profile that wasn't loaded, and Arc stops when that happens.
2. **Why wasn't it loaded?** Chromium loads only the profiles it thinks it needs. Arc asks for all of them, but our engine ignored that request.
3. **Why did it ignore it?** The engine accepted every launch setting Arc passes, but used only two of the nine. Nothing marked the others as unused.
4. **Why did nobody notice?** Our own notes listed it as an open question two months earlier. It never became a task.
5. **Why didn't a test find it?** Tests always began with a fresh profile, and we had no list of the states ArcMod must be able to start from.

## Immediate fixes

- **Done:** the engine loads every profile at launch, as Arc's does. Launch isn't any slower.

## Structural fixes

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

**Commits:** engine `71c78158` (v0.2.5) and `34526cb7` (v0.3.0); app `06fd2b0` and `bd7c023`.

**Arc's own engine starts in both cases.** We ran ArcMod's app on it on 2026-12-23, with a second profile added to the test data. The same test makes v0.2.4 quit at launch in both.

**Not tested:** v0.2.0, v0.2.2, and v0.2.3.

**What Arc passes at launch** (`0x1004ad314`, called from `0x1000035a4`):

| Field | Arc passes | Our engine |
|---|---|---|
| `argc` | the number of arguments | Not needed: it counts `argv` |
| `argv` | the command line | Used |
| `profilePath` | ArcMod's data folder | Used |
| `applicationID` | 0, for Arc | Not needed: our engine is only for Arc |
| `isProduction` | yes | Not used. Arc's engine reads it in 7 places we haven't compared |
| `sessionRestorationPolicy` | 0, "open where I left off" | Ignored up to v0.2.5. Used in v0.3.0 |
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
