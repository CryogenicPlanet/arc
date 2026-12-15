# Passkeys through Google Chrome

Why: the everyday ArcMod is ad-hoc signed, so it has no `com.apple.developer.web-browser.public-key-credential`
(iCloud Keychain) and no keychain access group (Chromium's Touch ID store; the log says "Touch ID authenticator
unavailable because keychain-access-group entitlement is missing"). Google Chrome has both. The bridge uses
Chrome's own entitlement, in Chrome, with the user's approval each time. It doesn't touch Apple's checks.

## Path

`passkeys/arcmod/page.ts` (page world: replaces `navigator.credentials.get/create`) → `content.ts` →
`worker.ts` (stamps the origin from `sender.origin`) → `passkeys/host.ts` → Unix socket in
`~/Library/Application Support/ArcModPasskeys` (0700) → a second `host.ts` started by Chrome →
`passkeys/chrome/worker.ts` (opens a popup on the site's origin) → `ceremony.ts` (makes the real request there).

- The request must run on the site's own origin, because the signed client data names it. The popup opens
  `/robots.txt`, then `/.well-known/security.txt`, then the asking page's path, and only continues on the exact origin.
- `unavailable` means nobody was asked, so ArcMod falls back to its own dialog and logs why in the page console.
- **Arc's engine (Chromium 155) reads native hosts from `~/Library/Application Support/Google/Chrome/NativeMessagingHosts`**
  (found with breakpoints on `access`). Arc Engine should use its user data folder; not tested. `tools/passkeys.ts` writes the
  same manifest to both, and the host tells the sides apart by the extension origin the browser passes.
- `chrome.windows.create` without a URL returns no tabs, hence `about:blank` first.

## Checked (2026-12-15)

`bun passkeys/bridge.live-test.ts`, with Chrome for Testing and a virtual authenticator as the helper side, against
both a second Chrome for Testing and an ArcMod agent build on Arc's engine: sign-up, sign-in with the signature verified by
the test site, autofill requests with the toolbar action, another site's RP ID refused, duplicate passkey, abort, closing the
window, and signing in after a cancel.

Not checked: real Google Chrome with iCloud Keychain and Touch ID, real sites, Arc Engine, starting Chrome when it's
closed, and switching focus between the two apps.
