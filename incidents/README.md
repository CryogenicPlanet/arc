# Incidents

Every time ArcMod crashes, or something in it turns out to be broken, we write down what happened, why, and what stops it from coming back. Each incident has its own page. Start with the ones that interest you.

"Next version" means the fix is done but not released yet.

## All incidents

| Found | What happened | Severity | Fixed in |
|---|---|---|---|
| 12-28 | [After you went back, a page scrolled but the window didn't show it](2026-12-28-page-frozen-after-back.md) | SEV-2 | Next version |
| 12-27 | [A page could stay signed in after you deleted its cookies](2026-12-27-deleted-login-came-back.md) | SEV-3 | v0.4.0 |
| 12-26 | [Refusing the Keychain question signed you out everywhere](2026-12-26-refused-keychain-signs-you-out.md) | SEV-1 | v0.4.0 |
| 12-25 | [Agents were turned away when only an incognito window was open](2026-12-25-agents-refused-incognito-only.md) | SEV-3 | v0.4.0 |
| 12-25 | [Some questions opened half off the screen](2026-12-25-questions-half-off-screen.md) | SEV-3 | v0.4.0 |
| 12-23 | [Deleting cookies or a profile made ArcMod quit](2026-12-23-deleting-browsing-data-quits-arcmod.md) | SEV-2 | v0.3.0 |
| 12-23 | [A closed Netflix or Spotify tab could keep playing](2026-12-23-closed-tab-kept-playing.md) | SEV-3 | v0.3.0 |
| 12-23 | [Stopping an update at the wrong moment broke ArcMod](2026-12-23-stopped-update-breaks-app.md) | SEV-2 | v0.3.0 |
| 12-22 | [ArcMod quit at every launch with a second profile](2026-12-22-quits-at-launch-second-profile.md) | SEV-1 | v0.2.5 |
| 12-22 | [Little Arc kept old pages running where you couldn't see them](2026-12-22-little-arc-hidden-pages.md) | SEV-2 | v0.4.0 |
| 12-22 | [Some websites signed you out when you quit](2026-12-22-signed-out-after-quitting.md) | SEV-2 | v0.3.0 |
| 12-22 | [Zoom and Slack links worked only once](2026-12-22-app-links-work-once.md) | SEV-2 | v0.3.0 |
| 12-22 | [Developer Tools only opened in their own window](2026-12-22-developer-tools-only-in-own-window.md) | SEV-2 | v0.3.0 |
| 12-22 | [Links and shortcuts stopped working in a favorite](2026-12-22-favorite-links-stopped-working.md) | SEV-2 | v0.2.4 |
| 12-22 | [New Window was greyed out in the Dock menu](2026-12-22-dock-menu-new-window-greyed-out.md) | SEV-2 | v0.2.4 |
| 12-22 | [Every incognito download asked where to save it](2026-12-22-incognito-downloads-ask-where-to-save.md) | SEV-3 | v0.3.0 |
| 12-22 | [ArcMod didn't notice text you selected on a page](2026-12-22-selected-text-not-seen.md) | SEV-3 | v0.3.0 |
| 12-22 | [Paste and Match Style was greyed out on web pages](2026-12-22-paste-and-match-style-greyed-out.md) | SEV-3 | v0.3.0 |
| 12-22 | [`arc://` addresses opened an empty tab](2026-12-22-arc-addresses-opened-empty-tabs.md) | SEV-3 | v0.2.4 |
| 12-22 | [Edit > Copy was greyed out in Developer Tools](2026-12-22-edit-copy-greyed-out.md) | SEV-3 | v0.2.4 |
| 12-21 | [AppleScript couldn't run JavaScript in a tab](2026-12-21-applescript-never-ran-javascript.md) | SEV-2 | v0.2.3 |
| 12-21 | [Quit did nothing while ArcMod offered to save a password](2026-12-21-quit-did-nothing.md) | SEV-2 | v0.2.3 |
| 12-21 | [The command bar didn't suggest your most visited sites](2026-12-21-command-bar-most-visited-sites.md) | SEV-2 | v0.2.3 |
| 12-20 | [Seven broken features fixed before v0.2.0](2026-12-20-broken-features-before-v0.2.0.md) | SEV-2 | v0.2.0 |
| 12-18 | [The iCloud Passwords extension can't work](2026-12-18-icloud-passwords-helper-killed.md) | SEV-2 | Can't be fixed by us |
| 12-16 | [Your open tab came back empty after a restart](2026-12-16-open-tab-empty-after-restart.md) | SEV-2 | v0.2.0 |

### From the first days on our own engine

We found these around 2026-12-16, when only the maintainer used Arc Engine every day. All are SEV-2, and all were fixed by v0.2.0. Most never reached a release.

- **Crashes:** [Copy Link Address](2026-12-16-copy-link-address-crash.md), [clicking the Dock icon](2026-12-16-dock-icon-crash.md), [eleven more we found first](2026-12-16-crashes-found-before-anyone-reported-them.md)
- **Tabs:** [a tab went dead](2026-12-16-tab-goes-dead.md), [crashed pages stayed blank](2026-12-16-crashed-pages-stayed-blank.md), [⌘O in Little Arc lost the page](2026-12-16-little-arc-lost-the-page.md), [extensions that move tabs](2026-12-16-extensions-opening-and-moving-tabs.md)
- **Links:** [links did nothing](2026-12-16-links-did-nothing.md), [links from a page's menu opened in the wrong place](2026-12-16-page-menu-links-wrong-place.md)
- **Icons:** [lost after a restart](2026-12-16-icons-missing-after-restart.md), [gone while browsing](2026-12-16-favorite-icon-disappears.md), [four small problems we found next](2026-12-16-found-while-looking-for-more.md)
- **Video:** [full screen refused](2026-12-16-full-screen-video-refused.md), [picture in picture blank](2026-12-16-picture-in-picture-blank.md)
- **Accounts:** [Google signed out](2026-12-16-google-accounts-signed-out.md), [passkeys failed silently](2026-12-16-passkeys-failed-silently.md), [moving over from Arc](2026-12-16-moving-over-from-arc.md)
- **Speed:** [scrolling slower than Arc](2026-12-16-scrolling-slower-than-arc.md)

## What keeps causing these

Arc draws its own windows. Chromium expects a Chrome window, with a toolbar, a side panel, and at least one tab. When something is missing, Chromium stops or does nothing.

We kept missing that for four reasons:

1. **We fixed crashes one at a time.** Nobody had searched for every place that expects a Chrome window.
2. **Our tests asked the page, not the screen.** A blank page still says it's visible.
3. **Our tests started fresh and ran once.** Many problems need a restart, a second profile, or a second window.
4. **We said "works" when we meant "built".** One test pressed Reload on an empty page and counted as "menus tested".

Since then:

- The tests press every menu item and look at what's on screen. Any crash fails the run.
- A new engine can't go into the everyday ArcMod or a release until it has passed all of them.
- Many Chromium checks now write a crash report and carry on, where they used to quit the app.

## How bad is it?

| | Meaning |
|---|---|
| **SEV-1** | ArcMod doesn't start, or you lose something |
| **SEV-2** | A feature you rely on is broken |
| **SEV-3** | It's broken, but few people notice, or there's an easy way around it |

Incidents before 2026-12-22 are all SEV-2, because we only had that one level.

## Writing a new one

Copy [TEMPLATE.md](TEMPLATE.md) to `YYYY-MM-DD-what-broke.md`, fill it in, and add a row to the table above. Write it for someone who uses ArcMod and has never seen its code. If it takes more than two or three minutes to read, cut it.

Structural fixes should answer everything on the page: why it happened, why nobody noticed sooner, why the cause took so long to find, and why it hit as many people as it did.

An incident isn't closed until a test fails without the fix and passes with it. Leave out names, and anything about what someone was browsing.
