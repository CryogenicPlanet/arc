# A tab went dead and couldn't reload

**SEV-2** · Found 2026-12-16 · Never in a release · Fixed before v0.2.0

A tab, often the first one, wouldn't open or reload. It was still in the sidebar, with nothing behind it.

## Detection

**The maintainer reported it.**

Our test put a tab to sleep and looked for a crash. It never went back to the tab.

## Who is affected

**The maintainer only,** because it was never in a release. It would have hit many people: you only have to leave a tab in the background until Chromium puts it to sleep.

## Five whys

1. **Why was it dead?** ArcMod had been told that its page was closed.
2. **Why?** Chromium puts background tabs to sleep to save memory. It swaps in a new page, and we reported the old one as closed.
3. **Why didn't we handle the swap?** We treated every page that goes away as a closed tab.
4. **Why did our test miss it?** It put a tab to sleep and looked for a crash. It never went back to the tab.
5. **Why did that seem enough?** Test runs are short, so tabs never fall asleep by themselves.

## Immediate fixes

- **Done:** a sleeping tab keeps its page, as in Arc's engine.

## Structural fixes

- **Done:** a test comes back to a sleeping tab. Another checks that your open tab comes back after a restart and reloads.

## Details

**Commits:** engine `2c67ac99`; app `27d8f7a`. That low memory was the trigger here is likely, but not proven.
