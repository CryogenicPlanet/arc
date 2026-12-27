# Agents were turned away when only an incognito window was open

**SEV-3** · Found 2026-12-25 · In v0.3.0 · Fixed in v0.4.0

With only an incognito window open, ArcMod turned down every coding agent without asking you. The agent then said that no ArcMod window was open, while you were looking at one. The same happened with no window open at all.

## Detection

**The maintainer reported it,** with the message the agent had shown.

**Why not sooner:** it had been out for two days, since agents could first use an open ArcMod. Our test for an agent that connects while ArcMod has no window expected it to be turned down, so it passed. Nothing tested an incognito window.

**Finding the cause took** longer than it had to, because the message named the wrong problem. It came from our own tool, which guessed. It should have said which windows ArcMod had found.

## Who is affected

**Few people.** You have to:

- turn on remote debugging in `chrome://inspect`
- connect a coding agent
- have only an incognito window open, or none at all

**Workaround:** open an ordinary window with **File > New Window**, then let the agent try again.

## Five whys

1. **Why was the agent turned away?** ArcMod found no window to show **Allow remote debugging?** in, and took that as a no.
2. **Why did it find none?** Chromium looks for a window of the ordinary profile. An incognito window doesn't count.
3. **Why is that a no?** In Chrome there's nearly always such a window. In Arc, having only an incognito window or none at all is normal.
4. **Why didn't we handle that?** We had seen that ArcMod says no without a window, and only made our tool explain it. We treated a missing question as something to explain, not as a bug.
5. **Why?** When we take over a question from Chromium, we don't go through the windows someone can have open: ordinary, incognito, Little Arc, minimized, or none.

## Immediate fixes

- **Done, v0.4.0:** ArcMod asks over whichever window is in front, also an incognito one. Without a window, or with only Little Arc, the question opens by itself.

## Structural fixes

### Stop it from happening

- **Done, v0.4.0:** the question no longer needs a window, so no choice of windows can turn into a silent no.
- **Done, v0.4.0:** tests that connect an agent with only an incognito window open, with only Little Arc, and with no window. In each, the question has to appear, **Cancel** has to turn the agent down, and **Allow** has to let it in. Without the fix, the first and the last fail. Little Arc alone always worked.

### Notice it sooner

- **Done, v0.4.0:** those tests run before every release.
- **Planned:** the same list of windows for every other question ArcMod asks: ordinary, incognito, Little Arc, minimized, and none.

### Find the cause faster

- **Done, v0.4.0:** `arcmod windows` lists every window, and says which ones are incognito.

### Do less harm

- **Done, v0.4.0:** if an older version still turns an agent down without asking, the message says what helps.

## Details

`ChromeDevToolsManagerDelegate::AcceptDebugging` asks for the last active browser window of the default profile. The fix is Arc Engine 20edddd4.
