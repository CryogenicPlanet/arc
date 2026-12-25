# A closed Netflix or Spotify tab could keep playing

**SEV-3** · Found 2026-12-23 · In v0.2.5, and probably since v0.2.2 · Fixed in v0.3.0

After you closed the tab, the sound went on. There was no window or tab left to stop it from.

## Detection

**Our own review.** A new test for deleting a profile found a page that kept playing after its tab was gone. We first thought that only deleting a profile could cause it. Trying more ways to close a tab showed that ordinary closing could too. Nobody had reported it.

**Why not sooner:** it has probably been there since v0.2.2, the first version that plays these sites in Safari's engine. Our tests closed such tabs, but never the last one in a Space after switching away and back.

**Finding the cause took** a few hours. We fixed it before we knew how many people it could reach, because we had only tried closing with another tab open. We should have tried the last tab first.

## Who is affected

**Few people.** All of this has to be true:

- A Netflix or Spotify page is playing. Those are the sites that open in Safari's engine by default.
- It's the only tab in its Space when you close it.
- You switched to another tab before that, and came back.

**Workaround:** pause before you close the tab. If it's already too late, quitting ArcMod should stop the sound, but we didn't test that.

## Five whys

1. **Why did the sound go on?** The page was still running, although its tab was gone.
2. **Why was it running?** ArcMod let go of the page and expected that to end it. Something else in the app still held it.
3. **Why did something hold it?** We don't know what it is. It only happens after you switch to another tab and back.
4. **Why did ArcMod rely on letting go?** That's enough for an ordinary view. A page that plays sound has to be told to stop.
5. **Why did no test find it?** Our tests looked at the tab. None asked whether the page behind it had really ended.

## Immediate fixes

- **Done, in v0.3.0:** ArcMod ends the page itself when its tab closes, whatever still holds it.

## Structural fixes

### Stop it from happening

- **Done:** a test that holds on to a page, closes its tab, and checks that the page ends. It fails without the fix.
- **Planned, for the version after v0.3.0:** the exact steps above, in the full run that every release has to pass. We've run them once on each version, outside the full run: v0.2.5 kept playing, v0.3.0 went quiet.

### Notice it sooner

- **Done:** the test for deleting a profile also listens for sound and looks for pages that are still running.

### Find the cause faster

- **Planned:** find out what holds the page. The fix works without knowing.

### Do less harm

- **Done, in v0.3.0:** Netflix and Spotify play in a normal tab from macOS 14 on, so fewer people use Safari's engine at all.

## Details

**Commit:** app `c68d58f`. The live test for deleting a profile is `d4f562a`.

The page in our test was a local one that plays a tone in Safari's engine, not Netflix or Spotify themselves.

**Not tested:** closing such a tab during picture in picture, and a sign-in window whose video is in full screen.
