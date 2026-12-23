// Menu items that may be greyed out, and why. "menu bar" (checks.ts) and "every menu" (entries.ts) fail for any other, so a
// command that Arc only allows with an account shows up the first time a menu has it.
export type MenuState = "a favorite selected" | "a pinned tab selected" | "a pinned tab in a folder selected" | "a normal tab selected" | "a split view" | "Little Arc in front" | "an incognito window in front" | "no window open";

// Off in the menu bar with a new tab and an ordinary page. "menu bar items that do or need something" turns on the ones
// that only need the page or tab to change. `on`: where they have what they need, so they may not be off.
export const offInMenuBar: readonly { readonly reason: string; readonly menu: string; readonly items: readonly string[]; readonly on?: readonly MenuState[] }[] = [
  { reason: "needs a closed tab", menu: "File", items: ["Restore Last Closed Tab"] },
  { reason: "needs an archived tab", menu: "Archive", items: ["Clear Archive"] },
  { reason: "needs a page to go back or forward to", menu: "Archive", items: ["Go Back", "Go Forward"] },
  { reason: "needs a zoomed page", menu: "View", items: ["Zoom to Actual Size"] },
  { reason: "needs a split view", menu: "View", items: ["Close this Split Pane", "Separate Page from Split View", "Expand Current Split"], on: ["a split view"] },
  { reason: "needs a page that is still loading", menu: "View", items: ["Stop Loading"] },
  { reason: "needs selected text in the page", menu: "Edit", items: ["Copy URL as Quote"] },
  { reason: "needs selected text in the page and the find bar", menu: "Edit > Find", items: ["Use Selection to Find"] },
  { reason: "needs text in a field with the keyboard", menu: "Edit > Transformations", items: ["Make Upper Case", "Make Lower Case", "Capitalize"] },
  { reason: "needs text in a field with the keyboard", menu: "Edit > Substitutions", items: ["Smart Quotes", "Smart Dashes", "Text Replacement"] },
  { reason: "needs the find bar", menu: "Edit > Find", items: ["Find Next", "Find Previous"] },
  { reason: "only for macOS text fields", menu: "Edit > Find", items: ["Find and Replace", "Jump to Selection"] },
  { reason: "only for macOS text fields", menu: "Edit > Spelling and Grammar", items: ["Check Grammar With Spelling", "Correct Spelling Automatically"] },
  { reason: "only for macOS text fields", menu: "Edit > Substitutions", items: ["Smart Copy/Paste", "Smart Links", "Data Detectors"] },
  { reason: "only for macOS text fields", menu: "Edit > Format > Font", items: ["Bold", "Italic"] },
  { reason: "needs a second Space", menu: "Spaces", items: ["Next Space", "Previous Space", "Manage Spaces…"] },
  { reason: "needs a pinned tab that has left its page", menu: "Tabs", items: ["Reset all tabs in this Space"] },
  { reason: "needs an Arc account", menu: "File", items: ["New Note", "New Easel", "Send to Dia"] },
  { reason: "needs an Arc account", menu: "Window", items: ["View Easels & Notes", "View Boosts"] },
  { reason: "needs another app that is hidden", menu: "Arc", items: ["Show All"] },
  { reason: "is a heading", menu: "View > Appearance", items: ["Websites, Easels, and Notes will use:"] },
  { reason: "is for the everyday app only", menu: "ArcMod", items: ["Rename App…"] },
];
// Off or gone while an incognito window is in front, with Arc's own engine too (compared on 2026-12-22).
export const offInIncognito: readonly string[] = ["File > New Profile", "View > Collapse Pinned Tabs", "Spaces > New Space…", "Spaces > Edit Theme…", "Spaces > Rename Space", "Spaces > Change Profile", "Spaces > Space 1",
  "Tabs > Pin Tab", "Tabs > New Folder…", "Tabs > Clear Today", "Archive > View Archive…", "Extensions > Add Extension…", "Extensions > Manage Extensions…", "Window > Open Library…", "Window > View Downloads…", "Window > View Media…"];

// Off only in some states, or in other menus: the Dock's, and those of a right click.
type Off = { readonly items: RegExp; readonly states?: readonly MenuState[]; readonly menu?: RegExp; readonly reason: string };
const bar = /^menu bar$/;
const tabSelected: readonly MenuState[] = ["a favorite selected", "a pinned tab selected", "a pinned tab in a folder selected"];
const offElsewhere: readonly Off[] = [
  // The menu bar, in every state.
  { menu: bar, items: /^Help > (Contact the Team|Visit Help Center|Troubleshooting > Record Trace)$/, reason: "belongs to Arc's services, so ArcMod refuses it on purpose (incidents/2026-12-22-dock-menu-new-window-greyed-out.md)" },
  { menu: bar, items: /^Help > (Release Notes|Export Arc Notes)$/, reason: "belongs to Arc's services (notes/shortcut-audit.md)" },
  { menu: bar, items: /^ArcMod > (Import from Arc…|Check for Updates…|Check for Updates Automatically)$/, reason: "is for the everyday app only" },
  { menu: bar, items: /^ArcMod > Show MOD Badge on Arc's Icons$/, reason: "needs one of Arc's own icons" },
  { menu: bar, items: /^Edit > (AutoFill > (Contact…|Passwords…)|Start Dictation)$/, reason: "macOS adds it for a text field with the keyboard" },
  // The menu bar, by what is selected or in front. Arc's validator looks at the window for these, not at the account.
  { menu: bar, states: tabSelected, items: /^Tabs > Clear Today$/, reason: "needs a normal tab" },
  { menu: bar, states: ["a favorite selected"], items: /^Tabs > Pin\/Unpin Tab$/, reason: "Arc pins and unpins only pinned and normal tabs (0x10031312c)" },
  { menu: bar, states: ["Little Arc in front"], reason: "Little Arc has no sidebar, spaces or split view", items: new RegExp(`^(${[
    "View > (Hide Sidebar|Collapse Pinned Tabs|Add Split View)", "Spaces > (New Space…|Edit Theme…|Rename Space|Space 1)",
    "Tabs > (Pin Tab|New Folder…|Next Tab|Previous Tab|Reveal Tab in Sidebar|Clear Today)", "Archive > View Archive…", "Window > View Media…"].join("|")})$`) },
  { menu: bar, states: ["no window open"], reason: "needs a window", items: new RegExp(`^(${[
    "File > (Share…|Capture…|Capture Full Page|Capture in Portrait Mode|Save Page As|Print)",
    "Edit > (Undo|Redo|Cut|Copy URL|Copy URL as Markdown|Paste|Paste and Match Style|Delete|Select All|Find > Find…|Spelling and Grammar > (Check Document Now|Check Spelling While Typing)|Substitutions > Show Substitutions|Speech > Start Speaking|Format > Font > Underline)",
    "View > (Collapse Pinned Tabs|Refresh the Page|Add Split View|Cast|Developer > (View Source|Developer Tools|Inspect Elements|JavaScript Console|Network Inspector|Allow JavaScript from Apple Events))",
    "Spaces > (New Space…|Edit Theme…|Rename Space|Space 1)", "Tabs > (Pin Tab|New Folder…|Reveal Tab in Sidebar|Clear Today)", "Archive > View Archive…",
    "Extensions > (Add Extension…|Manage Extensions…)", "Window > (Open Library…|View Downloads…|View Media…|Bring All to Front)"].join("|")})$`) },
  // Any menu.
  { items: /(^|> )Speech > Stop Speaking$/, reason: "needs the Mac to be reading aloud" },
  // The menus of a right click.
  { items: /^Paste$/, reason: "needs something on the clipboard" },
  { items: /(^|> )Mute$/, reason: "needs a tab that plays sound" },
  { items: /^Edit Pinned Page > Replace Pinned URL with Current$/, reason: "needs a pinned tab that has left its page" },
  { items: /^Archive (Other Tabs|Tabs Below|Tabs Above)$/, states: ["a normal tab selected", "a split view", "an incognito window in front"], reason: "needs other normal tabs there" },
  { items: /^(Show media from:|Tab Options)$/, reason: "is a heading" },
];

export const offReason = (state: MenuState, menu: string, path: string): string | undefined => {
  const inBar = menu !== "menu bar" ? undefined
    : offInMenuBar.find((off) => off.on?.includes(state) !== true && off.items.some((item) => path === `${off.menu} > ${item}`))?.reason
      ?? (state === "an incognito window in front" && offInIncognito.includes(path) ? "off in an incognito window in Arc too" : undefined);
  return inBar ?? offElsewhere.find((off) => off.items.test(path) && (off.states?.includes(state) ?? true) && (off.menu?.test(menu) ?? true))?.reason;
};
