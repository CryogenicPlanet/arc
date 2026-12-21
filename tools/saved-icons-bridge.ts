// Arc 1.168.0: local work that Arc starts only while signing in.
//
// Saved sidebar icons: Arc keeps each tab's icon on disk
// (SidebarItemsFaviconCache) but asks for them (AppAction.appSidebar(.fetchStoredFavicons)) only while signing in, so
// without an account every tab that isn't loaded shows a grey square. The function at 0x102dd2254 returns the actions to
// run at launch, and an empty list when there is no session. On that path only, the bridge returns a list with that one
// action. It reads local files; no session, account or sync state is touched.
//
// Don't add .indexSearchClient (the command bar's most visited sites) here: as a launch action it runs before windows
// are restored, so the last open tab comes back late or not at all. tools/patch-local-mode.ts sends it where the network
// process connects, with no delay.
export const savedIconsSite = 0x102dd2494n;
export const savedIconsBridgeAddress = 0x104153e80n;

// The site: destroy the nil Optional<AuthSession>, x27 = the empty array, go to the return at 0x102dd27b0.
export const savedIconsOriginal = Buffer.from("41c100f021800991e25100f042c02c91e00313aaa5d34897bb9c00b07b2b43f9bf000014", "hex");
export const savedIconsReplacement = Buffer.from(savedIconsOriginal);
savedIconsReplacement.writeUInt32LE(0x14000000 | Number((savedIconsBridgeAddress - (savedIconsSite + 24n)) / 4n), 24); // b bridge

// Placed after the Little Arc bridge, in the zero padding at the end of __TEXT. x21 (AppAction's type) and [x29, #-0x58]
// (its value witness table) were set at the function's start, and the function's own list below 0x102dd23b4 uses them.
export const savedIconsBridge = Buffer.from([
  "402500d000800191", // x0 = 0x1045fd060, the array storage's metadata cache
  "e1b5ffb021402591", // x1 = 0x103810950, its mangled name
  "a9c4fa96", //         bl 0x100005134: the type of [AppAction]'s storage
  "a8835af8", //         ldur x8, [x29, #-0x58]
  "092540f9", //         ldr x9, [x8, #0x48]: an action's stride
  "08414139", //         ldrb w8, [x8, #0x50]: its alignment mask
  "0a810091", //         add x10, x8, #0x20
  "5301288a", //         bic x19, x10, x8: where the first element starts
  "6102098b", //         add x1, x19, x9: room for one
  "020940b2", //         orr x2, x8, #7
  "a669d197", //         bl swift_allocObject
  "fb0300aa", //         mov x27, x0: the function's result
  "28008052", //         mov w8, #1: count 1
  "49008052", //         mov w9, #2: capacity 1 (stored doubled)
  "082401a9", //         stp x8, x9, [x0, #0x10]
  "0000138b", //         add x0, x0, x19
  "1f0000f9", //         str xzr, [x0]: .fetchStoredFavicons
  "e10315aa", //         mov x1, x21
  "c2018052", //         mov w2, #0xe: .appSidebar
  "fc6ad197", //         bl swift_storeEnumTagMultiPayload
  "36fab117", //         b 0x102dd27b0: the function's return
].join(""), "hex");
