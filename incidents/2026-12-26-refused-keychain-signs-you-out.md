# Refusing the Keychain question signed you out everywhere

**SEV-1** · Found 2026-12-26 · From v0.2.0 to v0.3.0 · Fixed in the next version

When ArcMod starts, macOS may ask whether it can use "Arc Safe Storage". If you clicked Deny, or your Keychain was locked, ArcMod deleted all your cookies. That signed you out of every website, and allowing it the next time didn't bring them back.

Your saved passwords stayed. Tabs and Spaces should have too, because they don't use this key. Your extensions were removed, both the ones from the store and the ones you had loaded yourself, and developer mode for extensions was switched off. Websites could no longer send you notifications either, until they signed you up again.

It's a SEV-1 because the cookies are gone for good.

## Detection

**Our own review.** We were checking which start options could give another program your logins. One of them also deleted the cookies. The reviewer then asked what else leaves ArcMod without its key, and found this. Nobody had reported it.

**Why not sooner:** all our tests run with a fixed test key, so the question never comes up in them. We never tested what happens when the answer is no.

**Finding the cause took** a few hours, most of it waiting for the test Mac. The review pointed at the right place before we had seen it happen.

## Who is affected

**Some people.** You're affected if one of these happened, even once:

- You clicked Deny or cancelled when macOS asked about "Arc Safe Storage". It asks the first time you open ArcMod, and usually again after an update.
- Your Keychain was locked when ArcMod started.
- ArcMod was started from Terminal or a script with `--user-data-dir` pointing at its own profile folder, or with `--disable-features` twice. A Playwright script that opens ArcMod with your own profile should do the first one, though we haven't tried that.

**Workaround:** choose Always Allow when macOS asks. Don't start ArcMod with those options. Cookies that are already gone can't be brought back, so you have to sign in again.

## Five whys

1. **Why were you signed out?** ArcMod deleted the cookies from your profile.
2. **Why did it delete them?** Cookies are encrypted, and the key is in your Keychain. Without the key, ArcMod couldn't read them, and Chromium deletes cookies it can't read.
3. **Why does Chromium do that?** It treats a key it can't get right now like a key that's gone forever. From its source code, we expect the same in unmodified Chromium, but we haven't tested that.
4. **Why did nobody get a warning?** Arc has one. It asks its engine whether the key is available, and if not, says that it couldn't load your logins and has to close. Our engine always answered yes, so the warning never came up.
5. **Why did our engine always say yes?** Arc asks right at the start, and in newer versions of Chromium the real answer only comes a moment later. So we answered yes, and wrote down why, but not what it switches off. All our tests use a key that works, so nothing showed that the answer can be wrong.

## Immediate fixes

- **Running, for v0.4.0:** without the key, your cookies stay where they are. You're signed out while ArcMod runs, and signed in again the next time it gets the key.
- **Running, for v0.4.0:** the start options no longer make ArcMod lose its key.
- **Running, for v0.4.0:** extensions and website notifications outlive such a start too. We went through everything else that uses this key. Saved payment cards could lose their number if you used or changed one without the key, so ArcMod doesn't save cards then.

## Structural fixes

### Stop it from happening

- **Running, for v0.4.0:** tests that start ArcMod with the key refused, cancelled and locked, and then look at what's still in the profile. A short version of them already showed the loss in v0.3.0.
- **Running, for v0.4.0:** the same for every way of naming the profile folder, and for the first start after an update from v0.3.0.

### Notice it sooner

- **Running, for v0.4.0:** these tests become part of the run before every release, as the group "without the Keychain's key".

### Find the cause faster

- **Running, for v0.4.0:** a line in the log when ArcMod starts without its key.

### Do less harm

- **Running, for v0.4.0:** ArcMod tells you why you're signed out, and what to do about it. You can quit, or go on browsing.
- **Planned:** signing ArcMod with an Apple developer certificate, so that macOS doesn't ask again after every update. This isn't decided yet.

## Details

**What was measured,** with throwaway profiles and a stand-in for the Keychain. Each time the key was refused, cancelled or locked once, and there again at the next start:

| Release | Engine | Cookies | Extensions | Developer mode | Saved passwords |
|---|---|---|---|---|---|
| v0.1.0 | Arc's own | Kept | Kept | Kept | Kept |
| v0.2.0 | Arc Engine v0.2.1 | Deleted | Removed | Off | Kept |
| v0.3.0 | Arc Engine v0.3.0 | Deleted | Removed | Off | Kept |

With Arc's own engine, Arc's warning comes up and only lets you quit. The two older engines ran in today's ArcMod, so this shows what they do to a profile, not what people saw at the time. The releases between v0.2.0 and v0.3.0 weren't run one by one.

**Extensions:** one loaded from a folder was tested on all three, one from the store only on v0.3.0. Its files stayed on disk, but Chromium no longer knew it. **Home page:** Chromium's own setting is reset too, measured on v0.3.0. Arc keeps its tabs and Spaces elsewhere.

**Website notifications:** the loss was measured on the test build after v0.3.0, which is built on the same version of Chromium. **Payment cards:** measured on the same test build. Retyping a card in Settings, or editing a bank account number (IBAN), without the key left it without its number.

**The answer that was always yes:** `isEncryptionAvailable` in `arc/api/arc_browser_application.mm` in Arc Engine.
