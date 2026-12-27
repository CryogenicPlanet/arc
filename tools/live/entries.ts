// Starts things in Arc by every way in that resources/entry-points.json lists, not only the one we'd think of.
// 1. "every menu": opens each menu Arc builds, in several states, and fails for a greyed-out item that isn't in
//    off-items.ts. 2. "same result by every route: …": one feature by all its routes. After each, every open tab still
//    has to work, also the one it started from. 3. Files, addresses, settings and AppleScript.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserWindows, clickLink, linkOpens, markOf, pdf, rightClick, selectTab, selectWithMouse, shownPage, splitIsShown, tabId, tabPlaces, unexpectedWindow, withPlaces, type Group, type TabPlace } from "./checks";
import { finalApp } from "../build-paths";
import { addEmptySpace, bundleId, closeTab, isVisible, lostByMacOS, openFromOutside, openTab, probe, quit, start, targets, tell, waitFor, watch, windows } from "./harness";
import menuInventory from "../../resources/shortcut-menu-inventory.json";
import { offReason, type MenuState } from "./off-items";
import type { Result } from "./results";

type Item = { readonly path: string; readonly enabled: boolean; readonly action: string; readonly target: string; readonly shortcut: string };
type Menu = { readonly on: string; readonly view: string; readonly items: readonly Item[] };
type Tab = { readonly id: string; readonly place: string; readonly url: string };
type Site = Parameters<Group["run"]>[0];

const script = async (source: string): Promise<{ readonly value: string; readonly error: string }> => {
  const reply = await probe({ do: "script", source: `tell application id "${bundleId}"\n${source}\nend tell` }, 10);
  return { value: String(reply?.value ?? ""), error: String(reply?.error ?? (reply === undefined ? "no answer" : "")) };
};
const tabs = async (): Promise<readonly Tab[]> => {
  const { value } = await script(`set found to {}\nrepeat with one in tabs of front window\nset end of found to (id of one) & "\t" & (location of one) & "\t" & (URL of one)\nend repeat\nset text item delimiters of AppleScript to linefeed\nreturn found as text`);
  return value.split(/[\r\n]+/).filter((line) => line !== "").map((line) => { const [id = "", place = "", url = ""] = line.split("\t"); return { id, place, url }; });
};
const press = async (item: string, menu = "bar"): Promise<boolean> => { const answer = await probe({ do: "press", item, menu }, 8); return answer?.pressed === true || answer?.pressed === 1; };
// Some items are never shown and only a key starts them, one of Arc's or one a person picks in Settings.
const pressKeyOnly = async (command: string): Promise<string | undefined> => {
  const answer = await probe({ do: "pressKeyOnly", command }, 8);
  return answer === undefined ? "no answer" : answer.error === undefined ? undefined : `${command} ${String(answer.error)}`;
};
const littleWindows = async (): Promise<number> => (await windows()).filter((window) => window.class === "Arc.LittleBrowserWindow").length;

// A person can select this tab, follow a link in it, find text in it and copy from it.
const tabWorks = async (tab: Tab, thorough: boolean): Promise<string | undefined> => {
  const name = `the ${tab.place} tab ${tab.url.replace(/^https?:\/\/[^/]+/, "")}`;
  await probe({ do: "focus" });
  await selectTab(tab.id);
  const page = await shownPage(tab.url.replace(/^https?:\/\/[^/]+/, ""));
  if (page === undefined) return `${name} doesn't come on screen`;
  try {
    const owned = await waitFor(async () => (await targets()).find((target) => target.id === page.target.id)?.type === "page" ? true : undefined, 3);
    if (owned === undefined) return `no window owns ${name}`;
    if (!tab.url.includes("/menu")) return undefined;
    if (thorough) {
      const words = await selectWithMouse(page);
      if (!words.includes("selected")) return `the check selected "${words}" in ${name}`;
      await probe({ do: "clipboard" });
      if (!await press("Edit > Copy")) return `Edit > Copy is off in ${name}`;
      const copied = await waitFor(async () => String((await probe({ do: "clipboard" }))?.text ?? "").trim() === words.trim() ? true : undefined, 3);
      if (copied === undefined) return `copying from ${name} does nothing`;
      const found = await findWorks();
      if (found !== undefined) return `${found} in ${name}`;
    }
    if (!await linkOpens(page, clickLink)) return `a link in ${name} does nothing`;
    for (const target of (await targets()).filter((one) => one.url.includes("opened="))) await closeTab(target);
    return undefined;
  } finally { page.close(); }
};
// Find with the selected words, so no keys are needed. Use Selection to Find is off until the find bar is open and the
// page has the keyboard, with Arc's engine too. The bar shows which match it's at and how many there are: "1", "/", "3".
const findWorks = async (): Promise<string | undefined> => {
  if (!await press("Edit > Find > Find…")) return "Find is off";
  const used = await waitFor(async () => {
    await probe({ do: "focus", window: "Arc.BrowserWindow", type: "page" });
    return await press("Edit > Find > Use Selection to Find") ? true : undefined;
  }, 5);
  if (used === undefined) return "Use Selection to Find is off";
  const counted = await waitFor(async () => {
    const texts = ((await probe({ do: "texts", window: "Arc.BrowserWindow" }))?.texts ?? []) as readonly unknown[];
    return texts.some((text, at) => text === "/" && Number(texts[at + 1]) > 0) ? true : undefined;
  }, 3);
  return counted === undefined ? "find finds nothing" : undefined;
};
const allTabsWork = async (origin: string | undefined): Promise<string | undefined> => {
  for (const tab of (await tabs()).filter((one) => /^https?:\/\/(127\.0\.0\.1|localhost)/.test(one.url))) {
    const wrong = await tabWorks(tab, tab.id === origin || origin === undefined);
    if (wrong !== undefined) return wrong;
  }
  return undefined;
};

const closeAllWindows = async (): Promise<string | undefined> => {
  const closed = await waitFor(async () => { if (await browserWindows() === 0) return true; await tell("close front window"); await Bun.sleep(600); return undefined; }, 15);
  return closed === undefined ? "a window is still open after closing them all" : undefined;
};
// What is in front when a menu opens. Each starts from the one before, so one start of the app is enough.
const states: readonly { readonly name: MenuState; readonly window: string; readonly rightClicks?: false; readonly prepare: (site: Site) => Promise<string | undefined> }[] = [
  ...tabPlaces.map((place) => ({
    name: `a ${place[0]} selected` as const, window: "Arc.BrowserWindow", prepare: async (site: Site): Promise<string | undefined> => {
      if (place[1] === "unpinned") (await openTab(`${site.url}/menu?${markOf(place)}`)).close();
      else await selectTab(await tabId(place));
      const page = await shownPage(markOf(place));
      await page?.evaluate(`document.title=${JSON.stringify(place[0])}`);
      page?.close();
      return page === undefined ? `the ${place[0]} isn't on screen` : undefined;
    },
  })),
  { name: "a split view", window: "Arc.BrowserWindow", prepare: async (site) => {
    const page = await openTab(`${site.url}/menu?split`);
    const { result } = await rightClick(page, "link", "Open Link in Split View");
    page.close();
    return result === "pressed" && await splitIsShown() ? undefined : "no split view opened";
  } },
  // Nothing in Little Arc outside its page has a menu for a right click, with Arc's engine too.
  { name: "Little Arc in front", window: "Arc.LittleBrowserWindow", rightClicks: false, prepare: async (site) => {
    openFromOutside(`${site.url}/menu?little`);
    return await waitFor(async () => await littleWindows() > 0 && (await targets()).some((target) => target.url.includes("?little")) ? true : undefined, 10) === undefined ? "no Little Arc opened" : undefined;
  } },
  { name: "an incognito window in front", window: "Arc.BrowserWindow", prepare: async (site) => {
    await probe({ do: "send", window: "Arc.LittleBrowserWindow", command: "performClose:" });
    const before = await browserWindows();
    await probe({ do: "focus" });
    if (!await press("File > New Incognito Window")) return "New Incognito Window is off";
    if (await waitFor(async () => await browserWindows() === before + 1 ? true : undefined, 8) === undefined) return "no incognito window opened";
    await Bun.sleep(1500);
    await tell(`tell front window to make new tab with properties {URL:"${site.url}/menu?incognito"}`);
    return await shownPage("?incognito") === undefined ? "its page didn't open" : undefined;
  } },
  { name: "no window open", window: "", prepare: async () => await closeAllWindows() },
];
const record = (entry: unknown): void => { const file = process.env.ARCMOD_ENTRY_LOG; if (file !== undefined) appendFileSync(file, `${JSON.stringify(entry)}\n`); };
const itemsOf = (reply: Record<string, unknown> | undefined): readonly Item[] => (Array.isArray(reply?.items) ? reply.items : []) as readonly Item[];
const offItems = (state: MenuState, menu: string, items: readonly Item[]): readonly string[] =>
  [...new Set(items.filter((item) => !item.enabled && offReason(state, menu, item.path) === undefined).map((item) => `${menu}: ${item.path}`))];

// A shortcut written one way: Arc's menu file has "Shift+Cmd+N" and arrow characters, the menus "Cmd+N" and "→".
const keyNames: Readonly<Record<string, string>> = { "\uf700": "↑", "\uf701": "↓", "\uf702": "←", "\uf703": "→", "\t": "⇥", "\x19": "⇥", "\x1b": "⎋" };
const shortcut = (action: string, written: string): string => {
  const [, held = "", key = ""] = /^((?:(?:Ctrl|Alt|Shift|Cmd)\+)*)([\s\S]*)$/.exec(written) ?? [];
  const name = keyNames[key] ?? key.toLowerCase();
  const modifiers = new Set([...held.split("+").filter((one) => one !== ""), ...(/^[A-Z]$/.test(key) ? ["Shift"] : [])]);
  // Escape and the function keys work without Command, whatever the file says.
  if (name === "⎋" || /^[\uf704-\uf726]$/.test(name)) modifiers.delete("Cmd");
  return [action, ...[...modifiers].toSorted(), name].join(" ");
};
// Arc's menu file gives these a shortcut, but Arc takes it away when it runs (Shift+Cmd+N is New Incognito Window's), with
// its own engine too. ArcMod doesn't touch shortcuts.
const withoutShortcut: ReadonlySet<string> = new Set(["newList:", "peekEmail:", "cycleTabForward:", "cycleTabBackward:"]);
export const everyMenu: Group = { name: "every menu", run: async (site, report) => {
  await withPlaces(site);
  for (const state of states) {
    const ready = await state.prepare(site).catch((error: unknown) => String(error));
    await probe({ do: "focus", ...(state.window === "" ? {} : { window: state.window }) });
    await Bun.sleep(800);
    report(await watch(`menu bar and Dock menu with ${state.name}: nothing is greyed out without a reason`, async () => {
      if (ready !== undefined) return ready;
      const bar = itemsOf(await probe({ do: "menu" }, 20));
      const dock = itemsOf(await probe({ do: "menu", menu: "dock" }, 10));
      record({ state: state.name, bar, dock });
      if (bar.length < 100 || dock.length < 2) return `only ${bar.length} items in the menu bar and ${dock.length} in the Dock menu`;
      const off = [...offItems(state.name, "menu bar", bar), ...offItems(state.name, "Dock menu", dock)];
      return off.length === 0 ? undefined : `greyed out: ${off.join(", ")}`;
    }));
    // Pressing keys could type into another app, so this compares them instead.
    if (state.name === "a normal tab selected") report(await watch("shortcuts: every one Arc ships is on its menu item", async () => {
      // Hidden items count: they're there for a second shortcut, or for a command that is only in the command bar.
      const keys = new Set(itemsOf(await probe({ do: "menu", hidden: true }, 20)).map((item) => shortcut(item.action, item.shortcut)));
      const missing = menuInventory.entries.filter((item) => item.defaultShortcut !== null && !withoutShortcut.has(item.selector) && !keys.has(shortcut(item.selector, item.defaultShortcut)));
      return missing.length === 0 ? undefined : `not in the menu: ${missing.map((item) => `${item.title} (${item.defaultShortcut})`).join(", ")}`;
    }));
    if (state.window === "" || state.rightClicks === false) continue;
    report(await watch(`right-clicking everything with ${state.name}: nothing is greyed out without a reason`, async () => {
      if (ready !== undefined) return ready;
      const reply = await probe({ do: "everyMenu", window: state.window }, 40);
      const menus = (Array.isArray(reply?.menus) ? reply.menus : []) as readonly Menu[];
      record({ state: state.name, menus });
      if (menus.length === 0) return `no menu opened (${String(reply?.error ?? "nothing gave one")})`;
      const off = [...new Set(menus.flatMap((menu) => offItems(state.name, menu.on === "" ? menu.view.split(" < ")[0] ?? "" : menu.on, menu.items)))];
      return off.length === 0 ? undefined : `greyed out: ${off.join(", ")}`;
    }));
  }
} };

// What a person would say changed: windows, tabs, the page in front, the clipboard.
type Picture = { readonly ordinary: number; readonly incognito: number; readonly little: number; readonly tabs: readonly Tab[]; readonly settings: boolean };
const picture = async (): Promise<Picture> => {
  const shown = await windows();
  const modes = (await script(`set found to {}\nrepeat with one in windows\nset end of found to mode of one\nend repeat\nset text item delimiters of AppleScript to linefeed\nreturn found as text`)).value;
  const incognito = modes.split(/[\r\n]+/).filter((mode) => mode === "incognito").length;
  const browsers = shown.filter((window) => window.class === "Arc.BrowserWindow").length;
  return { ordinary: browsers - incognito, incognito, little: shown.filter((window) => window.class === "Arc.LittleBrowserWindow").length, tabs: await tabs(), settings: shown.some((window) => /Settings/.test(window.class)) };
};
type Change = (before: Picture, after: Picture) => string | undefined;
type Context = { readonly site: Site; readonly origin: Tab; readonly name: string };
// `entry` is the inventory's name for the way in. `press` returns what went wrong, if it couldn't be used at all.
type Route = { readonly entry: string; readonly press: (context: Context) => Promise<string | undefined> };
type Feature = { readonly name: string; readonly from: TabPlace; readonly change: Change; readonly routes: readonly Route[] };

const byMenu = (entry: string, path: string, menu = "bar"): Route => ({ entry, press: async () => await press(path, menu) ? undefined : `${path} is greyed out or missing` });
const byKeyOnly = (entry: string, command: string): Route => ({ entry, press: () => pressKeyOnly(command) });
const byScript = (entry: string, source: string | ((context: Context) => string)): Route => ({ entry, press: async (context) => { const { error } = await script(typeof source === "string" ? source : source(context)); return error === "" ? undefined : `AppleScript: ${error}`; } });
const bySidebar = (entry: string, item: string): Route => ({ entry, press: async (context) => {
  const reply = await probe({ do: "menuOf", window: "Arc.BrowserWindow", text: context.name, item }, 8);
  return reply?.pressed === true || reply?.pressed === 1 ? undefined : `${item} isn't in the tab's menu: ${String(reply?.error ?? itemsOf(reply).map((one) => one.path).join(", "))}`;
} });
const byPageMenu = (entry: string, item: string, kind = "page"): Route => ({ entry, press: async (context) => {
  const page = await shownPage(context.origin.url.replace(/^https?:\/\/[^/]+/, ""));
  if (page === undefined) return "the page isn't on screen";
  const { result } = await rightClick(page, kind, item);
  page.close();
  return result === "pressed" ? undefined : `${item} wasn't pressed (${result})`;
} });
const byControl = (entry: string, name: string): Route => ({ entry, press: async () => { const reply = await probe({ do: "pressControl", window: "Arc.BrowserWindow", name }); return reply?.pressed === true || reply?.pressed === 1 ? undefined : `there is no "${name}" button`; } });

const more = (before: readonly Tab[], after: readonly Tab[]): number => after.length - before.length;
const [favorite, , , normal] = tabPlaces;
const onlyWindow = (kind: "ordinary" | "incognito" | "little"): Change => (before, after) => {
  const grown = (["ordinary", "incognito", "little"] as const).filter((one) => after[one] !== before[one]);
  return grown.length === 1 && grown[0] === kind && after[kind] === before[kind] + 1 ? undefined : `windows went from ${JSON.stringify({ ...before, tabs: before.tabs.length })} to ${JSON.stringify({ ...after, tabs: after.tabs.length })}`;
};
// The page itself knows whether it loaded again and where it is.
const inPage = async (origin: Tab, code: string): Promise<unknown> => {
  const page = await shownPage(origin.url.replace(/^https?:\/\/[^/]+/, ""));
  const answer = await page?.evaluate(code);
  page?.close();
  return answer;
};
// Going back passes over an address that a page added before anyone clicked in it.
const clickIn = async (origin: Tab): Promise<void> => {
  const page = await shownPage(origin.url.replace(/^https?:\/\/[^/]+/, ""));
  if (page === undefined) return;
  await selectWithMouse(page);
  page.close();
};
const clipboard = async (): Promise<string> => String((await probe({ do: "clipboard" }))?.text ?? "");

// Changes no window or tab count shows: looked at in the page or the clipboard instead. `before` runs first.
type Effect = { readonly before: (context: Context) => Promise<void>; readonly happened: (context: Context) => Promise<boolean>; readonly wrong: string };
const effects: Readonly<Record<string, Effect>> = {
  "Reload": { before: async ({ origin }) => { await inPage(origin, "window.stale=1"); }, happened: async ({ origin }) => await inPage(origin, "window.stale===undefined&&document.readyState==='complete'") === true, wrong: "the page didn't load again" },
  "Copy URL": { before: async () => { await clipboard(); }, happened: async ({ origin }) => await clipboard() === origin.url, wrong: "its address isn't on the clipboard" },
  "Go back": { before: async ({ origin }) => { await clickIn(origin); await inPage(origin, "history.pushState(0,'','#next');1"); }, happened: async ({ origin }) => await inPage(origin, "location.hash") === "", wrong: "the page didn't go back" },
};

export const features: readonly Feature[] = [
  { name: "New window", from: normal, change: onlyWindow("ordinary"), routes: [
    byMenu("menu bar: New Window", "File > New Window"), byMenu("Dock menu: createNewWindow", "New Window", "dock"), byScript("AppleScript: command make", "make new window")] },
  { name: "New incognito window", from: normal, change: onlyWindow("incognito"), routes: [
    byMenu("menu bar: New Incognito Window", "File > New Incognito Window"), byMenu("Dock menu: createNewIncognitoWindow", "New Incognito Window", "dock"),
    byScript("AppleScript: get and set incognito of window", "make new window with properties {incognito:true}")] },
  { name: "New Little Arc", from: normal, change: onlyWindow("little"), routes: [
    byMenu("menu bar: New Little Arc Window", "File > New Little Arc Window"),
    { entry: "outside: a http: address", press: async ({ site }) => { openFromOutside(`${site.url}/next?outside`); return undefined; } }] },
  { name: "Reload", from: favorite, change: () => undefined, routes: [
    byMenu("menu bar: Refresh the Page", "View > Refresh the Page"), byMenu("menu bar: Force Refresh the Page", "View > Force Refresh the Page"), byScript("AppleScript: reload tab", "tell active tab of front window to reload"),
    byPageMenu("page menu: page > Reload", "Reload"), byControl("button: BrowserNavigationButtons handleReload:", "Reload this page")] },
  { name: "Go back", from: normal, change: () => undefined, routes: [
    byMenu("menu bar: Go Back", "Archive > Go Back"), byScript("AppleScript: go back tab", "tell active tab of front window to go back"), byPageMenu("page menu: page > Back", "Back"), byControl("button: BrowserNavigationButtons handleGestureSingleWithGr:", "Go back")] },
  { name: "Copy URL", from: normal, change: () => undefined, routes: [
    byMenu("menu bar: Copy URL", "Edit > Copy URL"), bySidebar("context menu: Tab.CopyType.url", "Copy Link")] },
  { name: "Duplicate tab", from: normal, change: (before, after) => more(before.tabs, after.tabs) === 1 ? undefined : `${before.tabs.length} tabs became ${after.tabs.length}`, routes: [
    byKeyOnly("menu bar: Duplicate", "duplicate:"), bySidebar("context menu: Tab.duplicate", "Duplicate")] },
  { name: "Archive tab", from: normal, change: (before, after) => more(before.tabs, after.tabs) === -1 ? undefined : `${before.tabs.length} tabs became ${after.tabs.length}`, routes: [
    byMenu("menu bar: Archive Tab", "File > Archive Tab"), bySidebar("context menu: SidebarContextMenuItemAction.archive", "Archive Tab"), byScript("AppleScript: close tab", "tell active tab of front window to close")] },
  { name: "Pin tab", from: normal, change: (before, after) => after.tabs.filter((tab) => tab.place === "pinned").length === before.tabs.filter((tab) => tab.place === "pinned").length + 1 ? undefined : "it isn't pinned", routes: [
    byMenu("menu bar: Pin/Unpin Tab", "Tabs > Pin Tab")] },
  { name: "Settings", from: normal, change: (_before, after) => after.settings ? undefined : "no settings window opened", routes: [byMenu("menu bar: Preferences…", "Arc > Settings…")] },
];

// One group for each feature, so each can run on its own.
export const sameResult: readonly Group[] = features.map((feature) => ({ name: `same result by every route: ${feature.name}`, run: async (site, report) => {
  await withPlaces(site);
  for (const route of feature.routes) {
    const result = await watch(`${feature.name} by ${route.entry}`, async () => {
      await probe({ do: "focus" });
      const name = `${feature.from[0]} ${Date.now() % 10000}`;
      if (feature.from[1] === "unpinned") (await openTab(`${site.url}/menu?${markOf(feature.from)}`)).close();
      else await selectTab(await tabId(feature.from));
      const front = await tell("get id of active tab of front window");
      const origin = (await tabs()).find((tab) => tab.id === front);
      if (origin === undefined) return "Arc doesn't list the tab in front";
      await inPage(origin, `document.title=${JSON.stringify(name)}`);
      await Bun.sleep(400);
      const context: Context = { site, origin, name };
      const effect = effects[feature.name];
      await effect?.before(context);
      const before = await picture();
      const refused = await route.press(context);
      if (refused !== undefined) return refused;
      const wrong = await waitFor(async () => feature.change(before, await picture()) === undefined && (await effect?.happened(context) ?? true) ? "" : undefined, 6);
      if (wrong === undefined) return feature.change(before, await picture()) ?? effect?.wrong ?? "nothing happened";
      await closeExtraWindows();
      return await allTabsWork(origin.id);
    });
    report(result);
    for (const tab of (await tabs()).filter((one) => one.place === "unpinned")) await script(`tell front window to tell (first tab whose id is "${tab.id}") to close`);
    if (result.outcome !== "pass") await withPlaces(site);
  }
} }));
const closeExtraWindows = async (): Promise<void> => {
  await waitFor(async () => {
    const shown = await picture();
    if (shown.little > 0) await probe({ do: "send", window: "Arc.LittleBrowserWindow", command: "performClose:" });
    if (shown.ordinary + shown.incognito <= 1) return shown.little === 0 ? true : undefined;
    await tell("close front window");
    await Bun.sleep(500);
    return undefined;
  }, 8);
};

// Each of these pages is open once, and a person can get to it: it's on screen or it has a tab in the sidebar.
const allOpen = async (parts: readonly string[]): Promise<string | undefined> => {
  for (const part of parts) {
    const wrong = await pageOpens(part);
    if (wrong !== undefined) return wrong;
  }
  // A later one may take the place of an earlier one.
  await Bun.sleep(1500);
  await probe({ do: "focus" });
  const listed = await tabs();
  for (const part of parts) {
    const [found, ...more] = (await targets()).filter((target) => target.type === "page" && target.url.includes(part));
    if (found === undefined) return `${part} opened and went away again`;
    if (more.length > 0) return `${part} is open ${more.length + 1} times`;
    if (!await isVisible(found) && !listed.some((tab) => tab.url.includes(part))) return `${part} is neither on screen nor in the sidebar`;
  }
  return undefined;
};
// A link or file that another app opens while ArcMod isn't running, which starts it. Arc keeps these aside until its
// windows are back (AppState.urlsToOpenAfterStateRestoration) and opens them then, a path that a running Arc never uses.
// macOS brings the windows back only if "Close windows when quitting an application" is off, so both ways are tried.
// It often starts an app without its link, whatever the app: 45 of 60 times on one Mac (notes/live-test-runs.md). Then
// ArcMod is as it was before, so only the start is tried again, until the event arrives. Only a start that macOS's own
// log names counts as that. `leave` comes before each time it quits. Returns what's wrong, or why nothing could be tested.
const notDelivered = "macOS started ArcMod without delivering the link or file, again and again for 15 minutes";
const startWith = async (opening: readonly string[], restore: boolean, prepare: () => Promise<void> = async () => {}, leave: () => Promise<string | undefined> = async () => undefined): Promise<string | undefined> => {
  await start({ restore });
  await prepare();
  const until = Date.now() + 15 * 60_000;
  for (let lost = 1; Date.now() < until; lost += 1) {
    const left = await leave();
    if (left !== undefined) return left;
    if (!await quit()) return "it didn't quit";
    const wrong = await start({ keepData: true, restore, opening }).then(() => undefined, (error: unknown) => `it didn't start: ${String(error)}`);
    if (wrong !== undefined) return wrong;
    const seen = (await probe({ do: "events" }))?.events;
    if (!Array.isArray(seen)) return "the probe doesn't say which events arrived";
    if (seen.some((event) => /^(GURL\/GURL|aevt\/odoc)/.test(String(event)))) return undefined;
    if (!await lostByMacOS()) return "it started without the link or file, and macOS's log doesn't say that it lost it";
    console.log(`  (macOS lost what should start ArcMod, ${lost} times so far)`);
  }
  return notDelivered;
};
// For what watch() says. startWith is inside it, so that a crash report from any of the starts counts.
const untestedIfLost = (result: Result): Result => result.outcome === "wrong" && result.detail === notDelivered ? { ...result, outcome: "untested" } : result;
export const startedByLink: Group = { name: "links that start ArcMod", run: async (site, report) => {
  const folder = mkdtempSync(join(tmpdir(), "arcmod-live-"));
  const file = join(folder, "starts.html");
  writeFileSync(file, "<title>starts</title>starts");
  const link = (mark: string): string => `${site.url}/menu?${mark}`;
  const cases: readonly { readonly name: string; readonly opening: readonly string[]; readonly parts: readonly string[]; readonly restore: boolean; readonly windowless?: boolean }[] = [
    { name: "a link starts ArcMod, and macOS brings the window back", opening: [link("starts-1")], parts: ["starts-1"], restore: true },
    { name: "a link starts ArcMod, and macOS doesn't bring the window back", opening: [link("starts-2")], parts: ["starts-2"], restore: false },
    { name: "a link starts ArcMod after every window was closed", opening: [link("starts-3")], parts: ["starts-3"], restore: true, windowless: true },
    { name: "a file starts ArcMod", opening: [file], parts: ["starts.html"], restore: true },
    { name: "two links at once start ArcMod", opening: [link("starts-4"), link("starts-5").replace("127.0.0.1", "localhost")], parts: ["starts-4", "starts-5"], restore: true },
  ];
  // Two sites: Arc itself reuses a Little Arc for the same one.
  for (const one of cases) {
    report(untestedIfLost(await watch(one.name, async () => {
      const wrong = await startWith(one.opening, one.restore, async () => { (await openTab(link("before"))).close(); }, async () => one.windowless === true ? await closeAllWindows() : undefined);
      if (wrong !== undefined) return wrong;
      const problem = await allOpen(one.parts);
      if (problem !== undefined) return problem;
      const last = await shownPage(one.parts.at(-1) ?? "");
      if (last === undefined) return "it isn't on screen";
      const works = one.opening.includes(file) || await linkOpens(last, clickLink);
      last.close();
      if (!works) return "a link in its page does nothing";
      if (one.windowless === true) return undefined;
      // The tab from before has to be there still, and work. With no window brought back, Arc opens the link in Little Arc
      // alone, with its own engine too, and the sidebar is back in the next ordinary window.
      if (await browserWindows() === 0) await press("File > New Window");
      if (await waitFor(async () => await browserWindows() > 0 ? true : undefined, 8) === undefined) return "File > New Window opened nothing";
      const before = await waitFor(async () => (await tabs()).find((tab) => tab.url.includes("/menu?before")), 8);
      return before === undefined ? "the tab from before is gone" : await tabWorks(before, false);
    })));
  }
  report(untestedIfLost(await watch("arcBrowser://max-preferences starts ArcMod and opens Settings", async () =>
    await startWith(["arcbrowser://max-preferences"], true) ?? (await waitFor(async () => (await picture()).settings ? true : undefined, 8) === undefined ? "no settings window opened" : undefined))));
  rmSync(folder, { recursive: true, force: true });
} };

// Files, addresses and pages handed over by macOS or another app, with Arc already running. `open -a` names the test
// app, so nothing else on the Mac is asked.
const openInApp = (...what: readonly string[]): void => { Bun.spawnSync(["open", "-g", "-a", finalApp("ArcModValidation"), ...what]); };
const pageOpens = async (part: string): Promise<string | undefined> => {
  const target = await waitFor(async () => (await targets()).find((one) => one.url.includes(part)), 10);
  if (target === undefined) return `${part} didn't open`;
  return await waitFor(async () => (await targets()).find((one) => one.id === target.id)?.type === "page" ? true : undefined, 3) === undefined ? `no window owns ${part}` : undefined;
};
export const fromOutside: Group = { name: "opened from outside", run: async (site, report) => {
  await start();
  const folder = mkdtempSync(join(tmpdir(), "arcmod-live-"));
  for (const [name, text] of [["one.html", "<title>one</title>one"], ["two.html", "<title>two</title>two"], ["three.html", "<title>three</title>three"], ["four.pdf", pdf], ["five.xhtml", '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>five</title></head><body>five</body></html>']] as const) writeFileSync(join(folder, name), text);
  for (const file of ["one.html", "four.pdf", "five.xhtml"]) report(await watch(`a file from Finder: ${file.replace(/^.*\./, "")}`, async () => { openInApp(join(folder, file)); return await pageOpens(file); }));
  await start();
  report(await watch("three files opened at once are all open", async () => {
    openInApp(join(folder, "one.html"), join(folder, "two.html"), join(folder, "three.html"));
    return await allOpen(["one.html", "two.html", "three.html"]);
  }));
  report(await watch("a page handed over from another device", async () => { await probe({ do: "handoff", url: `${site.url}/next?handoff` }); return await pageOpens("?handoff"); }));
  report(await watch("arcBrowser://max-preferences opens Settings", async () => {
    openInApp("arcbrowser://max-preferences");
    return await waitFor(async () => (await picture()).settings ? true : undefined, 6) === undefined ? "no settings window opened" : undefined;
  }));
  rmSync(folder, { recursive: true, force: true });
} };

export const panes = ["General", "Profiles", "Shortcuts", "Links", "Icon", "Advanced", "ArcMod"] as const;
export const settingsPanes: Group = { name: "settings panes", run: async (_site, report) => {
  await start();
  await press("Arc > Settings…");
  for (const pane of panes) report(await watch(`settings: ${pane} opens and has controls`, async () => {
    const reply = await probe({ do: "pressControl", window: "Settings.", name: pane });
    if (reply?.pressed !== true && reply?.pressed !== 1) return `there is no ${pane} tab`;
    await Bun.sleep(700);
    const controls = (await probe({ do: "namedControls", window: "Settings." }))?.controls;
    return Array.isArray(controls) && controls.length > panes.length ? undefined : "it's empty";
  }));
} };

// What each command and property of Arc's AppleScript does, one after the other in one window.
const answers = async (source: string, right: (value: string) => boolean): Promise<string | undefined> => {
  const { value, error } = await script(source);
  return error !== "" ? error : right(value) ? undefined : `it answered ${JSON.stringify(value)}`;
};
// Reads each of these and expects a value for all of them.
const reads = async (properties: readonly string[]): Promise<string | undefined> => {
  const { value, error } = await script(`set found to {}\n${properties.map((property) => `set end of found to (get ${property}) as text`).join("\n")}\nset text item delimiters of AppleScript to linefeed\nreturn found as text`);
  if (error !== "") return error;
  const values = value.split(/[\r\n]/);
  const empty = properties.filter((_property, at) => (values[at] ?? "") === "");
  return empty.length === 0 ? undefined : `no answer for ${empty.join(", ")}`;
};
export const scripting: Group = { name: "AppleScript commands", run: async (site, report) => {
  await start();
  const tab = "active tab of front window";
  (await openTab(`${site.url}/next?first`)).close();
  const checks: readonly (readonly [string, () => Promise<string | undefined>])[] = [
    ["count and read tabs", async () => await reads(["count of tabs of front window", ...["title", "URL", "id", "loading"].map((property) => `${property} of active tab of front window`)])],
    ["read windows and the app", async () => await reads(["name", "version", "frontmost", "count of windows", ...["name", "id", "closeable", "resizable", "zoomable", "minimizable"].map((property) => `${property} of front window`)])],
    ["set URL", async () => { await script(`set URL of ${tab} to "${site.url}/next?second"`); return await pageOpens("?second"); }],
    ["go back and go forward", async () => {
      await script(`tell ${tab} to go back`);
      const back = await pageOpens("?first");
      if (back !== undefined) return `go back: ${back}`;
      await script(`tell ${tab} to go forward`);
      const forward = await pageOpens("?second");
      return forward === undefined ? undefined : `go forward: ${forward}`;
    }],
    ["stop", async () => (await script(`tell ${tab} to stop`)).error || undefined],
    ["select", async () => {
      const first = await tell("get id of active tab of front window");
      (await openTab(`${site.url}/next?third`)).close();
      await script(`tell front window to tell (first tab whose id is "${first}") to select`);
      return await answers("get id of active tab of front window", (value) => value === first);
    }],
    ["make a tab in a space", async () => { const { error } = await script(`tell front window to tell active space to make new tab with properties {URL:"${site.url}/next?space"}`); return error === "" ? await pageOpens("?space") : error; }],
    ["make a tab without naming a window", async () => { const { error } = await script(`make new tab with properties {URL:"${site.url}/next?nowhere"}`); return error === "" ? await pageOpens("?nowhere") : error; }],
    ["close a window", async () => { const before = await browserWindows(); await script("make new window"); await waitFor(async () => await browserWindows() === before + 1 ? true : undefined, 6); await script("close front window"); return await waitFor(async () => await browserWindows() === before ? true : undefined, 6) === undefined ? "it's still open" : undefined; }],
  ];
  for (const [name, run] of checks) report(await watch(`AppleScript: ${name}`, async () => { await probe({ do: "focus" }); return await run(); }));
  // Arc answers with nothing for the title of a space that nobody has named (AppleScriptSpaceWrapper.title, 0x1004546a0),
  // whatever the sidebar calls it, so this needs one with a name.
  await addEmptySpace("Reading");
  report(await watch("AppleScript: read and focus a space", async () => {
    const [space, title] = ["active space of front window", "get title of active space of front window"];
    const { error } = await script("tell front window to tell (first space whose title is \"Reading\") to focus");
    if (error !== "") return error;
    const wrong = await answers(title, (value) => value === "Reading") ?? await reads([`id of ${space}`, `count of tabs of ${space}`, "count of spaces of front window"]);
    if (wrong !== undefined) return wrong;
    await script("tell front window to tell space 1 to focus");
    return await answers(title, (value) => value !== "Reading");
  }));
} };

// A link to a folder, a space, several tabs or a split view is made on Arc's servers for a signed-in user, so
// tools/patch-local-mode.ts takes those items out of every menu. Share on one tab opens the Mac's own menu and stays.
// Each check first needs an item from the same menu, so it can't pass on a menu that never opened.
const titlesOf = (reply: Record<string, unknown> | undefined): readonly string[] => (Array.isArray(reply?.titles) ? reply.titles : []).map(String);
const withoutShare = (menu: readonly string[] | undefined, seen: string): string | undefined => {
  if (menu === undefined || menu.length === 0) return `no menu with ${seen} opened`;
  const share = menu.find((title) => title.startsWith("Share"));
  if (share !== undefined) return `it still has ${share}`;
  // An item that goes has to take its line with it.
  return menu[0] === "-" || menu.at(-1) === "-" || menu.some((title, at) => title === "-" && menu[at + 1] === "-") ? `a line with nothing next to it: ${menu.join(", ")}` : undefined;
};
const menuWith = async (item: string): Promise<readonly string[] | undefined> => {
  const reply = await probe({ do: "everyMenu", window: "Arc.BrowserWindow" }, 40);
  return (Array.isArray(reply?.menus) ? reply.menus as readonly Record<string, unknown>[] : []).map(titlesOf).find((titles) => titles.includes(item));
};
const sidebarMenu = async (text: string): Promise<readonly string[]> => titlesOf(await probe({ do: "menuOf", window: "Arc.BrowserWindow", text }, 8));
const sharing: Group = { name: "sharing without an account", run: async (site, report) => {
  await withPlaces(site);
  const names = ["share one", "share two"] as const;
  for (const name of names) {
    const page = await openTab(`${site.url}/next?${name.replace(" ", "-")}`);
    await page.evaluate(`document.title=${JSON.stringify(name)}`);
    page.close();
  }
  await Bun.sleep(800);
  report(await watch("Share is still in the menu of one tab", async () => { const menu = await sidebarMenu(names[1]); return menu.includes("Share") ? undefined : `its menu is ${menu.join(", ")}`; }));
  report(await watch("a folder's menu has no Share Folder", async () => withoutShare(await menuWith("New Nested Folder…"), "New Nested Folder…")));
  report(await watch("a space's menu has no Share Space", async () => withoutShare(await menuWith("Rename Space…"), "Rename Space…")));
  report(await watch("the menu of several tabs has no Share Items", async () => {
    const alone = await sidebarMenu(names[1]);
    await probe({ do: "addToSelection", window: "Arc.BrowserWindow", text: names[0] });
    await Bun.sleep(500);
    const menu = await sidebarMenu(names[0]);
    return menu.join() === alone.join() ? "the two tabs weren't selected together" : withoutShare(menu, "both tabs");
  }));
  await withPlaces(site);
  const split = await openTab(`${site.url}/menu?split`);
  const { result } = await rightClick(split, "link", "Open Link in Split View");
  split.close();
  const ready = result === "pressed" && await splitIsShown() ? undefined : "no split view opened";
  report(await watch("a split view's menu in the sidebar has no Share Split View", async () => ready ?? withoutShare(await menuWith("Separate All Tabs"), "Separate All Tabs")));
  report(await watch("the menu of a split view's pane has no Share Split View", async () => {
    if (ready !== undefined) return ready;
    const reply = await probe({ do: "menuOf", window: "Arc.BrowserWindow", button: "Split View Menu" }, 8);
    return reply?.error === undefined ? withoutShare(titlesOf(reply), "the pane's commands") : String(reply.error);
  }));
  report(await watch("the address bar has no Share Split View button", async () => {
    if (ready !== undefined) return ready;
    const reply = await probe({ do: "namedControls", window: "Arc.BrowserWindow" });
    const labels = (Array.isArray(reply?.controls) ? reply.controls as readonly Record<string, unknown>[] : []).map((control) => String(control.label));
    if (!labels.includes("Copy Link")) return "the address bar's Copy Link button isn't there either";
    return labels.find((label) => label.startsWith("Share"));
  }));
} };

// Items of Arc's menu file that the menu bar never shows. Duplicate has routes of its own above.
export const keyOnly = [
  ["Collapse All Folders", "collapseAllFolders:"], ["Expand All Folders", "expandAllFolders:"], ["Rename Current Item", "rename:"],
  ["Tab Switcher (forward)", "cycleToNextRecentTab:"], ["Tab Switcher (backward)", "cycleToPreviousRecentTab:"],
  ["Reveal Current Tab", "focusSidebar:"], ["Exit", "exit:"], ["New ChatGPT Message…", "gptMessage:"], ["Reset Tab to Original URL", "resetTab:"],
] as const;
// These wait for more keys, which a check doesn't press, so what they leave open goes with a new start.
const waitsForKeys: ReadonlySet<string> = new Set(["Rename Current Item", "Tab Switcher (forward)", "Tab Switcher (backward)", "New ChatGPT Message…"]);
const onlyByKey: Group = { name: "menu items only a key starts", run: async (site, report) => {
  await withPlaces(site);
  for (const [title, command] of keyOnly.filter(([, one]) => one !== "resetTab:")) report(await watch(`only by key: ${title}`, async () => {
    // The check before opened links, each in a tab of its own.
    for (const tab of (await tabs()).filter((one) => one.place === "unpinned")) await script(`tell front window to tell (first tab whose id is "${tab.id}") to close`);
    (await openTab(`${site.url}/menu?${markOf(normal)}`)).close();
    const id = await tell("get id of active tab of front window");
    await probe({ do: "focus", window: "Arc.BrowserWindow" });
    const front = await tell("get URL of active tab of front window");
    const refused = await pressKeyOnly(command);
    if (refused !== undefined) return refused;
    await Bun.sleep(1200);
    record({ onlyByKey: title, front, after: await tell("get URL of active tab of front window"), windows: await windows() });
    const stray = await unexpectedWindow();
    if (stray !== undefined) return stray;
    if (!waitsForKeys.has(title)) return await allTabsWork(id);
    await withPlaces(site);
    return undefined;
  }));
  report(await watch("only by key: Reset Tab to Original URL", async () => {
    await withPlaces(site);
    await selectTab(await tabId(tabPlaces[1]));
    const page = await shownPage(markOf(tabPlaces[1]));
    if (page === undefined) return "the pinned tab doesn't come on screen";
    await page.evaluate("setTimeout(()=>{location='/next?left'});1");
    page.close();
    const left = await shownPage("/next?left");
    if (left === undefined) return "the pinned tab didn't leave its page";
    left.close();
    await probe({ do: "focus", window: "Arc.BrowserWindow" });
    const refused = await pressKeyOnly("resetTab:");
    if (refused !== undefined) return refused;
    const back = await shownPage(markOf(tabPlaces[1]));
    back?.close();
    return back === undefined ? "the pinned tab didn't go back to its page" : await allTabsWork(await tell("get id of active tab of front window"));
  }));
  report(await watch("Expand Pinned Tabs brings them back", async () => {
    await withPlaces(site);
    await probe({ do: "focus", window: "Arc.BrowserWindow" });
    const offered = async (item: string): Promise<boolean> => await waitFor(async () => itemsOf(await probe({ do: "menu" }, 20)).some((one) => one.path === item && one.enabled) ? true : undefined, 5) === true;
    if (!await press("View > Collapse Pinned Tabs")) return "Collapse Pinned Tabs is greyed out or missing";
    if (!await offered("View > Expand Pinned Tabs")) return "no Expand Pinned Tabs after collapsing them";
    if (!await press("View > Expand Pinned Tabs")) return "Expand Pinned Tabs is greyed out";
    return await offered("View > Collapse Pinned Tabs") ? await allTabsWork(await tell("get id of active tab of front window")) : "they stayed collapsed";
  }));
} };

export const entryGroups: readonly Group[] = [everyMenu, ...sameResult, sharing, startedByLink, fromOutside, settingsPanes, scripting, onlyByKey];
