# Some websites signed you out when you quit ArcMod

**SEV-2** · Found 2026-12-22 · In v0.2.0 to v0.2.5 · Fixed in the next version

Some websites only keep you signed in until you quit the browser. Arc keeps those sign-ins anyway. ArcMod dropped them, so you had to sign in to those sites again after every quit or update.

Most sites aren't like this, and kept you signed in.

## Detection

**Our own review.** While looking into [the second profile crash](2026-12-22-quits-at-launch-second-profile.md), we checked every setting Arc passes at launch. This was the second one our engine ignored. Nobody had reported it.

Our tests missed it because they looked at tabs, icons, and Google sign-ins after a restart, and never at ordinary cookies.

## Who is affected

**Probably many people, on a few sites each.** All it takes is a site that keeps you signed in only until you quit, for example because "remember me" wasn't ticked, and then quitting ArcMod. An update counts as quitting too.

We tested this with cookies, not with a real account.

**Workaround:** tick "remember me" or "stay signed in" where a site offers it.

## Five whys

1. **Why were you signed out?** The cookie that held your sign-in was dropped at the restart.
2. **Why was it dropped?** Chromium keeps cookies without an expiry date only when it's set to open where you left off. In our engine, it wasn't.
3. **Why wasn't it?** Arc asks for that at launch. Our engine stored the setting and never used it.
4. **Why didn't we know?** Our notes had listed the unused settings as an open question since October, and nobody made it a task.
5. **Why didn't a test find it?** When Google accounts signed out a week earlier, we tested that one cause. We didn't ask what else should survive a restart.

## Immediate fixes

- **Done, in the next version:** the engine now opens where you left off, as Arc's does. Cookies, permissions, and tabs all come back as they do on Arc's own engine.

## Structural fixes

- **Done:** a test checks that such a cookie survives a quit. It fails on v0.2.4 and passes now.
- **Done:** every launch setting Arc passes is on a list, with what our engine does with it.
- **Planned:** a check that fails when the engine stores something Arc passes and never uses it.

## Details

**Commits:** engine `74d86c87` and `accba6cf`; app `59bcba4`. The setting is `sessionRestorationPolicy`.

| After a restart | v0.2.4 | v0.2.5 | With the fix | Arc's engine |
|---|---|---|---|---|
| Cookie without an expiry date, normal quit | lost | lost | kept | kept |
| Cookie with an expiry date, normal quit | kept | kept | kept | kept |
| Cookie without an expiry date, after a crash | kept | kept | kept | kept |
| Permission given for this session only | lost | not run | kept | kept |
| A tab's session storage | lost | not run | lost | lost |

Session storage is what a site keeps for a single tab. Arc loses it too, so we left that alone.

v0.2.0 to v0.2.3 weren't tested, but they have the same code.

**Is this why Google accounts signed out on 2026-12-16?** No. That had [another cause](2026-12-16-google-accounts-signed-out.md), fixed the same day.
