# Some questions opened half off the screen

**SEV-3** · Found 2026-12-25 · In v0.2.0 to v0.3.0 · Fixed in the next version

Some of Chromium's own questions, such as **Allow remote debugging?**, opened in the top left corner of the screen with their left half cut off, and not over the ArcMod window they were about. You could still press **Allow**, but not read the question.

## Detection

**The maintainer reported it,** with a screenshot. It happened each time an agent connected to ArcMod.

**Why not sooner:** it had been out since v0.2.0, for five days. We have a test for this question. It presses the button the way VoiceOver does, which also works for a button nobody can see, and it never looked at where the question was.

**Finding the cause took** a few minutes. The screenshot showed exactly half a dialog.

## Who is affected

**Some people.** You have to use ArcMod with Arc Engine, and do something that makes Chromium ask with a dialog of its own. These are the ones we know:

- You turned on remote debugging in `chrome://inspect`, and a coding agent or another tool connects.
- An extension has a question or an error that belongs to the whole window. We only know this one from the code.

Arc's own questions, and Chromium's questions that belong to one tab, such as passkeys, were in the right place.

**Workaround:** press the button you can see, or drag the question onto the screen.

## Five whys

1. **Why was it half off the screen?** It was centered around the screen's top left corner, not in a window.
2. **Why?** Chromium attaches such a dialog to a Chrome window and lets macOS place it. Arc makes its own windows, and Chromium doesn't attach dialogs to those. Nothing else gave the dialog a place.
3. **Why didn't we handle that?** We had fixed the same thing for dialogs that belong to a tab. For the ones that belong to a window we only made sure that they appear without a crash.
4. **Why didn't we notice?** Our test only checked that the question exists and that its button works.
5. **Why?** Nothing in our tests asks whether a window that appears can be seen in full. We still trusted that a window that exists is one you can use.

## Immediate fixes

- **Done, next version:** every dialog of this kind opens over the middle of its ArcMod window, moves with it, and stays whole on the screen. Its title bar no longer covers its first line.

## Structural fixes

### Stop it from happening

- **Done, next version:** the fix is in the one place where Chromium makes all of these dialogs, so it isn't only for this question.
- **Done, next version:** tests for where the dialog is: over the window, after moving it, at the edge of the screen, with a small window, and with a minimized one. All of them fail on the build before the fix.

### Notice it sooner

- **Done, next version:** those tests measure the dialog on the screen, so one that can't be seen in full fails them.
- **Planned:** the same check for every window that appears during any other test.

### Find the cause faster

Nothing to change.

### Do less harm

- **Done, next version:** a dialog now closes when its window closes, and counts as **Cancel**. It used to stay behind, or disappear while the agent kept waiting for an answer.

## Details

**Measured** on macOS 15.8 with the build before the fix: the dialog is 448 by 240 points and its left edge is 224 points left of the screen, wherever the ArcMod window is. That's half its width.

**The code:** `CreateBrowserModalDialogViews` in Chromium's `constrained_window_views.cc` leaves the position to macOS sheets. `WindowDialog` in Arc Engine's `arc/browser/arc_modal_dialog_host.mm` now does that work.
