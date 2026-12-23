# Videos couldn't go full screen

**SEV-2** · Found by 2026-12-16 · Never in a release · Fixed before v0.2.0

After you switched tabs, a video's full-screen button did nothing.

## Detection

**The maintainer reported it.**

Our test only tried a tab that had just opened, where it works.

## Who is affected

**The maintainer only,** because it was never in a release. It would have hit nearly everyone: you only have to switch tabs, then make a video full screen.

**Workaround:** open the video in a new tab.

## Five whys

1. **Why was it refused?** Chromium only allows full screen for the page that has the keyboard.
2. **Why didn't the page have it?** Arc tried to give it the keyboard, and Chromium's page view turned it down.
3. **Why?** Arc's engine puts its own view around the page to take it. Ours didn't.
4. **Why did our test miss it?** It only tried a new tab, where it works.
5. **Why wasn't the window checked?** The test asked the page, which can think it's full screen when it isn't.

## Immediate fixes

- **Done:** our view passes the keyboard on to the page.

## Structural fixes

- **Done:** the test now needs the window to be full screen and filled with the video.

## Details

**Commits:** engine `188a6b8b`; app `27d8f7a`.
