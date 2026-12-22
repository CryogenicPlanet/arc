// Menu items that may be greyed out, and why. "every menu" (entries.ts) fails for any other, so a command that Arc only
// allows with an account shows up the first time a menu has it.
export type MenuState = "a favorite selected" | "a pinned tab selected" | "a pinned tab in a folder selected" | "a normal tab selected" | "a split view" | "Little Arc in front" | "an incognito window in front" | "no window open";
type Off = { readonly items: RegExp; readonly states?: readonly MenuState[]; readonly menu?: RegExp; readonly reason: string };

const mayBeOff: readonly Off[] = [];
export const offReason = (state: MenuState, menu: string, path: string): string | undefined =>
  mayBeOff.find((off) => off.items.test(path) && (off.states?.includes(state) ?? true) && (off.menu?.test(menu) ?? true))?.reason;
