# Links from a page's menu opened in the wrong place

**SEV-2** · Found 2026-12-16 · Never in a release · Fixed before v0.2.0

- **Open Link in New Window** and **in Incognito Window** opened a plain Chrome window.
- **Open Link in Split View** opened a background tab.
- **Open Link in Little Arc** was missing.
- **Open in Reading Mode** and **Create QR Code** were there, but did nothing.

## How we found it

By comparing every menu with Arc's engine. Our split view test pressed the item, but never looked for the page.

## Why it happened

1. **Why a Chrome window?** Chromium opened the link itself.
2. **Why didn't Arc?** Our engine only asked Arc about links you click, not links from the menu.
3. **Why was the menu left out?** A comment in our code said Arc handles those itself. That was a guess, and it was wrong.
4. **Why did the test miss it?** It only checked that no Chrome window appeared.
5. **Why did nobody notice the missing item?** Nobody had compared the two menus.

## What we fixed

- **Done:** links from the menu ask Arc first. If Arc doesn't take an incognito link, nothing opens, so it can't land in a normal window.
- **Done:** a test compares each menu with Arc's, and looks for the page in the right kind of window.

## Details

**Commits:** engine `2c67ac99`; app `27d8f7a`.
