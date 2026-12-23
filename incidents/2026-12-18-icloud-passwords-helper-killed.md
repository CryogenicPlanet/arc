# The iCloud Passwords extension can't work

**SEV-2** · Found 2026-12-18 · Can't be fixed by us · Repeated crash reports stopped in v0.2.0

Apple's iCloud Passwords extension needs a small helper app, and macOS stops that helper whenever ArcMod starts it. The extension kept trying, and macOS wrote a crash report each time: about 160 in three days.

We stopped the crash reports. The extension itself still can't work.

## Detection

**Crash reports.** macOS had written about 160 of them on one Mac.

Our tests only looked for crash reports from ArcMod and Chromium.

## Who is affected

**Everyone who installs Apple's iCloud Passwords extension.** It fails each time it connects, whatever your setup.

**Use instead:** ArcMod's own password manager, which has the logins you imported from Arc.

## Five whys

1. **Why is the helper stopped?** Apple only lets approved browsers start it, such as Chrome, Firefox, and Arc.
2. **Why isn't ArcMod approved?** It isn't signed by an approved company. This is Apple's rule, and we don't work around it.
3. **Why did it happen over and over?** The extension tries again, and Chromium started the helper each time.
4. **Why didn't a test find it?** No test started a helper app.
5. **Why didn't we know it was impossible?** We had checked Apple's rule for passkeys, but not for this extension.

## Immediate fixes

- **Done, v0.2.0:** once macOS stops a helper, ArcMod doesn't start it again until you restart. The extension gets an error right away.
- **Done:** the README says why it can't work.

## Structural fixes

- **Done:** a test with a helper that stops itself the same way.

## Details

**Commits:** engine `2c67ac99`; app `27d8f7a`. The approval is Apple's `com.apple.developer.web-browser.public-key-credential` entitlement. It would also allow Touch ID passkeys.
