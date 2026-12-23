# Quit did nothing while ArcMod offered to save a password

**SEV-2** · Found by 2026-12-21 · Probably in every version up to v0.2.2 · Fixed in v0.2.3

While ArcMod was offering to save a password, address, card, or extension, Quit only beeped.

## Detection

**Automated test.** The engine's own tests couldn't quit in time. We blamed the engine at first.

## Who is affected

**Some people, now and then.** You have to press Quit while ArcMod is still offering to save something. Most people answer the offer first. It happens in Arc too.

**Workaround:** answer the offer.

## Five whys

1. **Why did it only beep?** macOS cancels Quit while certain panels are open. Arc's save offers are that kind of panel.
2. **Why didn't Arc fix it?** Probably because most people answer the offer first.
3. **Why did we blame the engine?** The test only said that quitting took too long. Arc never even asked the engine to quit.

## Immediate fixes

- **Done, v0.2.3:** those panels no longer block Quit.

## Structural fixes

- **Done:** a test quits while a save offer is open. Another quits twice during a download, and expects one question.

## Details

**Commit:** app `4b53c55` (`ArcModInstallSheetQuitFix`).
