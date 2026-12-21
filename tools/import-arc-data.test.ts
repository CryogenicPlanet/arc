import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importArchive, importSidebar, replaceMachine, withoutLittleArc } from "./arc-sidebar";
import { addProfiles, needsNewerEngine, settings, stageProfile, swapIn } from "./import-arc-data";

const root = mkdtempSync(join(tmpdir(), "arcmod-import-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const folder = (name: string): string => { const path = join(root, name); mkdirSync(path, { recursive: true }); return path; };

interface Node { readonly id: string; readonly kind: string; readonly children?: readonly Node[] }
const tab = (id: string): Node => ({ id, kind: "tab" });
const list = (id: string, ...children: readonly Node[]): Node => ({ id, kind: "list", children });
const flat = (node: Node): readonly unknown[] => [
  node.id, { id: node.id, title: node.id, data: { [node.kind]: {} }, childrenIds: (node.children ?? []).map(({ id }) => id) },
  ...(node.children ?? []).flatMap(flat),
];
const sidebar = (options: { readonly spaces: readonly { readonly id: string; readonly title?: string; readonly pinned: Node }[]; readonly favorites: Node; readonly sync: string }) => ({
  version: 1,
  sidebarSyncState: options.sync,
  firebaseSyncState: options.sync,
  sidebar: { containers: [{ global: {} }, {
    spaces: options.spaces.flatMap(({ id, title, pinned }) => [id, { id, ...(title ? { title } : {}), profile: { default: true }, containerIDs: ["pinned", pinned.id] }]),
    items: [...options.spaces.flatMap(({ pinned }) => flat(pinned)), ...flat(options.favorites)],
    topAppsContainerIDs: [{ default: true }, options.favorites.id],
  }] },
});
const box = (id: string, ...children: readonly Node[]): Node => ({ id, kind: "itemContainer", children });
const starter = list("basics", { id: "welcome", kind: "welcomeToArc" }, tab("resources"));
const arc = sidebar({ spaces: [{ id: "work", title: "Work", pinned: box("work-pinned", tab("a"), list("f", tab("b"))) }], favorites: box("arc-top", tab("c")), sync: "account" });
const main = (document: unknown) => (document as ReturnType<typeof sidebar>).sidebar.containers[1] as { spaces: unknown[]; items: unknown[]; topAppsContainerIDs: unknown[] };
const ids = (values: readonly unknown[]) => values.filter((value) => typeof value === "string");

describe("sidebar import", () => {
  test("replaces a new ArcMod's starter sidebar and leaves Arc's account state behind", () => {
    const result = importSidebar(arc, sidebar({ spaces: [{ id: "default", pinned: box("p", starter) }], favorites: box("top"), sync: "local" }));
    expect(result).toMatchObject({ spaces: 1, folders: 1, tabs: 3, keptSpaces: 0 });
    expect(result.document["firebaseSyncState"]).toBe("local");
    expect(result.document["sidebarSyncState"]).toBe("local");
    expect(ids(main(result.document).spaces)).toEqual(["work"]);
    expect(main(result.document).items).toEqual(main(arc).items);
    expect(main(result.document).topAppsContainerIDs).toEqual([{ default: true }, "arc-top"]);
  });

  test("keeps ArcMod's own space when it has tabs, without the starter folder", () => {
    const result = importSidebar(arc, sidebar({ spaces: [{ id: "default", pinned: box("p", starter, tab("mine")) }], favorites: box("top"), sync: "local" }));
    expect(result.keptSpaces).toBe(1);
    expect(ids(main(result.document).spaces)).toEqual(["work", "default"]);
    expect(main(result.document).spaces[3]).toMatchObject({ title: "ArcMod" });
    const items = main(result.document).items;
    expect(ids(items)).toContain("mine");
    expect(ids(items)).not.toContain("basics");
    expect(ids(items)).not.toContain("welcome");
    expect(items[items.indexOf("p") + 1]).toMatchObject({ childrenIds: ["mine"] });
  });

  test("stops when ArcMod's own extra profile would be replaced by a different one", () => {
    const inProfile = (id: string, name: string, machineID: string): ReturnType<typeof sidebar> => {
      const document = sidebar({ spaces: [{ id, title: id, pinned: box(`${id}-p`, tab(`${id}-t`)) }], favorites: box(`${id}-top`), sync: "" });
      const container = main(document);
      container.spaces[1] = { ...(container.spaces[1] as object), profile: { custom: { _0: { machineID, directoryBasename: name } } } };
      return document;
    };
    expect(() => importSidebar(inProfile("work", "Profile 1", "m"), inProfile("mine", "Profile 1", "m"))).toThrow("mine");
    expect(importSidebar(inProfile("work", "Profile 1", "m"), inProfile("mine", "Profile 2", "m")).keptSpaces).toBe(1);
    // The same space on both sides: ArcMod's profile came from an earlier import.
    expect(importSidebar(inProfile("work", "Profile 1", "m"), inProfile("work", "Profile 1", "m")).keptSpaces).toBe(0);
  });

  test("reads the main sidebar when a Little Arc window was open", () => {
    const little = sidebar({ spaces: [{ id: "little", pinned: box("lp", tab("link")) }], favorites: box("lt"), sync: "" });
    const open = { ...arc, sidebar: { containers: [{ littleBrowser: { _0: "window" } }, little.sidebar.containers[1], ...arc.sidebar.containers] } };
    const own = sidebar({ spaces: [{ id: "default", pinned: box("p", starter) }], favorites: box("top"), sync: "local" });
    expect(importSidebar(open, own).document).toEqual(importSidebar(arc, own).document);
    const ownOpen = { ...own, sidebar: { containers: [{ littleBrowser: { _0: "window" } }, little.sidebar.containers[1], ...own.sidebar.containers] } };
    expect(importSidebar(arc, ownOpen).document).toEqual(importSidebar(arc, own).document);
    expect(withoutLittleArc({ windows: [{ id: "a" }, { id: "b", style: { little: {} } }] })).toEqual({ windows: [{ id: "a" }] });
  });

  test("importing twice gives the same sidebar", () => {
    const once = importSidebar(arc, sidebar({ spaces: [{ id: "default", pinned: box("p", tab("mine")) }], favorites: box("top"), sync: "local" })).document;
    expect(importSidebar(arc, once).document).toEqual(once);
  });

  test("keeps ArcMod's own tabs in a space that also holds some of Arc's", () => {
    const own = sidebar({ spaces: [{ id: "mine", title: "Mine", pinned: box("p", tab("a"), list("f", tab("inside")), tab("only-here")) }], favorites: box("top"), sync: "local" });
    const result = importSidebar(arc, own);
    expect(result.keptSpaces).toBe(1);
    const { items, spaces } = main(result.document);
    expect(ids(spaces)).toEqual(["work", "mine"]);
    expect(items[items.indexOf("p") + 1]).toMatchObject({ childrenIds: ["inside", "only-here"] });
    expect(items[items.indexOf("inside") + 1]).toMatchObject({ parentID: "p" });
    expect(new Set(ids(items)).size).toBe(ids(items).length); // nothing twice
  });

  test("refuses formats it doesn't know", () => {
    const own = sidebar({ spaces: [], favorites: box("top"), sync: "local" });
    expect(() => importSidebar({ ...arc, version: 2 }, own)).toThrow("version");
    expect(() => importSidebar({ version: 1, sidebar: { containers: [] } }, own)).toThrow("no spaces");
    expect(() => importSidebar({ version: 1, sidebar: { containers: [{ global: {} }, { spaces: ["odd"], items: [], topAppsContainerIDs: [] }] } }, own)).toThrow("spaces");
  });

  test("moves profiles to ArcMod's machine ID", () => {
    expect(replaceMachine({ custom: { _0: { directoryBasename: "Profile 1", machineID: "old" } }, list: ["old", "other"] }, "old", "new"))
      .toEqual({ custom: { _0: { directoryBasename: "Profile 1", machineID: "new" } }, list: ["new", "other"] });
  });

  test("joins archives without repeats", () => {
    const result = importArchive({ version: 1, items: ["a", { n: 1 }, "b", { n: 2 }] }, { version: 1, items: ["b", { n: 3 }, "c", { n: 4 }] });
    expect(result).toEqual({ document: { version: 1, items: ["a", { n: 1 }, "b", { n: 2 }, "c", { n: 4 }] }, items: 2 });
  });
});

const database = (path: string, version: number, compatible: number, words: readonly string[]): void => {
  const file = new Database(path);
  file.run("CREATE TABLE meta (key TEXT, value TEXT)");
  file.run("INSERT INTO meta VALUES ('version', ?), ('last_compatible_version', ?)", [String(version), String(compatible)]);
  file.run("CREATE TABLE keywords (word TEXT)");
  for (const word of words) file.run("INSERT INTO keywords VALUES (?)", [word]);
  file.close();
};
const words = (path: string): readonly unknown[] => {
  const file = new Database(path, { readonly: true });
  try { return file.query("SELECT word FROM keywords").values().flat(); } finally { file.close(); }
};

describe("profile import", () => {
  test("copies databases ArcMod's engine can open and keeps its own for the rest", () => {
    const [source, current, staging] = [folder("arc"), folder("mod"), join(root, "staged")];
    database(join(source, "Cookies"), 25, 24, ["arc"]);
    database(join(current, "Cookies"), 24, 24, ["mod"]);
    database(join(source, "Web Data"), 161, 160, ["arc"]);
    database(join(current, "Web Data"), 156, 151, ["mod"]);
    writeFileSync(join(source, "Web Data-journal"), "");
    mkdirSync(join(source, "Sessions"));
    writeFileSync(join(source, "Preferences"), "{}");
    expect(needsNewerEngine(join(source, "Cookies"), join(current, "Cookies"), true)).toBe(false);
    expect(stageProfile(source, current, current, staging, true)).toEqual(["Web Data"]);
    expect(words(join(staging, "Cookies"))).toEqual(["arc"]);
    expect(words(join(staging, "Web Data"))).toEqual(["arc"]); // Arc's rows…
    expect(needsNewerEngine(join(staging, "Web Data"), join(current, "Web Data"), true)).toBe(false); // …in ArcMod's database
    expect(words(join(source, "Web Data"))).toEqual(["arc"]);
    expect(words(join(current, "Web Data"))).toEqual(["mod"]);
    expect(existsSync(join(staging, "Web Data.arc"))).toBe(false);
    expect(existsSync(join(staging, "Web Data-journal"))).toBe(false);
    expect(existsSync(join(staging, "Sessions"))).toBe(false);
    expect(existsSync(join(staging, "Preferences"))).toBe(true);
  });

  test("gives a profile ArcMod doesn't have Arc's autofill, without another profile's", () => {
    const [source, reference, staging] = [folder("extra/arc"), folder("extra/default"), join(root, "extra/staged")];
    database(join(source, "Web Data"), 161, 160, ["arc"]);
    database(join(reference, "Web Data"), 156, 151, ["mod"]);
    stageProfile(source, join(root, "extra/none"), reference, staging, true);
    expect(words(join(staging, "Web Data"))).toEqual(["arc"]);
    expect(needsNewerEngine(join(staging, "Web Data"), join(reference, "Web Data"), true)).toBe(false);
  });

  test("stops when sign-ins or passwords need a newer engine, or a version can't be read", () => {
    const [source, current] = [folder("strict/arc"), folder("strict/mod")];
    database(join(source, "Cookies"), 30, 30, ["arc"]);
    database(join(current, "Cookies"), 24, 24, ["mod"]);
    expect(() => stageProfile(source, current, current, join(root, "strict/staged"), true)).toThrow("Cookies");
    expect(needsNewerEngine(join(source, "Cookies"), join(current, "Missing"), true)).toBe(true);
    expect(needsNewerEngine(join(source, "Cookies"), join(current, "Missing"), false)).toBe(false);
    writeFileSync(join(source, "Broken"), Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.alloc(4096, 7)]));
    expect(() => needsNewerEngine(join(source, "Broken"), join(current, "Cookies"), true)).toThrow("can't read Broken");
  });

  test("compares with a write-ahead-log database that can't be opened read-only, and leaves it alone", () => {
    const [source, current] = [folder("wal/arc"), folder("wal/mod")];
    database(join(source, "DIPS"), 10, 10, ["arc"]);
    database(join(current, "DIPS"), 9, 9, ["mod"]);
    const wal = new Database(join(current, "DIPS"));
    wal.run("PRAGMA journal_mode = WAL");
    wal.close();
    for (const suffix of ["-wal", "-shm"]) rmSync(join(current, `DIPS${suffix}`), { force: true });
    const before = readFileSync(join(current, "DIPS"));
    expect(needsNewerEngine(join(source, "DIPS"), join(current, "DIPS"), true)).toBe(true);
    expect(readFileSync(join(current, "DIPS")).equals(before)).toBe(true);
    expect(readdirSync(current)).toEqual(["DIPS"]);
    expect(readdirSync(source)).toEqual(["DIPS"]);
  });

  test("lists Arc's extra profiles in ArcMod's Local State", () => {
    const state = addProfiles({ other: 1, profile: { info_cache: { Default: { name: "Mod" } }, profiles_order: ["Default"] } },
      { profile: { info_cache: { Default: { name: "Arc" }, "Profile 1": { name: "Work" } } } }, ["Profile 1"]);
    expect(state).toEqual({ other: 1, profile: { info_cache: { Default: { name: "Mod" }, "Profile 1": { name: "Work" } }, profiles_order: ["Default", "Profile 1"] } });
  });

  test("puts everything back when a step fails", () => {
    const [staging, target, backup] = [folder("swap/staging"), folder("swap/target"), join(root, "swap/backup")];
    for (const [path, text] of [[staging, "new"], [target, "old"]] as const) for (const name of ["one", "two"]) writeFileSync(join(path, name), text);
    expect(() => swapIn(staging, target, backup, ["one", "two", "missing"])).toThrow();
    expect(["one", "two"].map((name) => readFileSync(join(target, name), "utf8"))).toEqual(["old", "old"]);
    const undo = swapIn(staging, target, backup, ["one", "two"]);
    expect(["one", "two"].map((name) => readFileSync(join(target, name), "utf8"))).toEqual(["new", "new"]);
    expect(readFileSync(join(backup, "one"), "utf8")).toBe("old");
    undo();
    expect(["one", "two"].map((name) => readFileSync(join(target, name), "utf8"))).toEqual(["old", "old"]);
  });

  test("reports each step to the import window", () => {
    const home = folder("json/home");
    const [source, target, stubs] = [folder("json/home/Library/Application Support/Arc"), folder("json/home/Library/Application Support/ArcMod"), folder("json/stubs")];
    // No browser is running, and neither has any settings.
    writeFileSync(join(stubs, "pgrep"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    writeFileSync(join(stubs, "defaults"), '#!/bin/sh\n[ "$1" = export ] && [ "$3" != - ] && echo saved > "$3"\nexit 0\n', { mode: 0o755 });
    const run = (...args: readonly string[]): readonly unknown[] =>
      Bun.spawnSync([process.execPath, join(import.meta.dir, "import-arc-data.ts"), "--json", ...args], { env: { ...process.env, HOME: home, PATH: `${stubs}:/usr/bin:/bin` } })
        .stdout.toString().trim().split("\n").map((line): unknown => JSON.parse(line));
    const failed = { event: "failed", message: expect.any(String) };
    expect(run("--check")).toEqual([failed]);

    for (const data of [source, target]) {
      mkdirSync(join(data, "User Data/Default"), { recursive: true });
      writeFileSync(join(data, "User Data/Default/Preferences"), "{}");
    }
    expect(run("--check")).toEqual([failed]); // ArcMod hasn't been opened yet
    // Chromium allows comments in an unpacked extension's manifest; without its name, the folder's is used.
    writeFileSync(join(folder("json/Only in ArcMod"), "manifest.json"), '{ // mine\n"name": "x" }');
    // Both browsers have one extension, and ArcMod has one more. Chromium's own parts (location 5) don't count.
    const both = { location: 1, manifest: { name: "In both" } };
    writeFileSync(join(source, "User Data/Default/Secure Preferences"), JSON.stringify({ extensions: { settings: { both } } }));
    writeFileSync(join(target, "User Data/Default/Secure Preferences"), JSON.stringify({ extensions: { settings: {
      both, own: { location: 4, path: folder("json/Only in ArcMod") }, part: { location: 5, manifest: { name: "PDF viewer" } },
    } } }));
    writeFileSync(join(source, "StorableSidebar.json"), JSON.stringify(arc));
    writeFileSync(join(target, "StorableSidebar.json"), JSON.stringify(sidebar({ spaces: [{ id: "default", pinned: box("p", starter) }], favorites: box("top"), sync: "local" })));
    const found = { event: "found", spaces: 1, folders: 1, tabs: 3, archived: 0 };
    expect(run("--check")).toEqual([found]);
    expect(readdirSync(target).toSorted()).toEqual(["StorableSidebar.json", "User Data"]);
    expect(run("--wait")).toEqual([found, ...["profile", "spaces", "finish"].map((step) => ({ event: "step", step })),
      { event: "done", keptSpaces: 0, backup: expect.stringContaining("pre-import-"), lostExtensions: ["Only in ArcMod"] }]);
    expect(ids(main(JSON.parse(readFileSync(join(target, "StorableSidebar.json"), "utf8"))).spaces)).toEqual(["work"]);
  });

  test("never copies account, sync or AI settings", () => {
    expect(settings.filter((key) => /sync|firebase|max|analytics|share|machine|tidy|rename|preview|update|instant|hover|ask/i.test(key))).toEqual([]);
  });
});
