# Seven broken features fixed before v0.2.0

**SEV-2** · Found 2026-12-18 to 2026-12-20 · Most were never in a release · Fixed in v0.2.0

v0.2.0 was the first release on our own engine. Before it went out, we went through every feature and found these broken.

| What was broken | What we did |
|---|---|
| ⌘⌥-clicking a link opened nothing | It opens the link |
| Questions in an extension's pop-up window closed by themselves | They stay open |
| The eye dropper never opened | It uses the macOS color picker |
| Inspecting an extension's background worker showed nothing | Developer Tools open |
| An AppleScript that ran JavaScript hung forever | It gets an answer or an error. [Running the script](2026-12-21-applescript-never-ran-javascript.md) came a day later |
| Passkeys failed with no message | The extension shows "!" and the reason |
| Nobody had checked that agent tools can connect to a running ArcMod | They can, and it's tested |

## Detection

**Our own review.** We went through every feature before the release. Nobody had reported these.

No test used any of them.

## Who is affected

**Almost nobody.** Only the maintainer used our engine at the time. The passkeys one may have been in a release.

## Five whys

1. **Why were they broken?** Each one expects a Chrome window, or something Arc never had.
2. **Why didn't we find them while building the engine?** We checked what Arc's app asks for. These are asked for by pages, extensions, and scripts.
3. **Why didn't the tests find them?** No test used any of them.
4. **Why not?** We wrote tests from bugs as they came in, not from a list of features.
5. **Why did it matter by then?** With daily use, somebody reaches every corner.

## Immediate fixes

- **Done, v0.2.0:** each item in the table.

## Structural fixes

- **Done:** a test for each one. Two are partial: the one for extension questions doesn't look for the window itself, and the AppleScript one came with the later fix.
- **Done:** a list of every feature and whether it works.

## Details

**Commits:** engine `2c67ac99`; app `306d3fb`, `424255a`, and `27d8f7a`.

The release review also fixed two risks nobody had hit: a helper app's process ID being reused too early, and a moved tab that could go away while Arc was being told about it.
