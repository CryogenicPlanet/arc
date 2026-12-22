# Flags that are off in ArcMod and were on in Arc

Arc took its feature flags from a service. ArcMod doesn't contact it, so each flag has the value in Arc's code. 68 on/off flags are off in the code but on in the copy of the flags that Arc saved. ArcMod turns on one of them, `metal-window-background-rendering-enabled`, in `ArcModApplyFlagOverrides` (`mods/hello/ArcMod.m`). The other 67 are listed here.

**Everything here was read in the 1.168.0 code. No flag was turned on and nothing was seen running.** "Partly read" means that part of the path was not followed. Addresses are functions in `bin/Arc.arm64`; for each flag, the getter and the functions that call it come from a search of the code.

## Decided on 2026-12-22

- None goes into v0.2.4.
- For the release after it, group A is tested one flag at a time, in this order: Option-click unsplit, picture in picture on sites that forbid it, the Peek swipe, status text, battery notice, Dock items. Dragging tabs together comes after them, once the split view fix has shipped.
- Flags marked "partly read" wait until the whole path is read.
- Group B waits for a decision. `auto-disable-u-block-on-allow-listed-domains-enabled` stays off.

## A. Local features that someone coming from Arc would miss

| Flag | Missing now | Cost or catch if turned on | Evidence |
|---|---|---|---|
| `option-click-split-tab-close-button-to-unsplit-enabled` | Option-click on the x of a tab in a split just closes it, instead of separating it | Nothing found | getter 0x1013d87dc, called from 0x1003107e0, 0x10280e1f0. 0x1000bb3ac switches the button to `.unsplit` when only Option is held; 0x1000bd014 and 0x1000bd0a0 change its icon and tooltip |
| `ignore-disable-pi-p-attribute` | Picture in picture is refused on videos whose site forbids it | Nothing found | getter 0x1013f1d10, called from 0x1014eec3c. 0x1014eec3c passes the flag to the page agent; our `engine/patches/0005-arcmod-renderer-agent.patch` supports it |
| `modal-v2-native-gestures-enabled` | You can't swipe sideways over a Peek's page to close it | Runs small scripts in the page. Keep `modal-v2-chromium-overscroll-enabled` off | getter 0x1013d6c58, called from 0x1004844cc, 0x1029e6a74. 0x1016ff2c4 handles the scroll; 0x10038fbec asks the page; 0x1016ff500 closes past 75 pt, with a haptic at 152 pt; 0x1029e6a74 answers for the back swipe |
| `status-pill-mouse-avoidance-enabled` | The status text at the bottom of the page doesn't move away from the pointer | A small check on each mouse move | getter 0x1013d8dcc, called from 0x100069a7c. 0x1004234a8 watches the mouse; 0x100420c74 moves the text |
| `battery-saver-mode-ui-enabled` | No notice when battery saver goes on or off | Nothing found | getter 0x1013d7b48, called from 0x100213730. 0x100213730 cancels the subscription when off; 0x100115078 shows the notice |
| `add-show-and-close-little-arc-window-to-dock-menu` | No Show or Close Little Arc Windows in the Dock menu | They show even with no Little Arc open | getter 0x1013d89a4, called from 0x10022d94c. 0x10022d94c copies it to AppDelegate.ViewState (DAT_103627330); 0x10023d938 builds the items; `ArcModValidateAccountFreeItem` already allows both actions |
| `drag-to-combine-tabs-into-split-enabled` | You can't drop one sidebar tab on another to make a split view | Turn on together with the next one. The middle of a row becomes a drop target, so reordering needs the row's edges. It also makes split views from pinned tabs and favorites | getter 0x1013d8f94, called from 0x1000e3b84, 0x10280e1f0, 0x10290dab4, 0x1029b44fc, 0x102a8df3c. 0x1022dec40, used at 0x1022df598; 0x10095fa60 reads the middle of a row as "on". The reducer for draggedToCombineSplitCompatibleItems was not read |
| `sidebar-drag-to-split-preview-ui-enabled` | No preview while dragging a tab onto another | Only useful with the one above | getter 0x1013d915c, called from 0x10280e1f0. 0x10035e7e8 subscribes; 0x100361f6c shows SplitDragPreviewView after 0.2 s; otherwise 0x1001dc0c0 highlights the row |
| `reduced-tab-flashing-lite-enabled` | A tab you switch to can show an unpainted page for a moment (the flash is inferred) | If the engine doesn't report that the page is ready, it stays covered until a timeout: 3 s in code, 1 s in the saved copy | getter 0x1013d6e20, called from 0x1004133f0. 0x10013bc08 covers the page; 0x10013bab4 uncovers it; 0x10013c438 is the timeout; our engine reports it at `browser/core_render_state.mm:259` |
| `fullscreen-resize-on-screen-change-enabled` | A full-screen window moved to another display may keep its old size, unless macOS fixes it | Nothing found | getter 0x1013d7e40, called from 0x100319404. 0x10031b10c (windowDidChangeScreen:) calls setFrame: |
| `google-meet-auto-picture-in-picture-enabled` | Leaving a tab with a Meet call doesn't open the small Meet window | Works by clicking Meet's own menu, so it can break when Meet changes | getter 0x1013d71c8, called from 0x10293750c, 0x102ab0c24. 0x10293750c takes this path when it is on and the Chromium one is off; 0x1001e53cc is the script |
| `meet-pip-chat-button-enabled` | No chat button in the small Meet window | Only useful with the one above | getter 0x1013d9a0c, called from 0x100355414, 0x102aac070, 0x102aac0a4, 0x102aaf6c8. 0x102aaf6c8 to 0x1024b22c4; 0x100355414 |
| `google-meet-chromium-auto-picture-in-picture-enabled` | The way Arc users had: the engine asks for the small Meet window | **Partly read.** We found no place where our engine sends the request. Turning it on disables the script path above | getter 0x1013f20b0, called from 0x10293750c, 0x102ab5df8. 0x102ab5df8 drops request type 10 when off |
| `media-tray-for-recording-tabs-enabled` | No mini player for a tab that uses the microphone or camera | **Partly read.** Needs a test on a real call | getter 0x1013f1b48, called from 0x1014f6b14. 0x1014f6b14; our engine at `api/arc_webextras_media.mm:210` and `266-274` |
| `i-cloud-passwords-configuration-popup-workaround-enabled` | The iCloud Passwords extension's setup window may stay blank | **Partly read.** That Arc reloads the window is inferred. One extension only | getter 0x1013efaa4, called from 0x1029c8e9c. 0x1029c8e9c, delay at 0x1029c9898; page_popup.html of extension pejdijmoenmkgeppbflobdenhhabjlaj |

## B. Changes what people are used to

| Flag | What it does when on | Evidence |
|---|---|---|
| `auto-archive-little-arc-windows-enabled` | Closes idle Little Arcs, after 6 hours by default, and adds the setting for it | getter 0x1013d86ac, called from 0x100343ef8, 0x102df4928. 0x10158a7b4, 0x101584bf0; settings row 0x101ff6740 |
| `per-profile-auto-archive-pref-available` | Archive time per profile; the row moves from General to Profiles | getter 0x1013d62d8, called from 0x100343ef8, 0x102df4928. 0x10158577c, bit from 0x1015855c0; rows 0x101fdf378 and 0x102013364; dialog 0x101f66708; 0x101fe01a4 |
| `show-toolbar-in-split-view-enabled` | Split panes always have a toolbar, and Show/Hide Toolbar is off there | getter 0x1013d8614, called from 0x1029e0524. 0x1029e0524, 0x1029e049c, 0x1000789a4, 0x100435e64; menu item 0x10031312c, 0x10007204c |
| `window-dragging-via-webcontents-enabled` | Dragging the top of a web page moves the window. A setting must be on too | getter 0x1013d5ba0, called from 0x1000f25d8, 0x102df4928. 0x1000f25d8 with 0x1014ecec0; strip 0x10040b4e8 and 0x10040d578 (60 pt less the toolbar); setting 0x101fcc914 |
| `global-window-content-reparenting-enabled` | A pinned or normal tab's live page moves between windows, not only favorites and Meet. **Partly read.** It touches which window owns a page, as the split view SEV-2 does | getter 0x1013d800c, called from 0x1002ad358, 0x1002ad38c, 0x1028ed4f8, 0x102a68480 |
| `reparented-window-content-placeholders-enabled` | Goes with the one above. **Partly read** | getter 0x1013d80a4, called from 0x1002ae548, 0x1028e9938, 0x1028e9ca0, 0x102a68480, 0x102a69b88. 0x102a69b88; close path 0x1028c6930, 0x1002ae548, 0x102a68480 |
| `disable-tab-suspension-block-list` | Background Notion tabs can sleep. Now they never do. The list holds only Notion | getter 0x1013f1be0, called from 0x102e743dc |
| `calendar-live-preview-enabled` | Live event on a Google Calendar tab, with regular fetches using the Google sign-in. **Partly read** | getter 0x1013d5ea0, called from 0x1003a40d4, 0x10280e1f0, 0x10293750c, 0x10294853c, 0x102948dd4, 0x102ddc950, 0x102ddce0c, 0x102ddda48, 0x102e32418, 0x102e43108, 0x102ea619c |
| `search-what-you-typed-provider-enabled` | An extra "search for what you typed" row, maybe a duplicate. **Partly read** | getter 0x1013e4104, called from 0x1003471b8. Also 0x102b2b3bc |
| `auto-disable-u-block-on-allow-listed-domains-enabled` | Turns uBlock off on YouTube. **Stays off** (decided) | getter 0x1013d8874, called from 0x102deeb4c, 0x102deefa0. 0x102deeb4c; 0x102def3cc writes www.youtube.com into uBlock's allow list |

## C. Nothing to gain

### Needs an account or a service that is off

- `firebase-sidebar-sync-enabled`: getter 0x1013d72f8, called from 0x1002ba50c, 0x100343690, 0x102df4928, 0x102df71dc, 0x102e096e8, 0x102e4398c
- `reopened-items-store-enabled`: getter 0x1013d6d88, called from 0x1001298d4, 0x100133400, 0x100145104, 0x100146700. Also 0x100129738, 0x10176a878
- `i-cloud-sync-deprecation-ui-enabled`: getter 0x1013daf54, called from 0x102df4928
- `lost-recovery-card-flow-enabled`: getter 0x1013d78e8, called from 0x102df4928
- `missing-encryption-keys-entrypoint-enabled`: getter 0x1013d7720, called from 0x102df4928
- `password-change-button-enabled`: getter 0x1013d7558, called from 0x102df4928
- `recovery-mnemonic-after-sign-in-enabled`: getter 0x1013ef70c, called from 0x1017aa250, 0x1017ca324
- `boosts-v2-enabled`: getter 0x1013d6538, called from 0x10015f794, 0x100165ac4, 0x100166128, 0x10022b104, 0x100318afc, 0x100323ba4, 0x1003b380c, 0x102df4928. Also 0x10031312c
- `boosts-v2-monaco-enabled`: getter 0x1013d6668, called from 0x1004133f0. 0x1004133f0; partly read
- `boosts-in-arc-home-enabled`: getter 0x1013d65d0, called from 0x1001b1044
- `disable-new-note-entry-points`: getter 0x1013d9de4, called from 0x1001b1044, 0x1001e7318, 0x1001ef66c, 0x1001eff6c, 0x100319404, 0x1003471b8, 0x1003b2dac, 0x1003b8ac0, 0x1003c03c0, 0x1003c1ea4, 0x1028f903c, 0x10295ecfc, 0x10295fcdc, 0x10297c050, 0x102980d98, 0x10298a20c, 0x102e03198. Also 0x1018abbb4
- `disable-notes-editor`: getter 0x1013d9e7c, called from 0x1001e7318, 0x1003b8ac0, 0x1003c1ea4, 0x10293750c, 0x1029c9b08
- `export-arc-notes-enabled`: getter 0x1013d9b3c, called from 0x1001e7318, 0x1003be198, 0x1003c1ea4. 0x1003c1ea4 to 0x1003b8ac0, 0x1003b9534, 0x1003be1cc
- `easel-drag-optimization-enabled`: getter 0x1013d6798, called from 0x10048240c. 0x10048240c; effect not found
- `git-hub-live-folders-team-review-enabled`: getter 0x1013dae24, called from 0x102debe58, 0x102e87948

### Also needs a setting ArcMod keeps off

- `ask-in-page-enabled`: getter 0x1013d7c78, called from 0x100029a3c, 0x1000f25d8, 0x1003471b8, 0x10037ce34, 0x101f51b84, 0x1028a03d8. 0x100029a3c, 0x1000f25d8, 0x10037ce34, 0x1028a03d8, 0x101f51b84; also sets isArcMaxEnabled in 0x1003471b8
- `hover-cards-enabled`: getter 0x1013d69f8, called from 0x100069a7c, 0x1003471b8, 0x101f51b84, 0x1029369f0. 0x100069a7c, 0x1029369f0; also sets isArcMaxEnabled in 0x1003471b8
- `hover-cards-share-enabled`: getter 0x1013d6a90, called from 0x1029369f0
- `hover-cards-caching-enabled`: getter 0x1013d6bc0, called from 0x1029369f0

### ArcMod already does it

- `custom-app-icons-all-access-enabled`: getter 0x1013d7260, called from 0x10022b104, 0x100347184, 0x1003471b8, 0x102dc718c, 0x102df4928, 0x102df8e7c. patch at 0x101eee7dc; also 0x102dc718c, 0x1003471b8
- `rename-pinned-tabs-using-ai`: getter 0x1013d7a18, called from 0x1003471b8, 0x101f51b84, 0x10290c484, 0x102a97524. 0x102a97524, 0x10290c484; patches at 0x102a98a74, 0x10290c86c

### Arc's own updater and setup screens

- `auto-updates-enabled`: getter 0x1013d830c, called from 0x10019302c, 0x100193720, 0x1001941f0, 0x102df4928
- `new-update-available-banner-enabled`: getter 0x1013ed8d8, called from 0x1001941f0, 0x102e06830
- `new-update-summary-banner-enabled`: getter 0x1013ed840, called from 0x100193754, 0x1003f4cfc, 0x102e06830
- `active-forms-blocking-restart-disabled`: getter 0x1013d8efc, called from 0x100087d04
- `i-cloud-passwords-in-onboarding-enabled`: getter 0x1013efa0c, called from 0x1017ea3bc, 0x1017edbbc, 0x1017f538c
- `simple-edu-enabled`: getter 0x1013ef8dc, called from 0x10293750c, 0x102dd3fa0. 0x10293750c, 0x102dd3fa0; partly read
- `mac-os12-deprecation-ui-enabled`: getter 0x1013db11c, called from 0x100131de8, 0x1029f0ff8

### Our engine never sends what it needs

- `high-cpu-usage-while-in-background-freezing-enabled`: getter 0x1013f1c78, called from 0x102e74748. 0x100115078 to 0x102e74748
- `translate-enabled`: getter 0x1013f1ab0, called from 0x1014da84c, 0x102df4928. 0x1014da84c; partly read
- `modal-v2-chromium-overscroll-enabled`: getter 0x1013d6cf0, called from 0x100069a7c, 0x1004844cc. 0x10013db80 against 0x10013ed98; waits for webContentsWantsOverscrollSwipeEvents

### Diagnostics

- `analytics-interaction-instrumentation-client-enabled`: getter 0x1013e62c0, called from 0x10022574c, 0x1002ba50c
- `lifetime-violations-reporting-enabled`: getter 0x1013d6960, called from 0x10022d94c
- `record-chromium-crash-keys-in-sentry`: getter 0x1013d7be0, called from 0x102ddb8ec
- `on-web-contents-close-debug-log-enabled`: getter 0x1013f1e48, called from 0x1002ba07c

### No visible effect proven

- `page-swipe-controller-internal-scrolling-state-optimization-enabled`: getter 0x1013d6408, called from 0x10021605c. Also 0x100a194e8
- `migrate-default-space-container-ids`: getter 0x1013d8e64, called from 0x102a4f9cc. 0x102a4f9cc to 0x102a54c54

### No use found

- `disable-history-clusters`: getter 0x1013d91f4, called from 0x1002ba50c. 0x1002ba50c only copies it to a setting
- `mobile-open-ai-speech-synthesizer-enabled`: getter 0x1013e9550, no caller found
- `win-use-dispatch-queue-handle`: getter 0x1013dc02c, no caller found
- `sidebar-snapshot-analytics-enabled`: getter 0x1013e64c4, no caller found
- `windows-layout-cycle-tracing-enabled`: getter 0x1013e642c, no caller found
