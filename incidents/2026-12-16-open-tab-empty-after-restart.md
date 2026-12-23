# Your open tab came back empty after a restart

**SEV-2** · Found 2026-12-16 · May have been in v0.1.0 · Fixed in v0.2.0

After a restart, the tab you'd had open came back without a page or an address.

## Who it affected

People whose copy of ArcMod had two hidden Arc settings turned on. We don't know how many that is.

## How we found it

The maintainer ran into it twice, and could reproduce it the next day. Our test builds start with no saved settings, so they never had these two on.

## Why it happened

1. **Why was the tab empty?** Arc never asked the engine for its page.
2. **Why not?** Two of Arc's hidden settings tell it to wait for the engine to hand the tabs back.
3. **Why didn't the engine do that?** Nothing in ArcMod does.
4. **Why were the settings on?** Arc's code has them off, so the "on" came from Arc's online settings. We never found out how it got there.
5. **Why did no test find it?** Test builds ran with different settings from the everyday app.

## What we fixed

- **Done, v0.2.0:** ArcMod turns both settings off at every start.
- **Done:** a test starts with both on, and checks that your tab comes back.

**Still open:** other saved Arc settings may also differ between the everyday app and our test builds.

## Details

**Commits:** app `306d3fb` and `27d8f7a`. The settings are `use-session-restoration` and `use-session-restoration-writer` (`0x1028fe26c`, `0x1013f5800`).
