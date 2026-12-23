// Arc 1.168.0: Little Arc reuse as a setting. For each link that opens in Little Arc, Arc asks every open window
// "can you take it?" and gets yes only from one that already shows the same link. ArcMod asks its own dylib instead
// (ArcModLittleArcForRequest in mods/hello/ArcMod.m), after Arc's own checks that the window is a Little Arc and not a
// site's popup.
//
// Arc's yes means "add the link to that window", as a new item in a sidebar Little Arc never shows, so the page before
// it would keep running with no way back to it. Where a link replaces a page, the second site below takes the way Arc
// already has for a link in another profile: close that Little Arc, then open one for the link. The third site is the
// call that makes the session for a new Little Arc, where the dylib can say where the window goes.
//
// All three branch to code in the zero padding at the end of the __TEXT segment (after __eh_frame). It finds the
// dylib's functions with dlsym; without them, Arc's own behavior stays.
export const littleArcDecisionSite = 0x102a7cc08n;
export const littleArcReplaceSite = 0x102a7b68cn;
export const littleArcSessionSite = 0x102a7b424n;
export const littleArcBridgeAddress = 0x104153c00n;
export const littleArcDecisionName = "ArcModLittleArcForRequest";
export const littleArcReplaceName = "ArcModLittleArcReplaces";
export const littleArcPlaceName = "ArcModPlaceLittleArc";

const DLSYM_STUB = 0x1035ad624n;
const SESSION_TYPE = 0x10227b774n; // LittleBrowserSession's metadata accessor
const ENTRY_POINT_TYPE = 0x102275b50n; // LittleBrowserEntryPoint's
const DEFAULT_SIZE = 0x10227dd04n; // the address of a Little Arc's first size
const MAKE_SESSION = 0x102a7d260n;
const WINDOW_STATE_TYPE = 0x102264844n; // PersistedLittleBrowserState's, which the destroy helper takes
const DESTROY = 0x100008314n;
const DECISION_END = 0x102a7cbe0n; // returns w8
const REPLACE_PATH = 0x102a7b690n; // close the window, open a new one
const KEEP_PATH = 0x102a7b6e0n;

// The sites' original bytes, with enough around them to recognize the code.
export const littleArcDecisionOriginal = Buffer.from("7403168bb60358f8e80316aa8be3df97", "hex");
export const littleArcReplaceOriginal = Buffer.from("1f040071fb0314aaf40317aaa1020054", "hex");
export const littleArcSessionOriginal = Buffer.from("68d240f9f80308aae0031caa7cae40f98f070094", "hex");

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
const CBNZ_X0 = 0xb5000000;

const at = (index: number): bigint => littleArcBridgeAddress + BigInt(index * 4);
const REPLACE_START = 23;
const PLACE_START = 36;
const DECISION_NAME = 60;
const REPLACE_NAME = 68;
const PLACE_NAME = 76;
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
  near(CBZ_X0, 28, 34),
  0xaa0003e9, // mov x9, x0
  0xaa1803e0, // mov x0, x24 (the window's LittleBrowser.State)
  0xf940d261, // ldr x1, [x19, #0x1a0] (the session made for the link)
  0xd63f0120, // blr x9
  near(CBNZ_X0, 33, 24),
  branch(at(34), KEEP_PATH),
  0xd503201f, // nop
  // Arc's call, with its x0, x8 and x20 as they were; then where the window goes. The caller keeps the session's address.
  0xa9bd7bfd, // stp x29, x30, [sp, #-0x30]!
  0x910003fd, // mov x29, sp
  branch(at(38), MAKE_SESSION, true),
  adrX1(39, PLACE_NAME),
  0x92800020, // mov x0, #-2
  branch(at(41), DLSYM_STUB, true),
  near(CBZ_X0, 42, 56),
  0xf9000be0, // str x0, [sp, #0x10]
  0xd2800000, // mov x0, #0
  branch(at(45), SESSION_TYPE, true),
  0xf9000fe0, // str x0, [sp, #0x18]
  0xd2800000, // mov x0, #0
  branch(at(48), ENTRY_POINT_TYPE, true),
  0xf90013e0, // str x0, [sp, #0x20]
  branch(at(50), DEFAULT_SIZE, true),
  0xaa0003e3, // mov x3, x0
  0xf940d260, // ldr x0, [x19, #0x1a0]
  0xa94107e9, // ldp x9, x1, [sp, #0x10]
  0xf94013e2, // ldr x2, [sp, #0x20]
  0xd63f0120, // blr x9
  0xa8c37bfd, // ldp x29, x30, [sp], #0x30
  0xd65f03c0, // ret
  0xd503201f, 0xd503201f, // nop
];
if (instructions.length !== DECISION_NAME) throw new Error("Little Arc bridge layout changed");
if ([littleArcDecisionName, littleArcReplaceName, littleArcPlaceName].some((name) => name.length >= 32)) throw new Error("Little Arc function name too long");

export const littleArcBridge = Buffer.alloc((PLACE_NAME + 8) * 4);
instructions.forEach((instruction, i) => littleArcBridge.writeUInt32LE(instruction, i * 4));
littleArcBridge.write(littleArcDecisionName, DECISION_NAME * 4, "ascii");
littleArcBridge.write(littleArcReplaceName, REPLACE_NAME * 4, "ascii");
littleArcBridge.write(littleArcPlaceName, PLACE_NAME * 4, "ascii");

export const littleArcDecisionReplacement = Buffer.from(littleArcDecisionOriginal);
littleArcDecisionReplacement.writeUInt32LE(branch(littleArcDecisionSite, littleArcBridgeAddress), 0);
// This site's fingerprint starts three instructions before the branch.
export const littleArcReplaceReplacement = Buffer.from(littleArcReplaceOriginal);
littleArcReplaceReplacement.writeUInt32LE(branch(littleArcReplaceSite, at(REPLACE_START)), 12);
// And four before this call.
export const littleArcSessionReplacement = Buffer.from(littleArcSessionOriginal);
littleArcSessionReplacement.writeUInt32LE(branch(littleArcSessionSite, at(PLACE_START), true), 16);
