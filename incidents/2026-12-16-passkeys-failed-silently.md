# Passkeys failed without a message

**SEV-2** · Found by 2026-12-16 · Affected releases not recorded · Fixed in v0.2.0

Passkeys in ArcMod need Google Chrome and two helper extensions. If you hadn't set those up, passkeys failed and nothing told you why.

## Detection

**The maintainer reported it.**

We called the feature done once it worked on our own test setup, where both extensions were installed.

## Who is affected

**Probably everyone who tried a passkey without the setup.** You only have to use one on a site before installing Google Chrome and both helper extensions. We didn't write down which versions had it.

**Workaround:** [set up passkeys](../notes/passkeys.md).

## Five whys

We only wrote down part of this at the time:

1. **Why did passkeys fail?** They need Google Chrome and two helper extensions, and those weren't there.
2. **Why was there no message?** The extension never said that Chrome hadn't answered.
3. **Why didn't we notice?** We only tried it on a Mac that had everything set up.

## Immediate fixes

- **Done, v0.2.0:** the extension shows "!" and the reason when Chrome can't answer.

## Structural fixes

- **Done:** a test for that message.

## Details

**Commit:** app `424255a`.
