# Passkeys failed without a message

**SEV-2** · Found by 2026-12-16 · Affected releases not recorded · Fixed in v0.2.0

Passkeys in ArcMod need Google Chrome and two helper extensions. If you hadn't set those up, passkeys failed and nothing told you why.

## Who it affected

People who used passkeys without that setup. That's a guess from how it works.

**Setup:** [how to use passkeys](../notes/passkeys.md).

## Why we missed it

We called the feature done once it worked on our own test setup, where both extensions were installed.

## What we fixed

- **Done, v0.2.0:** the extension shows "!" and the reason when Chrome can't answer.
- **Done:** a test for that message.

## Details

**Commit:** app `424255a`.
