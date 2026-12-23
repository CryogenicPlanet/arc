# Four small problems we found by looking for more

**SEV-2** · Found 2026-12-16 · Two were in v0.1.0 · Fixed in v0.2.0

After [the missing icons](2026-12-16-icons-missing-after-restart.md) and [the dead tab](2026-12-16-tab-goes-dead.md), we looked for others of the same kind. Nobody had reported these.

| Problem | Why | In v0.1.0? |
|---|---|---|
| A tab moved by an extension lost its icon, sound mark, and color | It started again from nothing | No |
| Arc didn't notice when you zoomed a page | Nothing told it | No |
| "Warn before quitting" did nothing | It only worked with an account | Yes |
| Set as Default Browser was greyed out | Same | Yes |

## What we fixed

- **Done, v0.2.0:** all four, each with a test.
- **Done:** a new ArcMod can't be installed until its changes to Arc have passed the tests, not just its engine. One of our own fixes that day had broken the last open tab on an engine that had passed everything.

## Details

**Commits:** engine `2c67ac99`; app `469a0ff`, `306d3fb`, and `27d8f7a`.

**Changed as a precaution, never seen:** half of a split view staying blank after an extension puts it to sleep, and a tab with notifications being put to sleep when memory is very low. Neither has a test.

**Known gaps when this was written:** Arc isn't told when a tab is frozen or asleep, or when one uses a lot of power in the background. A new page has no icon for a moment.
