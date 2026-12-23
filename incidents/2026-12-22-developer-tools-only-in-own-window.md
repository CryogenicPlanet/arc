# Developer Tools only opened in their own window

**SEV-2** · Found 2026-12-22 · In v0.2.0 to v0.2.5 · Fixed in the next version

In Arc, Developer Tools open next to the page, and you can move them. In ArcMod they always opened in a separate window, and the menu to move them was missing. Device mode did nothing, and Inspect Elements needed two presses.

You could still inspect pages, so nothing was lost.

## Detection

**Automated test.** A test for Inspect Elements gave a different result on Arc's engine. Nobody had reported it.

Our older tests only opened Developer Tools for an extension, which always gets its own window.

## Who is affected

**Everyone who opens Developer Tools on a tab.** It happens every time, with no special setup. That's mostly people who build websites.

**Workaround:** use the separate window.

## Five whys

1. **Why only a window?** Chrome asks whether the page is in a window that tools can dock to. The answer was no.
2. **Why was it no?** Chrome docks through the code that draws its own windows. Arc draws its windows itself.
3. **Why didn't our engine do it another way, as Arc's does?** We gave the tools to Arc's app and stopped there. Arc's engine also puts a second page under yours and places your page on top of it.
4. **Why did nobody ask?** Our list said which messages to Arc we never send. It didn't say what stops working without them.
5. **Why did it look finished?** "Developer Tools open" was the test. Nobody compared *where* they open.

## Immediate fixes

- **Done, in the next version:** the tools dock right, left, or at the bottom, or open in their own window, and remember which. Device mode works, and Inspect Elements needs one press.
- **Done, in the next version:** when an extension moves a tab, its tools follow it.
- **Done, in the next version:** in Little Arc, the tools get their own window, as in Arc.

## Structural fixes

- **Done:** four groups of tests for Developer Tools, covering closing, quitting, incognito, Spaces, split view, Peek, and Little Arc. On v0.2.4, 10 of the 11 main ones fail.
- **Done:** the tests now notice when the engine never sends Arc a message it should.
- **Planned:** for every message we never send, write down what you'd notice.

## Details

**Commits:** engine `afdbb5f6`, `512a03ad`, `e1dc0a2f`, and `a4df19ee`; app `a3a5a80` and `fc40b53`.

**The fix had a crash of its own.** Closing a tab while the tools were still placing its page could quit ArcMod. A review caught it before anyone got that version. A test now does this 50 times: the old version crashed on the first try, and the fixed one passes all 50.

**Where we now do better than Arc's engine:** Arc's quits when an extension moves a tab with the tools open. Its page also lags more while you resize the window.

**Not tested:** moving a tab to another Space with the tools open, and tools that refuse to close.
