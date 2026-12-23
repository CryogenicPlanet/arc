# Every incognito download asked where to save it

**SEV-3** · Found 2026-12-22 · In v0.2.0 to v0.2.5 · Fixed in the next version

Every download in an incognito window opened a Save panel, even with "ask where to save" turned off. Arc saves straight to your download folder. The download waited until you answered.

## Detection

**Automated test.** A new test for deleting a profile got stuck on the Save panel. Nobody had reported it.

**Why not sooner:** it had been out for two days, since v0.2.0. Our older tests only downloaded files in ordinary windows.

**Finding the cause took about 20 minutes.** Running the same download on Arc's engine showed no panel, which pointed to a setting.

## Who is affected

**Everyone who downloads something in an incognito window.** That's probably a small group, and pressing Save is all it takes. It looks like something Arc does on purpose, so people may not have told us.

**Workaround:** press Save.

## Five whys

1. **Why did it ask?** Chromium's "ask where to save" setting was on in every incognito window, whatever you had chosen.
2. **What turned it on?** The code for Chrome's download bubble. It does that on purpose for incognito.
3. **Why does that code run in ArcMod?** Chromium starts it for every profile, even when no window can show the bubble.
4. **Why didn't we spot it earlier?** We had looked for Chrome code that crashes or draws a Chrome window. This only changes a setting, and the panel looks like any other macOS panel.
5. **Why didn't comparing with Arc show it?** We compared what the app and engine say to each other, never the settings each one ends up with.

## Immediate fixes

- **Done, in the next version:** incognito windows follow your own setting.

## Structural fixes

### Stop it from happening

- **Done:** a test fails when an incognito download asks anything. It failed before the fix and passes now.
- **Done:** we compared about 2,900 settings with Arc's engine. This was the only one that wrongly differed in incognito windows.

### Notice it sooner

- **Done, in the next version:** a test that fails when the engine changes a setting we haven't reviewed, in ordinary and incognito windows. It caught this one on the engine without the fix, and passes with it.
- **Planned:** compare the default settings at each Chromium update.

### Do less harm

Nothing is planned. Pressing Save is all it took.

## Details

**Commits:** engine `45ef31f9`; app `693092f`. The setting is `download.prompt_for_download`.

The comparison also turned up a built-in "Gemini in Chrome" extension that Google's sites could look for. It's gone in the next version (engine `f3a7024a`). The other differences don't change anything you'd notice, except that Google Meet's CPU graph is probably missing. [The full list](../notes/engine-searches-2026-12-22.md#settings-compared-with-arcs-engine) has them all.
