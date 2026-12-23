# Picture in picture was blank

**SEV-2** · Found by 2026-12-16 · Never in a release · Fixed before v0.2.0

The small video window opened, but showed nothing.

## Detection

**The maintainer reported it.**

Our test asked the page whether picture in picture was on, and it was. No test could see what's in a window.

## Who is affected

**The maintainer only,** because it was never in a release. It would have hit everyone who uses picture in picture.

## Five whys

1. **Why was it blank?** The video was drawn outside the part of the window you can see.
2. **Why?** Arc makes the video larger than its window and scales it down from a corner. We scaled it from the center.
3. **Why?** We had built it from names in the code. How Arc places it only shows on screen.
4. **Why did our test miss it?** It asked the page whether picture in picture was on, and it was.
5. **Why didn't it look?** No test could see what's in a window.

## Immediate fixes

- **Done:** the video is placed as in Arc's engine.

## Structural fixes

- **Done:** the test needs a window filled with the video.

## Details

**Commits:** engine `188a6b8b`; app `27d8f7a`.
