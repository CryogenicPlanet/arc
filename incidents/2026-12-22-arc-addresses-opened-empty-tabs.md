# arc:// addresses opened an empty tab

**SEV-3** · Found 2026-12-22 · In v0.2.0 to v0.2.3 · Fixed in v0.2.4

Typing an address like `arc://password-manager/passwords` opened an empty tab called "Untitled". The same address with `chrome://` worked. Arc opens either one, and shows it as `arc://`.

## Who it affected

Anyone who typed an `arc://` address or used one of Arc's own links to one. That's a guess from reading Arc's app, which has such links for passwords, search engines, extensions, and history.

**Workaround:** type `chrome://` instead.

## How we found it

Another user asked whether ArcMod has a password manager. Our tests opened these pages only by their `chrome://` addresses.

## Why it happened

1. **Why didn't the pages open?** Chromium doesn't know `arc://`, so it took it for a link to another app.
2. **Why didn't our engine translate it?** Arc's engine does that inside Chromium's own code, and we hadn't rebuilt that part.
3. **Why didn't we know it was missing?** We compared what the app and engine say to each other, not what the addresses mean.
4. **Why didn't our notes help?** One mentioned such a link two months earlier. Nobody turned it into a task.
5. **Why didn't the tests find it?** Their list of pages came from Chromium, not from Arc.

## What we fixed

**Right away**

- **Done, v0.2.4:** `arc://` addresses open the right page, and ArcMod shows them as `arc://`.

**So it can't come back**

- **Done:** a test opens every built-in page by both addresses. It also checks 18 ways a web page could try to open one.
- **Planned:** list every address in Arc's app and check that each one opens.

## Details

**Commits:** engine `2433d740`; app `a0e66e0`. All 90 checks pass with the fix. For 10 of the 67 pages, such as `dino`, neither address shows a normal page, so there they only show that both do the same.
