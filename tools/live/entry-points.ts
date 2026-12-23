#!/usr/bin/env bun
// Every way a person or macOS can start something in Arc 1.168.0, read from Arc's own files. We only tested the ways in
// that we thought of: the Dock menu's New Window was greyed out for every user while File > New Window was checked.
//   bun tools/live/entry-points.ts           writes resources/entry-points.json
//   bun tools/live/entry-points.ts --check   fails if that file is out of date
// tools/live/entry-coverage.ts says, for each one, which live check starts it or why none does.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import generated from "../../resources/shortcut-generated-inventory.json";
import menuInventory from "../../resources/shortcut-menu-inventory.json";
import { arcMenus, builtInPages } from "./known-menus";

export const surfaces = ["menu bar", "shortcut", "Dock menu", "app command", "app event", "context menu", "page menu", "button", "command bar", "AppleScript", "outside", "address", "settings"] as const;
export type Surface = (typeof surfaces)[number];
// `route` is what Arc runs: a selector, a Swift action, an event, or the address itself.
export type EntryPoint = { readonly id: string; readonly surface: Surface; readonly route: string; readonly source: string };

const root = join(import.meta.dir, "../..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");
export const inventoryFile = join(root, "resources/entry-points.json");

const entry = (surface: Surface, name: string, route: string, source: string): EntryPoint => ({ id: `${surface}: ${name}`, surface, route, source });

// Objective-C methods a class has, from the class dump. Swift classes have mangled names there.
export type Method = { readonly owner: string; readonly name: string; readonly returns: string };
export const methods = (dump: string): readonly Method[] => {
  const lines = dump.split("\n");
  const owners = lines.reduce<{ readonly owner: string; readonly found: Method[] }>((state, line) => {
    const start = /^@(interface|protocol|implementation) (\S+)/.exec(line);
    if (start !== null) return { owner: start[1] === "protocol" ? "" : start[2] ?? "", found: state.found };
    const method = /^- \((.+?)\)([\w.]+)((?::\(.+?\)\w+(?: \w+)*)*);/.exec(line);
    if (method === null || state.owner === "") return state;
    // "a:(id)b c:(id)d" is the selector "a:c:".
    const parts = [...line.slice(line.indexOf(method[2] ?? "")).matchAll(/(\w+):\(/g)].map((part) => `${part[1]}:`);
    state.found.push({ owner: state.owner, name: parts.length === 0 ? method[2] ?? "" : parts.join(""), returns: method[1] ?? "" });
    return state;
  }, { owner: "", found: [] });
  return owners.found;
};

// The cases of every Swift enum, by its full name.
export const enums = (types: string): ReadonlyMap<string, readonly string[]> => {
  const found = new Map<string, string[]>();
  const current = { name: "" };
  for (const line of types.split("\n")) {
    const start = /^enum ([\w.]+)/.exec(line);
    if (start !== null) current.name = start[1] ?? "";
    else if (line.startsWith("}")) current.name = "";
    else {
      const name = /^ {4}case (\w+)/.exec(line)?.[1];
      if (name !== undefined && current.name !== "") found.set(current.name, [...found.get(current.name) ?? [], name]);
    }
  }
  return found;
};

const menuBar = (): readonly EntryPoint[] => menuInventory.entries.map((item) => entry("menu bar", item.title, item.selector, "MainMenu.nib"));
const shortcuts = (): readonly EntryPoint[] => [
  ...menuInventory.entries.flatMap((item) => item.defaultShortcut === null ? [] : [entry("shortcut", `${JSON.stringify(item.defaultShortcut).slice(1, -1)} ${item.title}`, item.selector, "MainMenu.nib")]),
  ...generated.families.flatMap((family) => {
    const chords = "chords" in family && family.chords !== undefined ? family.chords : ["chord" in family ? family.chord ?? "no key" : "chordPattern" in family ? "Ctrl+N" : "no key"];
    const names = "ids" in family && family.ids !== undefined ? family.ids : [("id" in family ? family.id : undefined) ?? ("idPattern" in family ? family.idPattern : undefined) ?? family.selector];
    return names.map((name, index) => entry("shortcut", `${chords[index] ?? "no key"} ${name}`, family.selector, `built by the app (${family.owner})`));
  }),
];

// Arc builds the Dock menu in this function each time macOS asks (applicationDockMenu:, 0x1002304e0).
const dockBuilder = "0x10023d938";
const dockMenu = (): readonly EntryPoint[] => {
  const code = read("ghidra/decomp/0x1002.c").split(`// ==== ${dockBuilder} `)[1]?.split("\n// ==== ")[0] ?? "";
  return [...code.matchAll(/\+ 0x\w+\) = "(\w+:?)";/g)].map((found) => entry("Dock menu", found[1] ?? "", found[1] ?? "", `decompile ${dockBuilder}`));
};

// The classes that decide whether a menu item is greyed out (validateMenuItem:). Every command they have can be in some
// menu, whoever builds it.
const deciders: Readonly<Record<string, string>> = {
  _TtC3Arc11AppDelegate: "AppDelegate", _TtC3Arc20MainWindowController: "MainWindowController", _TtC3Arc13BrowserWindow: "BrowserWindow",
  _TtC3Arc19LittleBrowserWindow: "LittleBrowserWindow", _TtC12ModalContent21ModalWindowController: "ModalWindowController", _TtC5ARCUI16CallbackMenuItem: "CallbackMenuItem",
};
// What AppKit calls on them itself: no menu item can have it.
const systemCall = /^(\.cxx_destruct|dealloc|init|application|window[A-Z]|computer|screen|set[A-Z]\w*(Outlets|Tabs|Windows|Image):|newScriptingObject|restoreWindow|validateMenuItem:|sendEvent:|performWindowDragWithEvent:|cancelOperation:|handle|on[A-Z]|will|did[A-Z]|encode|awake|become|resign|update|order|make|setFrame|loadWindow|key|mouse|flagsChanged)/;
const appCommands = (dump: readonly Method[]): readonly EntryPoint[] => dump
  .filter((method) => deciders[method.owner] !== undefined && method.returns === "void" && /^\w+:?$/.test(method.name) && !systemCall.test(method.name))
  .map((method) => entry("app command", `${deciders[method.owner]} ${method.name}`, method.name, "class dump"));
const appEvents = (dump: readonly Method[]): readonly EntryPoint[] => dump
  .filter((method) => method.owner === "_TtC3Arc11AppDelegate" && /^(application|computer|screen|alertShowHelp)/.test(method.name) && method.name !== "application:delegateHandlesKey:")
  .map((method) => entry("app event", method.name, method.name, "class dump"));

// Menus built in Swift carry one of these actions for each item.
const menuActions = ["SharedWindowFeature.WindowAction.SidebarContextMenuItemAction", "SharedWindowFeature.ContentPanelSplitViewMenuItemType", "WindowContents.CommandBarContextMenuAction",
  "Previews.FolderPreviewAction.ContextMenuAction", "SidebarPlusButton.SidebarPlusButtonDelegateAction.MenuItemAction", "BaseModels.SplitViewPaneMenuOperation"];
const short = (name: string): string => name.replace("SharedWindowFeature.WindowAction.", "").replace(/^\w+\.(?=\w+(\.|$))/, "");
const contextMenus = (all: ReadonlyMap<string, readonly string[]>): readonly EntryPoint[] => menuActions.flatMap((name) => {
  if (!all.has(name)) throw new Error(`no such menu in dump/swift-types.swift: ${name}`);
  return [...all].filter(([other]) => other === name || other.startsWith(`${name}.`)).flatMap(([owner, cases]) => cases
    // A case that only holds another of these enums, or a line, isn't an item.
    .filter((item) => item !== "separator" && !all.has(`${owner}.${item[0]?.toUpperCase()}${item.slice(1)}`) && !all.has(`${owner}.${item[0]?.toUpperCase()}${item.slice(1)}Action`))
    .map((item) => entry("context menu", `${short(owner)}.${item}`, `${owner}.${item}`, "Swift types")));
});

// Everything a view reports as clicked, tapped, chosen or dropped on. `Analytics` only counts them.
const press = /([Cc]lick|[Tt]ap(ped)?($|[A-Z])|onSelect|didSelect|ButtonPressed|didPress|onToggle|didToggle|onDrop|didDrop|accept\w*Drop)/;
const notPresses = /^(AnalyticsClient|ARCFoundationModels|UITestContract|WebContentPageType|ASE2|ArcSignpostName)\.|CodingKeys|^ADK\.WebInputEvent|\.EntryPoint$|\.DismissMechanism$|\.Trigger$|\.ToastType/;
const buttons = (all: ReadonlyMap<string, readonly string[]>, dump: readonly Method[]): readonly EntryPoint[] => [
  ...[...all].filter(([owner]) => !notPresses.test(owner) && !menuActions.some((menu) => owner.startsWith(menu)))
    .flatMap(([owner, cases]) => cases.filter((name) => press.test(name)).map((name) => entry("button", `${owner}.${name}`, `${owner}.${name}`, "Swift types"))),
  ...dump.filter((method) => method.owner.startsWith("_Tt") && method.returns === "void" && /^(handle\w*(Click|Toggle|Reload|Cookies|Options|Gesture\w*)\w*:?|didClick\w*:|onClick\w*:?|onSelect\w*:|closeButtonClicked:|iconViewClicked:?|toolbarItemSelected:)$/.test(method.name))
    .map((method) => { const owner = method.owner.replace(/^_TtC+\d*[A-Za-z]*?(\d+)(\w+)$/, "$2"); return entry("button", `${owner} ${method.name}`, method.name, "class dump"); }),
];

const commandBar = (all: ReadonlyMap<string, readonly string[]>): readonly EntryPoint[] => [
  ...(all.get("ASE2.TypeTravelCandidate") ?? []).map((name) => entry("command bar", name, `ASE2.TypeTravelCandidate.${name}`, "Swift types")),
  ...menuInventory.entries.flatMap((item) => "arcTypeTravelID" in item.runtimeAttributes ? [entry("command bar", `menu item ${item.runtimeAttributes.arcTypeTravelID ?? ""}`, item.selector, "MainMenu.nib")] : []),
];

const appleScript = (): readonly EntryPoint[] => {
  const text = read("resources/Arc.sdef");
  const owned = [...text.matchAll(/<class name="([^"]+)"[\s\S]*?<\/class>/g)].flatMap(([body, owner]) => [
    ...[...body.matchAll(/<property name="([^"]+)"[^>]*?(\/?)>/g)].map(([tag, name]) => entry("AppleScript", `${/access="r"/.test(tag) ? "get" : "get and set"} ${name} of ${owner}`, `${owner}.${name}`, "Arc.sdef")),
    ...[...body.matchAll(/<element[^>]*? type="([^"]+)"/g)].map(([, type]) => entry("AppleScript", `${type} elements of ${owner}`, `${owner}.${type}`, "Arc.sdef")),
    ...[...body.matchAll(/<responds-to command="([^"]+)"/g)].map(([, command]) => entry("AppleScript", `${command} ${owner}`, `${owner} ${command}`, "Arc.sdef")),
  ]);
  return [...owned, ...[...text.matchAll(/<command name="([^"]+)" code="(\w+)/g)].map(([, name, code]) => entry("AppleScript", `command ${name}`, code ?? "", "Arc.sdef"))];
};

const infoPlist = (): readonly EntryPoint[] => {
  const text = Bun.spawnSync(["plutil", "-convert", "json", "-o", "-", join(root, "resources/Info.plist")]).stdout.toString();
  const info = JSON.parse(text) as { readonly CFBundleURLTypes: readonly { readonly CFBundleURLSchemes: readonly string[] }[]; readonly CFBundleDocumentTypes: readonly { readonly LSItemContentTypes: readonly string[] }[]; readonly NSUserActivityTypes: readonly string[] };
  const accepted: readonly (readonly [name: string, route: string])[] = [
    ...info.CFBundleURLTypes.flatMap((type) => type.CFBundleURLSchemes).map((scheme) => [`a ${scheme}: address`, `${scheme}:`] as const),
    ...info.CFBundleDocumentTypes.flatMap((type) => type.LSItemContentTypes).map((type) => [`a ${type} file`, type] as const),
    ...info.NSUserActivityTypes.map((type) => [`activity ${type}`, type] as const),
  ];
  // Each of them can also start Arc, which then opens it by another path.
  return accepted.flatMap(([name, route]) => [
    entry("outside", name, route, "Info.plist"),
    entry("outside", `${name} that starts Arc`, "AppState.urlsToOpenAfterStateRestoration", "Info.plist"),
  ]);
};

const addresses = (): readonly EntryPoint[] => [...new Set([...read("dump/strings.txt").matchAll(/^.*?((?:arc|chrome):\/\/[\w./-]+)/gm)].map((found) => (found[1] ?? "").replace(/\.$/, "")))]
  .map((address) => entry("address", address, address, "strings"));
const settings = (all: ReadonlyMap<string, readonly string[]>): readonly EntryPoint[] => (all.get("PreferencesFeature.ArcPreferencePane") ?? []).map((name) => entry("settings", name, `PreferencesFeature.ArcPreferencePane.${name}`, "Swift types"));

// The engine builds a page's own menu, so Arc's code doesn't list it. This is what Arc's engine showed when recorded.
const pageMenus = (): readonly EntryPoint[] => Object.entries(arcMenus).flatMap(([kind, items]) => items.map((item) => entry("page menu", `${kind} > ${item}`, item, "recorded from Arc's engine")));
const builtInAddresses = (): readonly EntryPoint[] => builtInPages.flatMap((path) => ["arc", "chrome"].map((scheme) => entry("address", `${scheme}://${path}`, `${scheme}://${path}`, "the engine's own pages")));

export const findEntryPoints = (): readonly EntryPoint[] => {
  const types = read("dump/swift-types.swift");
  const all = enums(types);
  const dump = methods(read("dump/objc-classes.re.h"));
  const found = [...menuBar(), ...shortcuts(), ...dockMenu(), ...appCommands(dump), ...appEvents(dump), ...contextMenus(all), ...buttons(all, dump), ...commandBar(all), ...appleScript(), ...infoPlist(), ...addresses(), ...settings(all), ...pageMenus(), ...builtInAddresses()];
  const unique = [...new Map(found.map((one) => [one.id, one])).values()];
  for (const surface of surfaces) if (!unique.some((one) => one.surface === surface)) throw new Error(`nothing found for "${surface}": its source has changed`);
  return unique.toSorted((left, right) => surfaces.indexOf(left.surface) - surfaces.indexOf(right.surface) || (left.id < right.id ? -1 : 1));
};
export const inventoryText = (found: readonly EntryPoint[]): string => `[\n${found.map((one) => `  ${JSON.stringify(one)}`).join(",\n")}\n]\n`;

if (import.meta.main) {
  const found = findEntryPoints();
  if (process.argv.includes("--check")) {
    if (readFileSync(inventoryFile, "utf8") !== inventoryText(found)) throw new Error("resources/entry-points.json is out of date; run bun tools/live/entry-points.ts");
  } else writeFileSync(inventoryFile, inventoryText(found));
  console.log(surfaces.map((surface) => `${surface}: ${found.filter((one) => one.surface === surface).length}`).join(", "));
}
