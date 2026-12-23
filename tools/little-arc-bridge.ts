// Arc 1.168.0: Little Arc reuse as a setting. For each link that opens in Little Arc, Arc asks every open window
// "can you take it?" and gets yes only from one that already shows the same link. ArcMod asks its own dylib instead
// (ArcModLittleArcForRequest in mods/hello/ArcMod.m), after Arc's own checks that the window is a Little Arc and not a
// site's popup.
//
// Arc's yes means "add the link to that window", as a new item in a sidebar Little Arc never shows, so the page before
// it would keep running with no way back to it. Where a link replaces a page, the second site below takes the way Arc
// already has for a link in another profile: close that Little Arc, then open one for the link. The third site is where
// those two steps are handed over, so the dylib can leave out the first when the page has something to lose. The fourth
// is where Arc puts a new Little Arc 30 points off another one.
//
// All four branch to code in the zero padding at the end of the __TEXT segment (after __eh_frame). It finds the
// dylib's functions with dlsym; without them, Arc's own behavior stays.
export const littleArcDecisionSite = 0x102a7cc08n;
export const littleArcReplaceSite = 0x102a7b68cn;
export const littleArcCloseSite = 0x102a7b9fcn;
export const littleArcFrameSite = 0x1002c20ecn;
export const littleArcBridgeAddress = 0x104153c00n;
export const littleArcDecisionName = "ArcModLittleArcForRequest";
export const littleArcReplaceName = "ArcModLittleArcReplaces";
export const littleArcCloseName = "ArcModLittleArcCloses";
export const littleArcFrameName = "ArcModLittleArcFrame";

const DLSYM_STUB = 0x1035ad624n;
const SESSION_TYPE = 0x10227b774n; // LittleBrowserSession's metadata accessor
const MERGE_EFFECTS = 0x102a1fc9cn;
const OFFSET_RECT = 0x1035ac214n; // CGRectOffset's stub
const WINDOW_STATE_TYPE = 0x102264844n; // PersistedLittleBrowserState's, which the destroy helper takes
const DESTROY = 0x100008314n;
const DECISION_END = 0x102a7cbe0n; // returns w8
const REPLACE_PATH = 0x102a7b690n; // close the window, open a new one
const KEEP_PATH = 0x102a7b6e0n;

// The sites' original bytes, with enough around them to recognize the code.
export const littleArcDecisionOriginal = Buffer.from("7403168bb60358f8e80316aa8be3df97", "hex");
export const littleArcReplaceOriginal = Buffer.from("1f040071fb0314aaf40317aaa1020054", "hex");
export const littleArcCloseOriginal = Buffer.from("e00316aa532e569768b240f9e00317aaa890fe97", "hex");
export const littleArcFrameOriginal = Buffer.from("e00314aab0e8cb9404d0671e05d0771e4aa8cb94", "hex");

const branch = (from: bigint, to: bigint, link = false): number => {
  const delta = to - from;
  if (delta % 4n !== 0n || delta < -(1n << 27n) || delta >= (1n << 27n)) throw new Error("Little Arc bridge branch out of range");
  return ((link ? 0x94000000 : 0x14000000) | Number((delta / 4n) & 0x3ffffffn)) >>> 0;
};
// A conditional branch (b.cond, cbz, cbnz) inside the bridge: opcode bits, then the distance in instructions.
const near = (opcode: number, from: number, to: number): number => (opcode | (((to - from) & 0x7ffff) << 5)) >>> 0;
const adrpAdd = (register: number, pc: bigint, target: bigint): readonly number[] => {
  const pages = Number(BigInt.asUintN(21, ((target & ~0xfffn) - (pc & ~0xfffn)) / 4096n));
  return [
    (0x90000000 | ((pages & 0x3) << 29) | ((pages >>> 2) << 5) | register) >>> 0,
    (0x91000000 | (Number(target & 0xfffn) << 10) | (register << 5) | register) >>> 0,
  ];
};
const B_NE = 0x54000001;
const B_HI = 0x54000008;
const CBZ_X0 = 0xb4000000;
const CBZ_X9 = 0xb4000009;
const CBNZ_X0 = 0xb5000000;

const at = (index: number): bigint => littleArcBridgeAddress + BigInt(index * 4);
const REPLACE_START = 23;
const CLOSE_START = 34;
const FRAME_START = 50;
const DECISION_NAME = 68;
const REPLACE_NAME = 76;
const CLOSE_NAME = 84;
const FRAME_NAME = 92;
const adrX1 = (from: number, to: number): number => near(0x10000001, from, to);

const instructions: readonly number[] = [
  // Which window takes the link. x20 becomes the window's entry point, as in the instruction the branch replaced;
  // x27 is a copy of the window's state, [x29-0x60] the entry point's type and [x29-0xb0] the link's entry point.
  0x8b160374, // add x20, x27, x22
  adrX1(1, DECISION_NAME),
  0x92800020, // mov x0, #-2 (RTLD_DEFAULT)
  branch(at(3), DLSYM_STUB, true),
  near(CBZ_X0, 4, 22),
  0xaa0003f6, // mov x22, x0 (the site reloads x22 next)
  0xd2800000, // mov x0, #0
  branch(at(7), SESSION_TYPE, true),
  0xaa1403e1, // mov x1, x20
  0xf85a03a2, // ldur x2, [x29, #-0x60]
  0xf85503a3, // ldur x3, [x29, #-0xb0]
  0xd63f02c0, // blr x22
  0xaa0003f6, // mov x22, x0
  0xf10006df, // cmp x22, #1
  near(B_HI, 14, 22), // 2: Arc's own check
  ...adrpAdd(1, at(15), WINDOW_STATE_TYPE), // 0 no, 1 yes: destroy the copy, as Arc does before it answers
  0xaa1b03e0, // mov x0, x27
  branch(at(18), DESTROY, true),
  0x2a1603e8, // mov w8, w22
  branch(at(20), DECISION_END),
  0xd503201f, // nop
  branch(at(22), littleArcDecisionSite + 4n),
  // Whether the window that said yes is replaced. The flags are Arc's: equal means it takes the replacing path anyway.
  near(B_NE, 23, 25),
  branch(at(24), REPLACE_PATH),
  adrX1(25, REPLACE_NAME),
  0x92800020, // mov x0, #-2
  branch(at(27), DLSYM_STUB, true),
  near(CBZ_X0, 28, 32),
  0xd63f0000, // blr x0
  near(CBNZ_X0, 30, 24),
  0xd503201f, // nop
  branch(at(32), KEEP_PATH),
  0xd503201f, // nop
  // Arc's call, with x0 (the array of the two steps) and x8 (where the result goes) as they were. x24 is the array's first
  // element, [x19+0x168] the distance to the next, and [x19+0x3c0] the ID of the window to close.
  0xa9be7bfd, // stp x29, x30, [sp, #-0x20]!
  0x910003fd, // mov x29, sp
  0xa90123e0, // stp x0, x8, [sp, #0x10]
  adrX1(37, CLOSE_NAME),
  0x92800020, // mov x0, #-2
  branch(at(39), DLSYM_STUB, true),
  near(CBZ_X0, 40, 47),
  0xaa0003e9, // mov x9, x0
  0xf9400be0, // ldr x0, [sp, #0x10]
  0xaa1803e1, // mov x1, x24
  0xf940b662, // ldr x2, [x19, #0x168]
  0x910f0263, // add x3, x19, #0x3c0
  0xd63f0120, // blr x9
  0xa94123e0, // ldp x0, x8, [sp, #0x10]
  0xa8c27bfd, // ldp x29, x30, [sp], #0x20
  branch(at(49), MERGE_EFFECTS), // returns to Arc's code
  // Arc's call, then the dylib's answer for the frame it gave (d0-d3). x23 is the new window, x20 the other one.
  0xa9bd7bfd, // stp x29, x30, [sp, #-0x30]!
  0x910003fd, // mov x29, sp
  branch(at(52), OFFSET_RECT, true),
  0x6d0107e0, // stp d0, d1, [sp, #0x10]
  0x6d020fe2, // stp d2, d3, [sp, #0x20]
  adrX1(55, FRAME_NAME),
  0x92800020, // mov x0, #-2
  branch(at(57), DLSYM_STUB, true),
  0xaa0003e9, // mov x9, x0
  0x6d4107e0, // ldp d0, d1, [sp, #0x10]
  0x6d420fe2, // ldp d2, d3, [sp, #0x20]
  near(CBZ_X9, 61, 65),
  0xaa1703e0, // mov x0, x23
  0xaa1403e1, // mov x1, x20
  0xd63f0120, // blr x9
  0xa8c37bfd, // ldp x29, x30, [sp], #0x30
  0xd65f03c0, // ret
  0xd503201f, // nop
];
if (instructions.length !== DECISION_NAME) throw new Error("Little Arc bridge layout changed");
if ([littleArcDecisionName, littleArcReplaceName, littleArcCloseName, littleArcFrameName].some((name) => name.length >= 32)) throw new Error("Little Arc function name too long");

export const littleArcBridge = Buffer.alloc((FRAME_NAME + 8) * 4);
instructions.forEach((instruction, i) => littleArcBridge.writeUInt32LE(instruction, i * 4));
littleArcBridge.write(littleArcDecisionName, DECISION_NAME * 4, "ascii");
littleArcBridge.write(littleArcReplaceName, REPLACE_NAME * 4, "ascii");
littleArcBridge.write(littleArcCloseName, CLOSE_NAME * 4, "ascii");
littleArcBridge.write(littleArcFrameName, FRAME_NAME * 4, "ascii");

export const littleArcDecisionReplacement = Buffer.from(littleArcDecisionOriginal);
littleArcDecisionReplacement.writeUInt32LE(branch(littleArcDecisionSite, littleArcBridgeAddress), 0);
// This site's fingerprint starts three instructions before the branch.
export const littleArcReplaceReplacement = Buffer.from(littleArcReplaceOriginal);
littleArcReplaceReplacement.writeUInt32LE(branch(littleArcReplaceSite, at(REPLACE_START)), 12);
// And four before these calls.
export const littleArcCloseReplacement = Buffer.from(littleArcCloseOriginal);
littleArcCloseReplacement.writeUInt32LE(branch(littleArcCloseSite, at(CLOSE_START), true), 16);
export const littleArcFrameReplacement = Buffer.from(littleArcFrameOriginal);
littleArcFrameReplacement.writeUInt32LE(branch(littleArcFrameSite, at(FRAME_START), true), 16);
