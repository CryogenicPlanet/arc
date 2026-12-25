# Local mode and single Little Arc

Implemented for Arc 1.168.0 (88413), arm64, on 2026-10-12.

`bun tools/build-mod.ts` builds the independent `build/ArcMod.app`. `tools/run-mod.sh`
launches it through LaunchServices, preserving Chromium's normal sandbox. The module
is a required dylib load, so a missing module cannot silently produce a partially modded app.

## Changes

- Account onboarding no longer opens. Normal windows and external URLs are allowed
  with no account session. No Firebase identity/token or fake AuthSession is created.
- CloudKit, Firebase sync, Arc Max integrations, account previews and usage sharing are
  disabled in the mod's own defaults. Native NSURLSession requests and DNS lookups to
  the configured service hosts fail locally. Chromium's resolver rules only include
  Browser Company hosts, preserving shared Firebase services used by ordinary websites.
  Added 2026-12-22, from Arc's strings and their uses:
  - `browserinternal.com`: `incoming.` takes bug reports (0x101ef8f74) and `releases.` is an update host. Blocked in the
    app and in Chromium; no website uses it.
  - `filestackapi.com`: Arc's upload client sends performance traces there (`TracingFeature`, 0x102d79f44), the only
    feature that has it. Websites use Filestack for their own uploads, so Chromium's rules leave it alone. It loads through
    the engine (`-[ArcBrowserApplication loadUrl:withDelegate:]`), which neither the NSURLSession filter nor DNS sees, so
    ArcMod's hook there refuses any load that sends data to a host on the native list (`UsualLoad` in
    `mods/local/TidyTabs.m`). A load without data, such as a site's icon, goes ahead.
  - `diabrowser.com`: `releases.` is an update host (0x1027c5538), `auth.` is only recognised in sign-in addresses, and
    the rest are help pages that open in a tab. Blocked in the app only, so people can still open Dia's site.
- A finite allowlist permits local window/tab/command-bar/close/preferences commands
  despite the absent account. Native validation still runs first. Other commands retain
  their original validation and state checks.
- The requested `ARC MOD` marker is anchored at the bottom of the native sidebar.
  The user accepted the current marker but wants future UI changes to match Arc's style.
- One Little Arc (Settings → ArcMod, on by default): a link that opens in Little Arc takes the place of the page
  there, but only when that page has nothing to lose. Arc closes that window its own way and opens one for the link,
  as it already does when a link needs another profile. The closed page goes to Arc's Archive, as when you close a
  Little Arc yourself; Restore Last Closed Tab doesn't know either, on Arc's engine too (seen 2026-12-24). A page with
  typed text, sound, a call or a running download stays, and so does one where you answered "Leave site?" with Cancel,
  one that Safari's engine plays, and one with a question open on its window: the link then gets a window of its own,
  as it does when ArcMod can't tell. Once the sound or the download ends, the page can give up its place again. Links
  and files opened together each get a window. New Little Arc opens its own, as in Arc. Main windows and sites'
  pop-ups are never replaced, and neither is a page by a link clicked on it. With the setting off, and in agent
  builds, Arc decides: a Little Arc for each link, unless one already shows that link.

  How Arc works, read from the code: `0x102a7ad68` opens a Little Arc. It asks each open window whether it can take the
  link (`0x102a7c84c`). Arc's yes needs the same address the window was opened with, on a page still on that host. It
  then activates the window and adds the address as a new item, in a sidebar that a Little Arc saves but never shows.
  Nothing closes the item before it. If the window has another profile, it is closed (`windowShouldClose`) and a new one
  opened (`0x102a7b780`).

  Four patches, all to a bridge at `0x104153c00`, in the zero padding at the end of `__TEXT` (after `__eh_frame`,
  inside the file-backed, signed, executable segment). The bridge finds four functions of the dylib with `dlsym`; without
  them, Arc's own code goes on.
  - `0x102a7cc08`, after Arc's checks that the window is a Little Arc and not a pop-up (entry point 7):
    `ArcModLittleArcForRequest` answers no, yes, or "as Arc does". It gets the session's type, whose field offsets it
    reads, the window's entry point and the link's. The site follows a call and a `tbz`, so caller-saved registers are
    free; x22 is reloaded by the next instruction.
  - `0x102a7b68c`, where Arc has the window that said yes: `ArcModLittleArcReplaces` sends it down the path for another
    profile. That path makes an array of two effects: `windowShouldClose` for the old window, and the new window.
  - `0x102a7b9fc`, the call that merges those two: `ArcModLittleArcCloses` gets the array and the old window's ID, and
    keeps the window for the next time Arc asks about it. When the page has something to lose, it swaps the two and
    sets the array's count to 1, so only the new window is left. Arc destroys both elements afterwards, as before.
  - `0x1002bfa2c`, the last step of choosing a new Little Arc's frame, where Arc fits it on the screen
    (`0x101705c2c`): `ArcModLittleArcFrame` gets the result, and changes it only for a link. A replacement gets the
    old window's frame, if that is on the display Arc chose. For links that come together Arc's answer is wrong: it asks before the others have a place,
    while they are still as big as the screen. Seen with the setting off too (2026-12-23, our engine): the second and
    third came up nearly full screen, in the same place.

  What the engine answers: `+[ArcWebContents arcmodReasonsToKeepPagesInWindow:(NSWindow *)]` (Arc Engine,
  `arc/api/arc_window_pages.mm`), on the main thread, without waiting. It returns nil when it can't tell: no page of the
  window is on screen, or Chromium keeps no record of one. Arc's own engine and Arc Engine up to v0.3.0 don't have it.
  In both cases ArcMod keeps the page, so nothing is lost and each link gets its own Little Arc. Otherwise it returns an
  NSNumber: 0 for nothing to lose, or these bits, over every page of the window. That includes a page behind the one on
  screen, which a `target=_blank` link in Little Arc leaves there, and frames of other sites.

  | Bit | Meaning | Where Chromium 159 knows it |
  | --- | --- | --- |
  | 1 | Text typed or a form changed, on this page or on one Back leads to | `PageNode::HadUserEdits()`, `HadFormInteraction()`, which tab discarding uses, count text on the current page only. Our renderer agent reports every change, from the `input` events it already hears, and the list of changed pages stays when the tab moves on |
  | 2 | A call: camera, microphone or a WebRTC connection, so one you only listen to as well | `IsCapturingUserMedia`, `PageNode::UsesWebRTC()` |
  | 4 | The page shares a tab, a window or the screen | `IsCapturingTab`, `IsCapturingWindow`, `IsCapturingDisplay` |
  | 8 | The page itself is shared or cast | `IsBeingMirrored` |
  | 16 | A download this page started is running or paused | `GetAllDownloads`, `DownloadItemUtils::GetOriginalWebContents` |
  | 32 | A frame has a `beforeunload` handler. The PDF viewer always has one, so a PDF always stays: closing it asks about ink and notes, but not about a form you filled in | `GetSuddenTerminationDisablerState` |
  | 64 | The page plays sound, muted tab or not, or has a video or itself in picture in picture | `IsCurrentlyAudible`, `HasPictureInPicture…` |
  | 128 | A page opened by this one, here or in another window, can report back, like a sign-in pop-up | `GetOpener` |
  | 256 | Connected to a USB, HID, serial or Bluetooth device | `IsCapabilityActive` |
  | 512 | Still loading with nothing drawn, so nobody has seen it. Links that arrive while the app is stuck need this | `CompletedFirstVisuallyNonEmptyPaint` |
  | 1024 | Waiting for an answer: another page, or a file that will be downloaded | `IsWaitingForResponse` |

  A changed page comes off the list when its form was sent and taken, and nothing outside that form was changed. Taken
  means that the text is in the new address, as for a search, or that the server led on to another page. A server that
  answers a posted form itself, or leads back to where the form was, often shows it again, for a preview or because
  something is missing, so that page stays.

  The cost: only a form that the browser itself sends counts. Many sites send with a script, such as a chat, a comment
  field, a sign-in in steps or a search that updates the page, and nothing here can tell that from text that is still
  waiting. Ticked cookie choices count too, and so does text that was deleted again, a field without a `name`, a form that
  opened a new tab or a download, and a comment form that leads back to its own article. After any of these, that Little
  Arc keeps its page until someone closes it, and the next link opens another one, as with the setting off.

  What doesn't count as a change: an `input` event from a script before anyone has touched the page, and the browser's own
  video and sound controls. After the first click a script's events do count, because a site's own boxes often work that
  way, and so do sliders a site builds itself or keeps in a shadow root. The page then stays, though it needn't.

  A silent video doesn't keep a page: many pages play one by themselves. Not covered, so these can be lost: text a site
  keeps without an edit command, choices in controls a site builds itself (a `div` that acts as a box to tick), a date
  typed only halfway, a player that is paused, text that an accessibility tool puts into a rich text box, and a download
  that a page starts from a frame, in the moment before the server answers. A posted form that led to another page counts
  as taken, also when that page is a sign-in or an error message with a normal answer.

  Which links belong together: Arc handles them one after another, files from one event in one call and links in one
  event each, so only their timing says it. A link within a second of the one before belongs with it, and a Little Arc
  that opened after the first of them isn't replaced (`startTime` in the window's session). The same link twice opens it
  anew; Arc's own way would run it a second time in the hidden sidebar. Not covered: "Open in Little Arc" in the menu of a
  Little Arc that isn't in front can replace the page it was clicked on, if that has nothing to lose.

  Until v0.2.5, One Little Arc said yes for every link at `0x102a7cb60`, and the dylib closed every other Little Arc
  when one became active. See `incidents/2026-12-22-little-arc-hidden-pages.md`.

## Native patches

`tools/patch-local-mode.ts` checks the surrounding bytes, maps virtual addresses through
file-backed Mach-O segments, and refuses unfamiliar versions. It is idempotent and only
accepts the ArcMod or validation executable under `build/`.

| Site | Change |
| --- | --- |
| `0x10186b3ec` | Store false in UnboxingManager's presentation view state |
| `0x102a75744` | Destroy the temporary optional session, then enter local window creation |
| `0x102a7cc08` | Ask the dylib which Little Arc takes a link, after Arc's type and pop-up checks |
| `0x102a7b68c` | Close and replace that Little Arc when the dylib says so |
| `0x102a7b9fc` | Leave out closing the old Little Arc when its page has something to lose |
| `0x1002bfa2c` | Let the dylib correct where a new Little Arc goes, for links only |
| `0x1001af800` | After optional-session cleanup, enter local external URL routing |
| `0x100078fac` | Address bar: always take the branch for a tab outside a split view, so there is no Share Split View button |
| `0x1000f59e4` | Menu of a split view's pane: don't add the separator and Share Split View |
| `0x102e84674`, `0x102e8474c` | Folder menu: don't add Share Folder and the separator below it |
| `0x102e9a2d8` | Menu of several tabs: build no Share Items, as Arc does for one tab |
| `0x102e9d674` | Split view in the sidebar: take Arc's own branch past Share Split View and its separator |
| `0x102ea9b9c`, `0x102ea9d4c` | Space menu: don't add the separator above Share Space, or the item |

The last six rows leave out sharing that needs an account: Arc makes the link on its servers for a signed-in user, and
without one these items did nothing. Share on one tab opens the Mac's own menu and stays.

**Never turn on the flag `override-super-copy-on-split-views-for-sharable-links`.** It opens another way to the same
sharing, at `0x10297e744` (in `0x10297de14`), which these patches don't cover.

Actual account/session predicates are unchanged. ArcCore code is unpatched;
the copied app and its nested code are re-signed as before.

## Verification

`bun run test`, `bun run typecheck`, and `bun run lint` pass. Binary tests check exact
modified ranges, branch targets, input immutability, idempotency and mismatch rejection.
The compiled service test checks hostname boundaries, actual process DNS interposition,
allowed loopback resolution and a real NSURLSession request failing through the filter.

The separate validation bundle (`bun tools/build-mod.ts --validation`, then
`tools/run-mod.sh --validation`) uses `ArcModValidation` data and its own preferences.
Native UI checks proved normal browsing, New Tab, external URL handling, repeated
different-host links and a rapid burst replacing content in the same Little Arc ID.
Closing Little Arc left the main window intact, and the next link created one new
Little Arc. Restart again opened an external URL in one Little Arc with no login.
The native diagnostic recorded one visible Little Arc. Account state was absent in
the fresh validation profile; the normal mod's existing auth store had a null session.

Cross-profile replacement has static lifecycle review but has not been exercised with
multiple validation profiles. Some SDKs remain bundled and retry requests that the
native filter blocks; this is service isolation, not removal of every SDK binary.
Use the launcher for Chromium's additional vendor resolver rules. The native filter and
local preferences are also installed on direct app launch.

REA 6.4.0 inspected the original thin Mach-O; evidence is in
`build/evidence/rea-macho.json`. Its static dispatch operation rejected the 76 MiB input
against a 64 MiB budget, so existing Ghidra dumps and LLVM disassembly supplied the
precise native control-flow evidence.
