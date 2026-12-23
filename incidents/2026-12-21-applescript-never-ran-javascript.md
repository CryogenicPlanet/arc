# AppleScript couldn't run JavaScript in a tab

**SEV-2** · Found in October, understood 2026-12-21 · In v0.2.0 to v0.2.2 · Fixed in v0.2.3

A script that used `execute javascript` got no answer, or an error. The JavaScript never ran.

## Detection

**An old note of ours,** from October, which blamed Arc. When we looked again on 2026-12-21, Arc's own engine did run scripts.

None of our tests had tried it.

## Who is affected

**Few people.** You have to write or run an AppleScript that uses `execute javascript`.

## Five whys

1. **Why was there no answer?** Before running a script, Arc checks whether the page has crashed. Our engine always said yes.
2. **Why?** Arc's engine gives no status for a healthy page. Ours always gave one.
3. **Why didn't anyone see it?** Nothing visible depends on it. Everything in Arc that runs JavaScript this way failed silently.
4. **Why did no test find it?** None ran JavaScript through Arc's app.
5. **Why did we blame Arc?** The note said it failed on Arc's engine too, and nobody checked again.

## Immediate fixes

- **Done, v0.2.3:** scripts run and give an answer. Because Arc never checked for permission, ArcMod only allows it when you turn on **Let apps run JavaScript in tabs**. It's off by default.

## Structural fixes

- **Done:** a group of tests for AppleScript.

## Details

**Commits:** engine `e1d6d8de`; app `4b53c55`. Arc reads `-[ArcWebContents errorStatus]`. The setting also covers `set URL of tab to "javascript:…"`.

The script used to hang as well. That was [fixed earlier](2026-12-20-broken-features-before-v0.2.0.md).
