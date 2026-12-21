// Arc's sidebar (StorableSidebar.json): spaces, favorites, folders, pinned and Today tabs. Arc writes its Swift
// dictionaries as flat [key, value, key, value…] arrays. `sidebar` is what the app shows; `sidebarSyncState` and
// `firebaseSyncState` belong to the Arc account, so they never move to ArcMod.

type Json = { readonly [key: string]: unknown };
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): readonly string[] => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);

const pairs = (value: unknown, what: string): readonly (readonly [unknown, unknown])[] => {
  if (!Array.isArray(value) || value.length % 2 !== 0) throw new Error(`ArcMod doesn't recognize Arc's ${what}`);
  return Array.from({ length: value.length / 2 }, (_, i) => [value[i * 2], value[i * 2 + 1]] as const);
};

interface Entry { readonly id: string; readonly value: Json }
const entries = (value: unknown, what: string): readonly Entry[] => pairs(value, what).map(([id, entry]) => {
  if (typeof id !== "string" || !isRecord(entry)) throw new Error(`ArcMod doesn't recognize Arc's ${what}`);
  return { id, value: entry };
});

interface Sidebar {
  readonly spaces: readonly Entry[];
  readonly items: readonly Entry[];
  // [profile, container id] for each profile's favorites
  readonly favorites: readonly (readonly [unknown, unknown])[];
}

const mainContainer = (document: unknown): readonly [which: Json, main: Json] => {
  if (!isRecord(document) || document["version"] !== 1) throw new Error("ArcMod doesn't recognize Arc's sidebar version");
  const sidebar = document["sidebar"];
  const containers: unknown = isRecord(sidebar) ? sidebar["containers"] : undefined;
  // [which, sidebar] pairs: every open Little Arc window saves a small sidebar of its own beside the main ("global") one.
  const [which, main] = pairs(containers, "sidebar").find(([which]) => isRecord(which) && "global" in which) ?? [];
  if (!isRecord(which) || !isRecord(main) || !("spaces" in main)) throw new Error("Arc's sidebar has no spaces");
  return [which, main];
};

const readSidebar = (document: unknown): Sidebar => {
  const [, main] = mainContainer(document);
  return {
    spaces: entries(main["spaces"], "spaces"),
    items: entries(main["items"], "tabs"),
    favorites: pairs(main["topAppsContainerIDs"], "favorites"),
  };
};

const kind = (item: Json): string => (isRecord(item["data"]) ? Object.keys(item["data"])[0] ?? "" : "");

// An item and everything in it, without the dropped folders or the tabs that Arc's sidebar already brings. Something of
// ArcMod's own inside a folder that came from Arc moves up to the nearest folder that stays.
const ownItems = (items: ReadonlyMap<string, Json>, root: string, dropped: ReadonlySet<string>, fromArc: ReadonlySet<string>): readonly Entry[] => {
  const resolve = (id: string): readonly string[] =>
    !items.has(id) || dropped.has(id) ? [] : fromArc.has(id) ? strings(items.get(id)?.["childrenIds"]).flatMap(resolve) : [id];
  const collect = (id: string, parent?: string): readonly Entry[] => {
    const item = items.get(id) ?? {};
    const children = strings(item["childrenIds"]).flatMap(resolve);
    return [{ id, value: { ...item, ...(parent === undefined ? {} : { parentID: parent }), childrenIds: children } }, ...children.flatMap((child) => collect(child, id))];
  };
  return items.has(root) && !fromArc.has(root) ? collect(root) : [];
};

// Every new profile starts with an "Arc Basics" folder: the only folder holding the "Getting Started" page.
const starterFolders = (items: ReadonlyMap<string, Json>): ReadonlySet<string> => new Set([...items]
  .filter(([, item]) => kind(item) === "list" && strings(item["childrenIds"]).some((child) => kind(items.get(child) ?? {}) === "welcomeToArc"))
  .map(([id]) => id));

// Profiles and tabs name the install they belong to; move that to ArcMod's own.
export const replaceMachine = (value: unknown, from: string, to: string): unknown => {
  if (value === from) return to;
  if (Array.isArray(value)) return value.map((item) => replaceMachine(item, from, to));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceMachine(item, from, to)]));
  return value;
};

// Little Arc windows keep their tab in a sidebar of their own, which isn't imported.
export const withoutLittleArc = (windows: unknown): unknown =>
  isRecord(windows) && Array.isArray(windows["windows"])
    ? { ...windows, windows: windows["windows"].filter((window) => !(isRecord(window) && isRecord(window["style"]) && "little" in window["style"])) }
    : windows;

export interface SidebarImport {
  readonly document: Json;
  readonly spaces: number;
  readonly folders: number;
  readonly tabs: number;
  readonly keptSpaces: number;
}

// The folder of a space's profile ("Profile 1"), or undefined for the default one.
const profileFolder = (profile: unknown): string | undefined => {
  if (!isRecord(profile)) return undefined;
  const folder = profile["directoryBasename"];
  if (typeof folder === "string") return folder;
  return Object.values(profile).map(profileFolder).find((name) => name !== undefined);
};

// Arc's spaces, favorites, folders and tabs, then any ArcMod space of its own that has tabs in it.
export const importSidebar = (arc: unknown, arcMod: unknown): SidebarImport => {
  const source = readSidebar(arc);
  const current = readSidebar(arcMod);
  if (!isRecord(arcMod)) throw new Error("ArcMod's sidebar isn't readable");
  const sourceItems = new Set(source.items.map(({ id }) => id));
  const sourceSpaces = new Set(source.spaces.map(({ id }) => id));
  const currentItems = new Map(current.items.map(({ id, value }) => [id, value] as const));
  const starter = starterFolders(currentItems);

  const kept = current.spaces.filter(({ id }) => !sourceSpaces.has(id)).flatMap((space) => {
    const items = strings(space.value["containerIDs"]).flatMap((id) => ownItems(currentItems, id, starter, sourceItems));
    return items.some(({ value }) => kind(value) === "tab") ? [{ space, items }] : [];
  });
  // Profiles are matched by folder name. An extra ArcMod profile that isn't from an earlier import would be replaced
  // by an unrelated one of Arc's, so stop before anything changes.
  const arcProfiles = new Set(source.spaces.map(({ value }) => profileFolder(value["profile"])));
  const imported = new Set(current.spaces.filter(({ id, value }) =>
    source.spaces.some((space) => space.id === id && profileFolder(space.value["profile"]) === profileFolder(value["profile"]))).map(({ value }) => profileFolder(value["profile"])));
  const clash = kept.find(({ space }) => {
    const folder = profileFolder(space.value["profile"]);
    return folder !== undefined && arcProfiles.has(folder) && !imported.has(folder);
  });
  if (clash) {
    const title = clash.space.value["title"];
    throw new Error(`Your ArcMod space “${typeof title === "string" ? title : "ArcMod"}” uses a profile that importing would replace with a different one of Arc's. In ArcMod, switch that space to the default profile, then import again`);
  }
  const keptItems = kept.flatMap(({ items }) => items);
  const keptSpaces = kept.map(({ space }) => ({ id: space.id, value: { ...space.value, title: space.value["title"] ?? "ArcMod" } }));
  const profiles = new Set(source.favorites.map(([profile]) => JSON.stringify(profile)));
  const keptFavorites = current.favorites.filter(([profile]) => !profiles.has(JSON.stringify(profile)));
  const favoriteItems = keptFavorites.flatMap(([, root]) => (typeof root === "string" ? ownItems(currentItems, root, starter, sourceItems) : []));

  const flat = (list: readonly Entry[]): readonly unknown[] => list.flatMap(({ id, value }) => [id, value]);
  const [which, own] = mainContainer(arcMod);
  const main = {
    ...own,
    spaces: flat([...source.spaces, ...keptSpaces]),
    items: flat([...source.items, ...keptItems, ...favoriteItems]),
    topAppsContainerIDs: [...source.favorites, ...keptFavorites].flat(),
  };
  const sidebar = isRecord(arcMod["sidebar"]) ? arcMod["sidebar"] : {};
  const count = (name: string): number => source.items.filter(({ value }) => kind(value) === name).length;
  return {
    document: { ...arcMod, sidebar: { ...sidebar, containers: [which, main] } },
    spaces: source.spaces.length,
    folders: count("list"),
    tabs: count("tab"),
    keptSpaces: keptSpaces.length,
  };
};

// Archived tabs, keyed like the sidebar's items. Arc's come first; ArcMod keeps any of its own that Arc doesn't have.
export const importArchive = (arc: unknown, arcMod: unknown): { readonly document: Json; readonly items: number } => {
  const read = (document: unknown): readonly Entry[] => {
    if (!isRecord(document) || document["version"] !== 1) throw new Error("ArcMod doesn't recognize Arc's archive");
    return entries(document["items"], "archive");
  };
  const source = read(arc);
  const ids = new Set(source.map(({ id }) => id));
  const own = arcMod === undefined ? [] : read(arcMod).filter(({ id }) => !ids.has(id));
  return { document: { version: 1, items: [...source, ...own].flatMap(({ id, value }) => [id, value]) }, items: source.length };
};
