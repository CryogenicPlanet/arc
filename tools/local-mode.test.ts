import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { patchLocalMode } from "./patch-local-mode";
import { hostResolverRules } from "./service-policy";
import { shortcutBridge, shortcutBridgeOffset, shortcutBridgeSymbol } from "./shortcut-bridge";
import { localCloseBridge, localCloseBridgeOffset } from "./local-close-bridge";
import { littleArcBridge, littleArcBridgeAddress, littleArcCloseName, littleArcDecisionName, littleArcFrameName, littleArcReplaceName } from "./little-arc-bridge";
import { savedIconsBridge, savedIconsBridgeAddress } from "./saved-icons-bridge";

const littleArcBridgeOffset = Number(littleArcBridgeAddress - 0x100000000n);
const savedIconsBridgeOffset = Number(savedIconsBridgeAddress - 0x100000000n);

const binary = join(import.meta.dir, "../bin/Arc.arm64");
describe.skipIf(!existsSync(binary))("Arc 1.168.0 local-mode binary patch", () => {
  const original = readFileSync(binary);
  const originalDigest = Bun.hash(original);
  const patched = patchLocalMode(original);
  // Where the items that share a folder, space, several tabs or a split view are left out.
  const sharing = [0x78fac, 0x2e9a2d8, 0x2e84674, 0x2e8474c, 0x2e9d674, 0x2ea9b9c, 0x2ea9d4c, 0xf59e4];

  test("changes only local gates, Little Arc selection and verified performance sites, keeping the source intact", () => {
    expect(patched.length).toBe(original.length);
    expect(Bun.hash(original)).toBe(originalDigest);
    const changed: number[] = [];
    original.forEach((byte, i) => { if (byte !== patched[i]) changed.push(i); });
    expect(changed.length).toBe(705);
    expect(changed.every((i) => i === 0x186b3ec || (i >= 0x11b52c && i < 0x11b530) || i === 0x11b564 || i === 0x1af800 || i === 0x31cb04 || (i >= 0x313cd0 && i < 0x313cd4) || (i >= shortcutBridgeOffset && i < shortcutBridgeOffset + shortcutBridge.length) || (i >= localCloseBridgeOffset && i < localCloseBridgeOffset + localCloseBridge.length) || (i >= 0x2a3ade8 && i < 0x2a3adec) || (i >= 0x2ab2f48 && i < 0x2ab2f4c) || (i >= 0x2a75744 && i < 0x2a75770) || (i >= 0x2a7cc08 && i < 0x2a7cc0c) || (i >= 0x2a7b68c && i < 0x2a7b690) || (i >= 0x2a7b9fc && i < 0x2a7ba00) || (i >= 0x2bfa2c && i < 0x2bfa30) || (i >= littleArcBridgeOffset && i < littleArcBridgeOffset + littleArcBridge.length) || (i >= 0x2dd24ac && i < 0x2dd24b0) || (i >= 0x23113c && i < 0x231140) || (i >= savedIconsBridgeOffset && i < savedIconsBridgeOffset + savedIconsBridge.length) || (i >= 0xdab528 && i < 0xdab52c) || i === 0x143426c || (i >= 0x1f5f79c && i < 0x1f5f7a4) || (i >= 0x1eee7f0 && i < 0x1eee7f4) || (i >= 0x29ce544 && i < 0x29ce548) || (i >= 0x1dd7c6c && i < 0x1dd7c70) || (i >= 0x290c870 && i < 0x290c874) || (i >= 0x2a98a78 && i < 0x2a98a7c) || (i >= 0xf81a9c && i < 0xf81aa0) || (i >= 0xfcc078 && i < 0xfcc07c) || sharing.some((at) => i >= at && i < at + 4))).toBe(true);
    // The new call must destroy the optional session, and the branch must reach local bootstrap.
    const target = (offset: number): number => {
      const immediate = patched.readUInt32LE(offset) & 0x3ffffff;
      const signed = immediate & 0x2000000 ? immediate - 0x4000000 : immediate;
      return offset + signed * 4;
    };
    expect(target(0x2a75758)).toBe(0x733c);
    expect(target(0x2a7575c)).toBe(0x2a75868);
    // Saved icons: only the last step of the no-session path changes, and the bridge rejoins at the function's return.
    expect(target(0x2dd24ac)).toBe(savedIconsBridgeOffset);
    expect(target(savedIconsBridgeOffset + 0x10)).toBe(0x5134);
    expect(target(savedIconsBridgeOffset + 0x30)).toBe(target(0x2dd4a04)); // the same allocation and enum tag calls
    expect(target(savedIconsBridgeOffset + 0x54)).toBe(target(0x2dd4a34)); // as Arc's own sender, with the same tag
    expect(patched.readUInt32LE(savedIconsBridgeOffset + 0x50)).toBe(original.readUInt32LE(0x2dd4a30));
    expect(target(savedIconsBridgeOffset + 0x58)).toBe(0x2dd27b0);
    expect(savedIconsBridge.length).toBe(0x5c);
    // The quit warning: one skipped account check.
    expect(patched.readUInt32LE(0x23113c)).toBe(0xd503201f);
    // The command bar's most visited sites: built without the signed-in flag, and sent at once instead of after 1 s.
    expect(patched.readUInt32LE(0x11b52c)).toBe(0xd503201f);
    expect(patched.readUInt32LE(0x11b564)).toBe(0x52800000);
    expect(savedIconsBridgeOffset).toBeGreaterThanOrEqual(littleArcBridgeOffset + littleArcBridge.length);
    expect(savedIconsBridgeOffset + savedIconsBridge.length).toBeLessThanOrEqual(0x4154000);
    // Little Arc: which window takes a link, and whether it's replaced, are asked of the dylib by name; without it the
    // code goes on as Arc's.
    expect(target(0x2a7cc08)).toBe(littleArcBridgeOffset);
    expect(patched.readUInt32LE(littleArcBridgeOffset)).toBe(original.readUInt32LE(0x2a7cc08));
    expect(target(littleArcBridgeOffset + 3 * 4)).toBe(0x35ad624); // dlsym stub
    expect(target(littleArcBridgeOffset + 7 * 4)).toBe(0x227b774);
    expect(target(littleArcBridgeOffset + 18 * 4)).toBe(0x8314);
    expect(target(littleArcBridgeOffset + 20 * 4)).toBe(0x2a7cbe0);
    expect(target(littleArcBridgeOffset + 22 * 4)).toBe(0x2a7cc0c);
    expect(target(0x2a7b68c)).toBe(littleArcBridgeOffset + 23 * 4);
    expect(target(littleArcBridgeOffset + 24 * 4)).toBe(0x2a7b690);
    expect(target(littleArcBridgeOffset + 27 * 4)).toBe(0x35ad624);
    expect(target(littleArcBridgeOffset + 32 * 4)).toBe(0x2a7b6e0);
    // Two calls of Arc's go through the bridge and still happen: the merge of the steps, and fitting the frame.
    expect([0x2a7b9fc, 0x2bfa2c].map((site) => patched.readUInt32LE(site) >>> 26)).toEqual([0x25, 0x25]);
    expect([0x2a7b9fc, 0x2bfa2c].map(target)).toEqual([littleArcBridgeOffset + 34 * 4, littleArcBridgeOffset + 50 * 4]);
    expect([39, 49, 52, 57].map((index) => target(littleArcBridgeOffset + index * 4))).toEqual([0x35ad624, 0x2a1fc9c, 0x1705c2c, 0x35ad624]);
    // Conditional branches and adr: signed 19-bit distances in instructions.
    const near = (index: number): number => index + ((patched.readInt32LE(littleArcBridgeOffset + index * 4) << 8) >> 13);
    expect([4, 14, 23, 28, 30, 40, 61].map(near)).toEqual([22, 22, 25, 32, 24, 47, 65]);
    const named = (index: number): string => {
      const start = littleArcBridgeOffset + near(index) * 4;
      return patched.toString("ascii", start, patched.indexOf(0, start));
    };
    expect([1, 25, 37, 55].map(named)).toEqual([littleArcDecisionName, littleArcReplaceName, littleArcCloseName, littleArcFrameName]);
    const mod = readFileSync(join(import.meta.dir, "../mods/hello/ArcMod.m"), "utf8");
    for (const name of [littleArcDecisionName, littleArcReplaceName, littleArcCloseName, littleArcFrameName]) expect(mod).toMatch(new RegExp(`visibility\\("default"\\), used\\)\\) (long|void|NSRect) ${name}\\(`));
    expect(original.subarray(littleArcBridgeOffset, littleArcBridgeOffset + littleArcBridge.length).every((byte) => byte === 0)).toBe(true);
    // In __TEXT's file-backed padding: after the last section (__eh_frame ends 0x41526d8), before the segment's end.
    expect(littleArcBridgeOffset).toBeGreaterThanOrEqual(0x41526d8);
    expect(littleArcBridgeOffset + littleArcBridge.length).toBeLessThanOrEqual(0x4154000);
    // The adrp+add target: the metadata the destroy helper takes.
    const adrpAdd = (offset: number): number => {
      const adrp = patched.readUInt32LE(offset), add = patched.readUInt32LE(offset + 4);
      const immediate = ((adrp >>> 29) & 3) | (((adrp >>> 5) & 0x7ffff) << 2);
      const pages = immediate & 0x100000 ? immediate - 0x200000 : immediate;
      return (offset & ~0xfff) + pages * 4096 + ((add >>> 10) & 0xfff);
    };
    expect(adrpAdd(littleArcBridgeOffset + 15 * 4)).toBe(0x2264844);
    expect(target(0x1af800)).toBe(0x1af868);
    expect(target(0x31cb04)).toBe(0x31cb50);
    expect(target(0x1f5f7a0)).toBe(0x1f5f89c);
    expect(target(0x313cd0)).toBe(shortcutBridgeOffset);
    expect(target(0x2a3ade8)).toBe(localCloseBridgeOffset);
    expect(target(localCloseBridgeOffset + 4)).toBe(0x2a3adec);
    expect(target(localCloseBridgeOffset + 40)).toBe(0x2a3adec);
    expect(target(shortcutBridgeOffset + 28)).toBe(0x733c);
    expect(target(shortcutBridgeOffset + 40)).toBe(0x35ad624);
    expect(target(shortcutBridgeOffset + 68)).toBe(0x313d0c);
    expect(target(shortcutBridgeOffset + 76)).toBe(0x313e74);
    expect(patched.subarray(0x31caf4, 0x31cb04)).toEqual(original.subarray(0x31caf4, 0x31cb04));
    expect(patched.subarray(0x2a7cb58, 0x2a7cb60)).toEqual(original.subarray(0x2a7cb58, 0x2a7cb60));
  });

  test("local close fallback keeps native cleanup and every global account getter intact", () => {
    expect(patched.subarray(0x2a3add4, 0x2a3ade8)).toEqual(original.subarray(0x2a3add4, 0x2a3ade8));
    expect(patched.subarray(0x2a3adec, 0x2a3b7a8)).toEqual(original.subarray(0x2a3adec, 0x2a3b7a8));
    expect(patched.subarray(0x16f1c0, 0x16f324)).toEqual(original.subarray(0x16f1c0, 0x16f324));
    expect(localCloseBridge.readUInt32LE(0)).toBe(0xb4000041);
    expect(localCloseBridgeOffset + localCloseBridge.length).toBeLessThanOrEqual(0x3138);
  });

  test("sharing that needs an account is left out of each menu on a path Arc has itself", () => {
    const target = (image: Buffer, offset: number): number => offset + ((image.readUInt32LE(offset) << 6) >> 6) * 4;
    const nop = 0xd503201f;
    // The address bar: Arc's own branch for a tab outside a split view, now always taken.
    expect(original.readUInt32LE(0x78fac)).toBe(0x360003a0); // tbz w0, #0, +0x74
    expect(target(patched, 0x78fac)).toBe(0x78fac + 0x74);
    // Several tabs: falls into the code that returns no item, which ends in the same return.
    expect(patched.readUInt32LE(0x2e9a2d8)).toBe(nop);
    expect(target(patched, 0x2e9a2e0)).toBe(0x2e8bb44);
    // A split view in the sidebar: falls into Arc's branch over the item and its line.
    expect(patched.readUInt32LE(0x2e9d674)).toBe(nop);
    expect(target(patched, 0x2e9d67c)).toBe(0x2e9d934);
    // A folder and a space: only the copies into the menu's list go (100944cc8); freeing the item stays.
    for (const [copy, free] of [[0x2e84674, 0x2e84690], [0x2e8474c, 0x2e84764], [0x2ea9b9c, 0x2ea9bc0], [0x2ea9d4c, 0x2ea9d5c]] as const) {
      expect(target(original, copy)).toBe(0x944cc8);
      expect(patched.readUInt32LE(copy)).toBe(nop);
      expect(target(patched, free)).toBe(0x733c);
    }
    // A split view's pane: its list of items stays as it is, without the separator (0) and copyLink (7 or 8, by the
    // split's direction) that Arc adds at the end. The list is returned from the slot it was stored in.
    expect(target(original, 0xf59e4)).toBe(0x2b885c);
    expect(patched.readUInt32LE(0xf59e4)).toBe(nop);
    expect(patched.readUInt32LE(0xf59e8)).toBe(0xf94007e0); // ldr x0, [sp, #8]
    expect(original.subarray(0x44b6f08, 0x44b6f0a).toString("hex")).toBe("0008");
    expect(original.subarray(0x44b6f38, 0x44b6f3a).toString("hex")).toBe("0007");
  });

  test("app icons are available without an account; the signed-in availability rules are unchanged", () => {
    expect(patched.readUInt32LE(0x1eee7f0)).toBe(0x52800000);
    expect(original.readUInt32LE(0x1eee7f0)).toBe(0x1a9f07e0);
    expect(patched.subarray(0x1eee6d4, 0x1eee7f0)).toEqual(original.subarray(0x1eee6d4, 0x1eee7f0));
    expect(patched.subarray(0x1eee7f4, 0x1eee9ac)).toEqual(original.subarray(0x1eee7f4, 0x1eee9ac));
  });

  test("Tidy Tabs and Tidy Tab Titles drop only their rollout flags and their own account requirement", () => {
    for (const gate of [0x29ce544, 0x290c870, 0x2a98a78]) {
      expect(original.readUInt32LE(gate) >>> 24).toBe(0x36); // tbz wN, #0: skip when the flag is off
      expect(patched.readUInt32LE(gate)).toBe(0xd503201f); // nop
    }
    expect(patched.subarray(0x29ce548, 0x29ce550)).toEqual(original.subarray(0x29ce548, 0x29ce550));
    // movz w9, #mask: one bit per AI feature that needs an account token. renamePinnedTabs is 0, groupTabs is 7.
    const mask = (bytes: Buffer): number => (bytes.readUInt32LE(0x1dd7c6c) >>> 5) & 0xffff;
    expect(patched.readUInt32LE(0x1dd7c6c) & ~(0xffff << 5)).toBe(original.readUInt32LE(0x1dd7c6c) & ~(0xffff << 5));
    expect(mask(original) ^ mask(patched)).toBe((1 << 7) | 1);
    expect(mask(original) & ((1 << 7) | 1)).toBe((1 << 7) | 1);
  });

  test("local saved-window restore preserves state destruction and native saved-data checks", () => {
    expect(patched.readUInt32LE(0x2ab2f48)).toBe(0xd503201f);
    expect(patched.subarray(0x2ab2f1c, 0x2ab2f48)).toEqual(original.subarray(0x2ab2f1c, 0x2ab2f48));
    expect(patched.subarray(0x2ab2f4c, 0x2ab3410)).toEqual(original.subarray(0x2ab2f4c, 0x2ab3410));
    expect(patched.subarray(0x2a4f2a0, 0x2a4f36c)).toEqual(original.subarray(0x2a4f2a0, 0x2a4f36c));
  });

  test("shortcut bridge preserves shared state-failure cleanup and the first original instruction", () => {
    expect(patched.subarray(0x313cd4, 0x313d0c)).toEqual(original.subarray(0x313cd4, 0x313d0c));
    expect(patched.subarray(0x314840, 0x314858)).toEqual(original.subarray(0x314840, 0x314858));
    expect(patched.subarray(0x3138, 0x3150)).toEqual(original.subarray(0x3138, 0x3150));
    expect(patched.subarray(shortcutBridgeOffset, shortcutBridgeOffset + shortcutBridge.length)).toEqual(shortcutBridge);
    expect(shortcutBridge.subarray(80, 80 + shortcutBridgeSymbol.length).toString()).toBe(shortcutBridgeSymbol);
    expect(shortcutBridge.readUInt32LE(0)).toBe(0xa9bf7bfd);
    expect(shortcutBridge.readUInt32LE(64)).toBe(0xa8c17bfd);
    expect(shortcutBridge.readUInt32LE(72)).toBe(0xa8c17bfd);
    expect(shortcutBridge.readUInt32LE(52)).toBe(0xf9413e60); // original NSMenuItem stack slot
  });

  test("Settings completes only the CloudKit status effect through the existing native continuation", () => {
    expect(patched.readUInt32LE(0x1f5f79c)).toBe(0xf90082df); // str xzr,[x22,#0x100], couldNotDetermine
    expect(patched.subarray(0x1f5f7a4, 0x1f5f89c)).toEqual(original.subarray(0x1f5f7a4, 0x1f5f89c));
    expect(patched.subarray(0x1f5f89c, 0x1f5f8ec)).toEqual(original.subarray(0x1f5f89c, 0x1f5f8ec));
  });

  test("preserves the Foundation indirect-result ABI and LDConfig's other defaults", () => {
    expect(patched.readUInt32LE(0xdab528)).toBe(0xf900011f); // str xzr,[x8], eight-byte OptionSet
    expect(patched.subarray(0xdab520, 0xdab528)).toEqual(original.subarray(0xdab520, 0xdab528));
    expect(patched.subarray(0xdab52c, 0xdab534)).toEqual(original.subarray(0xdab52c, 0xdab534));
    expect(patched.readUInt32LE(0x143426c)).toBe(0x38286abf); // only startOnline's store becomes false
    expect(patched.subarray(0x143425c, 0x143426c)).toEqual(original.subarray(0x143425c, 0x143426c));
    expect(patched.subarray(0x1434270, 0x143427c)).toEqual(original.subarray(0x1434270, 0x143427c));
    expect(patched.readUInt32LE(0xf81a9c)).toBe(0xd503201f); // nop SentrySDK.startWithConfigureOptions:
    expect(patched.subarray(0xf81a90, 0xf81a9c)).toEqual(original.subarray(0xf81a90, 0xf81a9c));
    expect(patched.subarray(0xf81aa0, 0xf81aa8)).toEqual(original.subarray(0xf81aa0, 0xf81aa8));
    // AnalyticsClient.liveValue branches to Arc's built-in no-op initializer (0x100fcde50).
    expect(patched.readUInt32LE(0xfcc078)).toBe(0x94000776);
    expect(patched.subarray(0xfcc068, 0xfcc078)).toEqual(original.subarray(0xfcc068, 0xfcc078));
    expect(patched.subarray(0xfcc07c, 0xfcc084)).toEqual(original.subarray(0xfcc07c, 0xfcc084));
  });

  test("ArcSidebar.m's address for Arc's item menu is the second entry of its table", () => {
    const source = readFileSync(join(import.meta.dir, "../mods/local/ArcSidebar.m"), "utf8");
    const [, table, build] = /kMenuTable = (0x[0-9a-f]+), kMenuFunction = (0x[0-9a-f]+)/.exec(source) ?? [];
    expect([table, build]).toEqual(["0x104172180", "0x1001835bc"]);
    // A pointer the loader fills in: the low 36 bits are the target, from the start of the image. __DATA_CONST lies at the same distance in the file.
    const entry = patched.readBigUInt64LE(Number(BigInt(table ?? "") - 0x100000000n) + 8);
    expect(0x100000000n + (entry & 0xfffffffffn)).toBe(BigInt(build ?? ""));
  });

  test("is idempotent", () => expect(patchLocalMode(patched)).toEqual(patched));

  test("rejects another version without mutating its bytes", () => {
    const mismatch = Buffer.from(original);
    mismatch[0x2a75744] = 1;
    const digest = Bun.hash(mismatch);
    expect(() => patchLocalMode(mismatch)).toThrow("fingerprint mismatch");
    expect(Bun.hash(mismatch)).toBe(digest);
  });

  test("rejects drift in either performance fingerprint", () => {
    for (const offset of [0xdab524, 0x2dd2494, 0x1434264, 0xf81a9c, 0xfcc078, 0x313cd0, 0x2a3ade8, 0x2ab2f48]) {
      const mismatch = Buffer.from(original);
      mismatch[offset] = 0;
      const digest = Bun.hash(mismatch);
      expect(() => patchLocalMode(mismatch)).toThrow("fingerprint mismatch");
      expect(Bun.hash(mismatch)).toBe(digest);
    }
  });

  test("refuses occupied header padding without changing input", () => {
    const occupied = Buffer.from(original);
    occupied[shortcutBridgeOffset] = 1;
    const digest = Bun.hash(occupied);
    expect(() => patchLocalMode(occupied)).toThrow("fingerprint mismatch");
    expect(Bun.hash(occupied)).toBe(digest);
  });

  test("rejects wrong architecture and truncated input", () => {
    const wrongArchitecture = Buffer.from(original);
    wrongArchitecture.writeUInt32LE(7, 4);
    expect(() => patchLocalMode(wrongArchitecture)).toThrow("thin arm64");
    expect(() => patchLocalMode(original.subarray(0, 32))).toThrow("truncated");
  });
});

test("Chromium keeps shared Firebase/web backends available to ordinary websites", () => {
  expect(hostResolverRules).toContain("MAP *.arc.net ~NOTFOUND");
  expect(hostResolverRules).toContain("MAP *.browserinternal.com ~NOTFOUND");
  // Websites use Filestack for their own uploads, and people may want to open Dia's site.
  expect(hostResolverRules).not.toMatch(/firebase|firestore|identitytoolkit|securetoken|launchdarkly|segment|sentry|filestack|diabrowser\.com/);
});
