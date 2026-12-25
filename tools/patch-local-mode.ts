#!/usr/bin/env bun
// Arc 1.168.0 (88413), arm64: suppress the account onboarding window without
// manufacturing an AuthSession or changing any authentication result.
// Also enables local window/URL routing and keeps one Little Arc for links opened one at a time.
// Performance: compact Storable JSON and initialize LaunchDarkly offline.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shortcutBridge, shortcutBridgeOffset } from "./shortcut-bridge";
import { localCloseBridge, localCloseBridgeOffset } from "./local-close-bridge";
import { finalApp, stagedApp } from "./build-paths";
import { savedIconsBridge, savedIconsBridgeAddress, savedIconsOriginal, savedIconsReplacement, savedIconsSite } from "./saved-icons-bridge";
import { littleArcBridge, littleArcBridgeAddress, littleArcDecisionOriginal, littleArcDecisionReplacement, littleArcDecisionSite, littleArcReplaceOriginal, littleArcReplaceReplacement, littleArcReplaceSite, littleArcCloseOriginal, littleArcCloseReplacement, littleArcCloseSite, littleArcFrameOriginal, littleArcFrameReplacement, littleArcFrameSite } from "./little-arc-bridge";

type Patch = { readonly address: bigint; readonly original: Buffer; readonly replacement: Buffer };
const onboarding = Buffer.from("f44fbea9fd7b01a9fd430091f40300aaf30308aadbf7fc9700010036000080d23125fd97081480b9886a68381f010071e8079f1a020000142800805268020039fd7b41a9f44fc2a8c0035fd6", "hex");
const localOnboarding = Buffer.from(onboarding);
localOnboarding.set(Buffer.from("7f020039", "hex"), 60);

const branch = (from: bigint, to: bigint, link = false): number => {
  const delta = to - from;
  if (delta % 4n !== 0n || delta < -(1n << 27n) || delta >= (1n << 27n)) throw new Error("invalid arm64 branch");
  return ((link ? 0x94000000 : 0x14000000) | Number((delta / 4n) & 0x3ffffffn)) >>> 0;
};
// Destroy the temporary Optional<AuthSession>, then continue local window creation.
// This preserves ARC ownership and leaves all user/session/auth predicates untouched.
const windowAddress = 0x102a75744n;
const windowInstructions = [
  0xb000db81, 0x91080021, // x1 = &DAT_1045e6200 (Optional<AuthSession> cache)
  0xb0006ba2, 0x9101a042, // x2 = &DAT_1037ea068 (Optional<AuthSession> descriptor)
  0xaa1603e0,             // x0 = x22 (temporary optional)
  branch(windowAddress + 20n, 0x10000733cn, true),
  branch(windowAddress + 24n, 0x102a75868n),
  0xd503201f, 0xd503201f, 0xd503201f, 0xd503201f,
];
const localWindow = Buffer.alloc(windowInstructions.length * 4);
windowInstructions.forEach((instruction, i) => localWindow.writeUInt32LE(instruction, i * 4));
// A user-opened URL must be routed even without an account. Keep the original
// Optional<AuthSession> cleanup, then enter native local URL routing.
const externalURL = Buffer.from("011802f021002d9142a301f042803991e00314aad05ef99760000014", "hex");
const localExternalURL = Buffer.from(externalURL);
localExternalURL.set(Buffer.from("1a000014", "hex"), 24);
// JSONEncoder.OutputFormatting is resilient and returned indirectly through x8.
// On the verified Foundation ABI its rawValue occupies eight bytes. Zero that
// result buffer, not x0 (which is overwritten before outputFormatting.setter).
const storableFormatting = Buffer.from("b78350f8e80317aa44dc9f94e00317aa4bdc9f94", "hex");
const compactFormatting = Buffer.from(storableFormatting);
compactFormatting.set(Buffer.from("1f0100f9", "hex"), 8); // str xzr, [x8]
// LDConfig.startOnline defaults true. Use the SDK's native offline startup so
// locally blocked streaming/event requests do not create a retry loop.
const launchDarklyConfig = Buffer.from("884280b9bf6a2838884a80b929008052a96a2838884e80b9bf6a28389a5280b9", "hex");
const offlineLaunchDarklyConfig = Buffer.from(launchDarklyConfig);
offlineLaunchDarklyConfig.set(Buffer.from("bf6a2838", "hex"), 16); // strb wzr, [x21, x8]
// MainWindowController's New Tab action has its own nil-session guard. The
// preceding code has already destroyed its WindowState snapshot. Continue into
// Arc's native .mainMenu(.newTab) action with the original controller and sender.
const newTab = Buffer.from("a1faff9021e02b91e00319aa05aef39793000014a20c02d042002d91", "hex");
const localNewTab = Buffer.from(newTab);
localNewTab.set(Buffer.from("13000014", "hex"), 16);
// Settings queries CloudKit even when sync is off. Complete only that status
// effect with CKAccountStatus.couldNotDetermine (0), avoiding the unavailable
// service dependency. The native continuation sends the existing status action.
const settingsCloudStatus = Buffer.from("bd0344b2ffc300d1f30b00f9fd7b02a9f60f00f9fd830091c87640f90051c03d", "hex");
const localSettingsCloudStatus = Buffer.from(settingsCloudStatus);
localSettingsCloudStatus.set(Buffer.from("df8200f93f000014", "hex"), 0);
// Hook only the validator's nil-session entry. Its later shared cleanup is also
// used by legitimate state failures, so it must keep returning false.
const menuValidation = Buffer.from("e10c02f021002d91229801f042803991e0031baa96cdf39763000014", "hex");
const localMenuValidation = Buffer.from(menuValidation);
localMenuValidation.writeUInt32LE(branch(0x100313cd0n, 0x100000000n + BigInt(shortcutBridgeOffset)), 0);
// Native shared tab closing checks currentUserID after resolving a valid local
// window/sidebar container. Only that call site receives a stable local small
// String when nil; no session, user object or global identity is created.
const closeUserPresence = Buffer.from("e82640f9f40316aae00318aae10317aa00013fd6410700b4f40301aa61c20791795648a9e80315aa", "hex");
const localCloseUserPresence = Buffer.from(closeUserPresence);
localCloseUserPresence.writeUInt32LE(branch(0x102a3ade8n, 0x100000000n + BigInt(localCloseBridgeOffset)), 20);
// Saved local windows are valid without an account. The copied WindowsState has
// already been destroyed at this guard; retain all subsequent persisted-window
// lookup and restoration checks and continue the existing native restore path.
const savedWindowRestore = Buffer.from("f40300aab50640f9e00319aae1031baaa0023fd6b40f0036752600f97c3200f9", "hex");
const localSavedWindowRestore = Buffer.from(savedWindowRestore);
localSavedWindowRestore.set(Buffer.from("1f2003d5", "hex"), 20);
// App icons: with no account (User.createdAt is nil) the availability check returns
// notAvailable for every icon but Original, and the Icon pane drops those. On that
// path only, return availableByDefault (0) instead of `icon != original`. The
// temporary Optional<Date> is already destroyed; signed-in rules are unchanged.
const appIconAvailability = Buffer.from("1f040071c1010054e0031caa850000943f1f0072e0079f1a21008052", "hex");
const localAppIconAvailability = Buffer.from(appIconAvailability);
localAppIconAvailability.set(Buffer.from("00008052", "hex"), 20); // mov w0, #0 (was cset w0, ne)
// Tidy Tabs: the sidebar button shows when a LaunchDarkly rollout flag and Arc's tidyTabsEnabled preference are
// both on. LaunchDarkly is offline here, so leave only the preference, which Settings → ArcMod controls.
const tidyTabsGate = Buffer.from("5503003695e000b0b5620591", "hex");
const localTidyTabsGate = Buffer.from(tidyTabsGate);
localTidyTabsGate.set(Buffer.from("1f2003d5", "hex"), 0); // nop (was tbz w21, #0)
// Tidy Tabs' request: Arc marks which AI features need an account token before it builds a request. ArcMod answers
// "group these tabs" (bit 7) and "shorten this pinned tab's title" (bit 0) on this Mac (mods/local/TidyTabs.m) and
// nothing is sent to Arc's servers, so those two don't need a token. Every other feature keeps its requirement, and
// no token is made.
const tidyTabsAccount = Buffer.from("ea2b40b95f2d0071e8979f1ae9d280522925ca1a1301092a", "hex");
const localTidyTabsAccount = Buffer.from(tidyTabsAccount);
localTidyTabsAccount.set(Buffer.from("c9c28052", "hex"), 12); // mov w9, #0x616 (was #0x697)
// Tidy Tab Titles: pinning a tab asks for a shorter title when a rollout flag and Arc's renamePinnedTabsEnabled
// preference are both on. As above, leave only the preference.
const tidyTitlesGate = Buffer.from("5b8732949602003680e600f000600591617600f0", "hex");
const localTidyTitlesGate = Buffer.from(tidyTitlesGate);
localTidyTitlesGate.set(Buffer.from("1f2003d5", "hex"), 4); // nop (was tbz w22, #0)
// The same check where Pin Tab (Command-D, menus) starts; the one above is for dragging a tab into the pinned area.
const tidyTitlesPinGate = Buffer.from("7a1600f97b09003660da00d000400391816a00d0", "hex");
const localTidyTitlesPinGate = Buffer.from(tidyTitlesPinGate);
localTidyTitlesPinGate.set(Buffer.from("1f2003d5", "hex"), 4); // nop (was tbz w27, #0)
// Sentry: ArcMod blocks Sentry's host locally, but SentrySDK.startWithConfigureOptions: still
// spawns two SentryCrash handler threads, swizzles NSData/NSFileManager for file I/O tracing,
// writes io.sentry caches, and attaches SentryCrashScopeObserver (which JSON-encodes the full
// scope on every SentrySDK.configureScope: tag update during tab switches). Skipping the
// startWithConfigureOptions: call leaves SentryHub._client nil so configureScope:/addBreadcrumb:
// fast-return; the copied options block is still released immediately at 0x100f81aa4.
const sentryStart = Buffer.from("ecb39894e00314aae2031aaa995c9994e0031aaaedaa9894", "hex");
const disabledSentryStart = Buffer.from(sentryStart);
disabledSentryStart.set(Buffer.from("1f2003d5", "hex"), 12); // nop (was bl SentrySDK.startWithConfigureOptions:)
// AnalyticsClient.liveValue (0x100fcc068) initializes Segment (30s flush timer, disk queue, and
// tight retry loop against blocked api.segment.io) plus DatadogCore/Logs (FeatureDataStore disk
// queues and unblocked UDP NTP polling to *.datadog.pool.ntp.org). Redirect its single call from
// FUN_100fcc0b0 to Arc's built-in no-op AnalyticsClient initializer (FUN_100fcde50), which writes
// the same 0x70-byte struct of 7 (ret, nil) closures into the indirect result buffer x8.
const analyticsLiveInit = Buffer.from("ff0302d1fd7b07a9fdc30191e80300910e000094a8b201b008812e91", "hex");
const noopAnalyticsLiveInit = Buffer.from(analyticsLiveInit);
noopAnalyticsLiveInit.writeUInt32LE(branch(0x100fcc078n, 0x100fcde50n, true), 16);
// "Warn before quitting": Arc asks only when a user is signed in. The setting and the open-windows checks stay.
const quitWarning = Buffer.from("44f6cd94a80356381f0500714102005448f901f0087546f9", "hex");
const localQuitWarning = Buffer.from(quitWarning);
localQuitWarning.set(Buffer.from("1f2003d5", "hex"), 12); // nop (was b.ne: not authenticated)
// The command bar's most visited sites: Arc builds them (AppAction.indexSearchClient: Chromium's top sites and site
// engagement, local data) when its network process connects, but only if the signed-in path flagged it. Always do
// it. Arc sends the action through a Combine delay of 1 s in the same chain of effects that restores windows, so any
// delay there holds windows back (30 s left them undrawn for 30 s): send it on the next turn of the main queue
// instead. Arc then repeats it every 4 hours by itself.
const searchIndexGate = Buffer.from("497d80b9c86a69381f05007181130054", "hex");
const localSearchIndexGate = Buffer.from(searchIndexGate);
localSearchIndexGate.set(Buffer.from("1f2003d5", "hex"), 12); // nop (was b.ne: not flagged by the signed-in path)
const searchIndexDelay = Buffer.from("797a42f9e80319aa20008052a736d294", "hex");
const soonSearchIndexDelay = Buffer.from(searchIndexDelay);
soonSearchIndexDelay.set(Buffer.from("00008052", "hex"), 8); // mov w0, #0 (was #1): seconds
// Sharing a folder, a space, several tabs or a split view makes a link on The Browser Company's servers, for a signed-in
// user. Without one Arc still offers it everywhere, asks to confirm, and then nothing happens. Leave the items out where
// Arc builds each menu; Arc copies an item into its menu and then frees its own, so skipping the copy (100944cc8) is
// balanced. Share on a single tab opens the Mac's share menu and stays.
const nop = 0xd503201f;
const withInstructions = (original: Buffer, ...changes: readonly (readonly [offset: number, instruction: number])[]): Buffer => {
  const changed = Buffer.from(original);
  changes.forEach(([offset, instruction]) => changed.writeUInt32LE(instruction, offset));
  return changed;
};
const sharing: readonly Patch[] = ([
  // The address bar's button in a split view: always take the branch for "this tab isn't in one".
  [0x100078fa4n, "f40318aa68d7a294a0030036e0210290", [8, branch(0x100078facn, 0x100079020n)]],
  // "Share N Items…": build no item, as Arc does for one tab.
  [0x102e9a2d0n, "380840f91f0700f188000054e0030691", [8, nop]],
  // "Share Folder…" and the separator below it.
  [0x102e8466cn, "74a20791e10319aa95016b97e1bb0090", [8, nop]],
  [0x102e84744n, "74a20791e10319aa5f016b9760021191", [8, nop]],
  // "Share Split View…" and its separator: always take the branch Arc has for windows of a kind that has no sharing.
  [0x102e9d66cn, "f72219917c4600f974000036f7031aaa", [8, nop]],
  // The separator above "Share Space…", and the item. "Export … into Folder", which can follow it, joins the group above.
  [0x102ea9b94n, "f4e32891e1031aaa4b6c6a97f30317aa", [8, nop]],
  [0x102ea9d44n, "f4e32891e1031aaadf6b6a97e0031e91", [8, nop]],
  // "Share Split View…" in the menu of a split view's pane, and the separator above it: don't add the two to the list of
  // items. The list is already in the stack slot that the next instruction returns.
  [0x1000f59dcn, "f4230091e00315aa9e0b0794e00740f9", [8, nop]],
] as const).map(([address, bytes, change]) => {
  const original = Buffer.from(bytes, "hex");
  return { address, original, replacement: withInstructions(original, change) };
});
const patches: readonly Patch[] = [
  ...sharing,
  { address: 0x10011b520n, original: searchIndexGate, replacement: localSearchIndexGate },
  { address: 0x10011b55cn, original: searchIndexDelay, replacement: soonSearchIndexDelay },
  { address: 0x100231130n, original: quitWarning, replacement: localQuitWarning },
  { address: 0x10186b3b0n, original: onboarding, replacement: localOnboarding },
  { address: windowAddress, original: Buffer.from("000080d2678f8697f40300aa08805ff8081940f9e00316aa21008052e20314aa00013fd61f04007101070054", "hex"), replacement: localWindow },
  { address: littleArcDecisionSite, original: littleArcDecisionOriginal, replacement: littleArcDecisionReplacement },
  { address: littleArcReplaceSite - 12n, original: littleArcReplaceOriginal, replacement: littleArcReplaceReplacement },
  { address: littleArcCloseSite - 16n, original: littleArcCloseOriginal, replacement: littleArcCloseReplacement },
  { address: littleArcFrameSite - 16n, original: littleArcFrameOriginal, replacement: littleArcFrameReplacement },
  { address: littleArcBridgeAddress, original: Buffer.alloc(littleArcBridge.length), replacement: littleArcBridge },
  { address: savedIconsSite, original: savedIconsOriginal, replacement: savedIconsReplacement },
  { address: savedIconsBridgeAddress, original: Buffer.alloc(savedIconsBridge.length), replacement: savedIconsBridge },
  { address: 0x1001af7e8n, original: externalURL, replacement: localExternalURL },
  { address: 0x100dab520n, original: storableFormatting, replacement: compactFormatting },
  { address: 0x10143425cn, original: launchDarklyConfig, replacement: offlineLaunchDarklyConfig },
  { address: 0x10031caf4n, original: newTab, replacement: localNewTab },
  { address: 0x101f5f79cn, original: settingsCloudStatus, replacement: localSettingsCloudStatus },
  { address: 0x100313cd0n, original: menuValidation, replacement: localMenuValidation },
  { address: 0x100000000n + BigInt(shortcutBridgeOffset), original: Buffer.alloc(shortcutBridge.length), replacement: shortcutBridge },
  { address: 0x102a3add4n, original: closeUserPresence, replacement: localCloseUserPresence },
  { address: 0x100000000n + BigInt(localCloseBridgeOffset), original: Buffer.alloc(localCloseBridge.length), replacement: localCloseBridge },
  { address: 0x102ab2f34n, original: savedWindowRestore, replacement: localSavedWindowRestore },
  { address: 0x101dd7c60n, original: tidyTabsAccount, replacement: localTidyTabsAccount },
  { address: 0x102a98a74n, original: tidyTitlesPinGate, replacement: localTidyTitlesPinGate },
  { address: 0x10290c86cn, original: tidyTitlesGate, replacement: localTidyTitlesGate },
  { address: 0x1029ce544n, original: tidyTabsGate, replacement: localTidyTabsGate },
  { address: 0x101eee7dcn, original: appIconAvailability, replacement: localAppIconAvailability },
  { address: 0x100f81a90n, original: sentryStart, replacement: disabledSentryStart },
  { address: 0x100fcc068n, original: analyticsLiveInit, replacement: noopAnalyticsLiveInit },
];

export const patchLocalMode = (source: Buffer): Buffer => {
  const image = Buffer.from(source);
  if (image.length < 32 || image.readUInt32LE(0) !== 0xfeedfacf || image.readUInt32LE(4) !== 0x100000c) {
    throw new Error("local-mode patch requires a thin arm64 Mach-O");
  }
  const commandEnd = 32 + image.readUInt32LE(20);
  if (commandEnd > image.length) throw new Error("truncated Mach-O load commands");
  if (commandEnd > shortcutBridgeOffset) throw new Error("Mach-O load commands overlap the local shortcut bridge");
  const segments: { readonly address: bigint; readonly length: bigint; readonly offset: bigint }[] = [];
  let commandOffset = 32;
  for (let i = 0; i < image.readUInt32LE(16); i++) {
    if (commandOffset + 8 > commandEnd) throw new Error("truncated Mach-O load command");
    const command = image.readUInt32LE(commandOffset);
    const size = image.readUInt32LE(commandOffset + 4);
    if (size < 8 || commandOffset + size > commandEnd) throw new Error("invalid Mach-O load command size");
    if (command === 0x19) {
      if (size < 72) throw new Error("truncated segment command");
      const name = image.subarray(commandOffset + 8, commandOffset + 24).toString().replace(/\0.*$/, "");
      const address = image.readBigUInt64LE(commandOffset + 24);
      const length = image.readBigUInt64LE(commandOffset + 48);
      if (name === "__TEXT") segments.push({ address, length, offset: image.readBigUInt64LE(commandOffset + 40) });
    }
    commandOffset += size;
  }
  patches.forEach((patch) => {
    const segment = segments.find((s) => patch.address >= s.address && patch.address + BigInt(patch.original.length) <= s.address + s.length);
    if (!segment) throw new Error("local-mode function is not mapped to file-backed __TEXT");
    const fileOffset = Number(segment.offset + patch.address - segment.address);
    if (fileOffset + patch.original.length > image.length) throw new Error("local-mode function extends beyond file");
    const current = image.subarray(fileOffset, fileOffset + patch.original.length);
    if (current.equals(patch.replacement)) return;
    if (!current.equals(patch.original)) throw new Error(`Arc local-mode fingerprint mismatch at 0x${patch.address.toString(16)}; refusing to patch this version`);
    image.set(patch.replacement, fileOffset);
  });
  return image;
};

if (import.meta.main) {
  const file = Bun.argv[2];
  // ArcMod builds and their staging copies (tools/build-paths.ts), never another app.
  const names = ["ArcMod", "ArcModValidation", "ArcModPreview"];
  const candidate = file?.match(/\/\.?ArcModAgent-([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?:\.staging)?\.app\/Contents\/MacOS\/Arc$/)?.[1];
  if (candidate && candidate.length <= 32) names.push(`ArcModAgent-${candidate}`);
  const allowed = names.flatMap((name) => [finalApp(name), stagedApp(name)].map((app) => join(app, "Contents/MacOS/Arc")));
  if (!file || !allowed.some((path) => realpathSync(file) === join(path))) throw new Error("patch only an ArcMod build executable");
  writeFileSync(file, patchLocalMode(readFileSync(file)));
  console.log("local mode: onboarding disabled, local windows and single Little Arc enabled; performance: compact state JSON, LaunchDarkly offline; account state unchanged");
}
