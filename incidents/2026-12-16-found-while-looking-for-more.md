# Four small problems we found by looking for more

**SEV-2** · Found 2026-12-16 · Two were in v0.1.0 · Fixed in v0.2.0

| Problem | Why | In v0.1.0? |
|---|---|---|
| A tab moved by an extension lost its icon, sound mark, and color | It started again from nothing | No |
| Arc didn't notice when you zoomed a page | Nothing told it | No |
| "Warn before quitting" did nothing | It only worked with an account | Yes |
| Set as Default Browser was greyed out | Same | Yes |

## Detection

**Our own review.** After [the missing icons](2026-12-16-icons-missing-after-restart.md) and [the dead tab](2026-12-16-tab-goes-dead.md), we looked for more of the same kind. Nobody had reported these.

## Who is affected

**Everyone who tried them, for the last two.** Those were in v0.1.0: you only had to turn on "Warn before quitting" or choose Set as Default Browser. The first two were never in a release.

## Five whys

We didn't write down five whys for each one at the time. What we know:

1. **Why were the first two broken?** Chromium changed something, and nobody told Arc.
2. **Why were the last two broken?** Arc only does them for signed-in people, and ArcMod has no account.
3. **Why didn't we know?** We hadn't listed what Chromium changes on its own, or what signing in starts.

## Immediate fixes

- **Done, v0.2.0:** all four.

## Structural fixes

- **Done:** a test for each one.
- **Done:** a new ArcMod can't be installed until its changes to Arc have passed the tests, not just its engine. One of our own fixes that day had broken the last open tab on an engine that had passed everything.

## Details

**Commits:** engine `2c67ac99`; app `469a0ff`, `306d3fb`, and `27d8f7a`.

**Changed as a precaution, never seen:** half of a split view staying blank after an extension puts it to sleep, and a tab with notifications being put to sleep when memory is very low. Neither has a test.

**Known gaps when this was written:** Arc isn't told when a tab is frozen or asleep, or when one uses a lot of power in the background. A new page has no icon for a moment.
