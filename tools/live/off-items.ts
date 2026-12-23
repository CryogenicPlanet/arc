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
const offElsewhere: readonly Off[] = [];

export const offReason = (state: MenuState, menu: string, path: string): string | undefined => {
  const bar = menu !== "menu bar" ? undefined
    : offInMenuBar.find((off) => off.on?.includes(state) !== true && off.items.some((item) => path === `${off.menu} > ${item}`))?.reason
      ?? (state === "an incognito window in front" && offInIncognito.includes(path) ? "off in an incognito window in Arc too" : undefined);
  return bar ?? offElsewhere.find((off) => off.items.test(path) && (off.states?.includes(state) ?? true) && (off.menu?.test(menu) ?? true))?.reason;
};
