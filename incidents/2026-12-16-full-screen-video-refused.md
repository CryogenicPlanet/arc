# Videos couldn't go full screen

**SEV-2** · Found by 2026-12-16 · Never in a release · Fixed before v0.2.0

After you switched tabs, a video's full-screen button did nothing.

## Who it affected

The maintainer, in daily use. It still worked in a tab you had just opened.

## Why it happened

1. **Why was it refused?** Chromium only allows full screen for the page that has the keyboard.
2. **Why didn't the page have it?** Arc tried to give it the keyboard, and Chromium's page view turned it down.
3. **Why?** Arc's engine puts its own view around the page to take it. Ours didn't.
4. **Why did our test miss it?** It only tried a new tab, where it works.
5. **Why wasn't the window checked?** The test asked the page, which can think it's full screen when it isn't.

## What we fixed

- **Done:** our view passes the keyboard on to the page.
- **Done:** the test now needs the window to be full screen and filled with the video.

## Details

**Commits:** engine `188a6b8b`; app `27d8f7a`.
