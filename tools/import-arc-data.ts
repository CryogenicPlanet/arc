// Move stock Arc into the everyday ArcMod: logins, site storage, extensions, history, permissions, spaces,
// favorites, folders, pinned and Today tabs, the archive, link rules and settings.
//   bun tools/import-arc-data.ts [--check | --logins-only] [--wait | --quit-arcmod] [--relaunch [--app <ArcMod.app>]] [--json]
// --check reads Arc's sidebar and reports what would move, changing nothing (both browsers can stay open).
// --logins-only leaves ArcMod's spaces, tabs, archive and settings alone.
// --wait waits for both browsers to be closed instead of failing while either runs, and --quit-arcmod also asks
// ArcMod to quit; --relaunch reopens ArcMod afterwards, even if the import failed. --json prints one JSON event per
// line: ArcMod's import window (mods/import/ImportWindow.swift) runs a compiled copy with --wait --json.
// Arc and the everyday ArcMod both encrypt secrets with the Keychain's "Arc Safe Storage" item, so the
// profile is copied as is: nothing is decrypted. Test builds keep their data under Chromium's fixed test key
// (--use-mock-keychain), so real sessions are never imported into them.
// Arc's data is only read. Everything is prepared next to ArcMod's data and then swapped in; what it replaces is
// kept in "pre-import-<time>" and put back if any step fails.
import { Database } from "bun:sqlite";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { sessionIdentity } from "./agent-session";
import { importArchive, importSidebar, replaceMachine, type SidebarImport, withoutLittleArc } from "./arc-sidebar";

const ARC_DOMAIN = "company.thebrowser.Browser";

// Transient caches, tab sessions, and Google sync/push identities that belong to stock Arc.
const excluded = new Set([
  "LOCK", "LOG", "LOG.old", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache",
  "Sessions", "Session Storage", "Sync Data", "trusted_vault.pb", "passkey_enclave_state", "GCM Store",
]);

// Sidebar and archive icons, easels and captures: Arc's files, plus any ArcMod already has.
const sharedFolders = ["SidebarItemsFaviconCache", "ArchiveItemsFaviconCache", "ArchiveSnapshotCache", "StorableARCDocuments", "Captures", "BoostsImageCache"];
// Custom shortcuts, link rules (Air Traffic Control), Boosts, command bar ranking and open windows.
const plainFiles = ["StorableKeyBindings.json", "StorableLinkRouting.json", "StorableBoostsData.json", "StorableCommandBarAdditionalRanking.json", "StorableWindows.json"];

// Choices made in Arc's Settings. Account, sync, AI, update and one-time-notice keys stay behind; ArcMod sets its own.
export const settings = [
  "appearance", "arcAlwaysAllowedLinkToSchemesPerSite", "ArcFastAnimations", "autoArchiveLittleArcTimeThreshold",
  "autoArchiveTimeThreshold", "autoArchiveTimeThresholdsPerProfile", "autoCleanInactiveTabsEnabled", "autoCleanInactiveTabsThreshold",
  "autoPipDisabledForHosts", "autoPipGloballyDisabled", "contentWindowDraggingEnabled", "controlKeyShowsTypeTravel",
  "developerModeEnabledForHosts", "disableShiftClickToOpenLinksInModal", "domainToProfilePreferences", "dragToCaptureDisabled",
  "excludeFavoritesInSwitchToNthTab", "globalLittleBrowserHotkeyEnabled", "hasDisabledBoostsInPreferences", "modalEnabled",
  "nativeAdBlockEnabled", "openExternalLinksInLittleBrowserEnabled", "optionCommandClickLittleArcEntryPointEnabled", "playUserInterfaceSoundsDisabled",
  "portraitCaptureBackground", "portraitCaptureColorPercentage", "portraitCaptureHidesWatermark", "saveCaptureToLibrary",
  "shouldWarnBeforeQuitting", "showSpaceHeaderOnSingleUnnamedSpaces", "switchToNinthSidebarItemEnabled", "tabReorderingHapticsDisabled",
  "toolbarShowFullURLsEnabledPreference", "topAppsBadgingDisabledHosts", "topAppsSubtitleDisabledHosts", "topBarURLEnabled",
  "translateNeverHosts", "translateSourceLanguagesAlwaysOrNever",
] as const;

// Autofill and search shortcuts, for when the whole database is too new to copy.
const userTables = ["keywords", "autofill", "addresses", "address_type_tokens", "credit_cards", "local_ibans", "local_stored_cvc"];

const run = (command: string, args: readonly string[], input?: string): string => {
  const result = Bun.spawnSync([command, ...args], { stdin: input === undefined ? "ignore" : Buffer.from(input), stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`${command} failed: ${result.stderr.toString().trim()}`);
  return result.stdout.toString();
};

const isRunning = (pattern: string): boolean => Bun.spawnSync(["pgrep", "-f", pattern]).exitCode === 0;

// Ctrl-C, or closing the Terminal window, stops between steps, so nothing is left half done.
const interruption = { stopped: false };
const checkInterrupted = async (): Promise<void> => {
  await Bun.sleep(0);
  if (interruption.stopped) throw new Error("cancelled; nothing was changed");
};

export type ImportEvent =
  | { readonly event: "found"; readonly spaces: number; readonly folders: number; readonly tabs: number; readonly archived: number }
  | { readonly event: "waiting"; readonly arc: boolean; readonly arcMod: boolean }
  | { readonly event: "step"; readonly step: "profile" | "spaces" | "finish" }
  | { readonly event: "done"; readonly keptSpaces: number; readonly backup: string; readonly lostExtensions: readonly string[] }
  | { readonly event: "failed"; readonly message: string };

// The same moment for a window (--json) or a person reading the terminal.
const report = (event: ImportEvent, ...lines: readonly string[]): void => {
  if (process.argv.includes("--json")) console.log(JSON.stringify(event));
  else for (const line of lines) console.log(line);
};

// Either browser can be opened again while this waits for the other, so both have to be closed at once.
const waitUntilClosed = async (arc: () => boolean, arcMod: () => boolean, name: string): Promise<void> => {
  const wait = async (shown: string): Promise<void> => {
    const open = { arc: arc(), arcMod: arcMod() };
    if (!open.arc && !open.arcMod) return;
    const state = JSON.stringify(open);
    if (state !== shown) {
      report({ event: "waiting", ...open }, open.arcMod ? `Waiting for ${name} to quit (confirm in ${name} if it asks)…`
        : `Quit Arc to continue, and leave ${name} closed: both have to be closed while your profile is copied.`);
    }
    await checkInterrupted();
    await Bun.sleep(400);
    return wait(state);
  };
  await wait("");
};

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
// For what's only nice to know: undefined if the file is missing, unreadable or not plain JSON.
const tryReadJson = (path: string): unknown => {
  try { return readJson(path); } catch { return undefined; }
};
const isRecord = (value: unknown): value is { readonly [key: string]: unknown } => typeof value === "object" && value !== null && !Array.isArray(value);
const clone = (from: string, to: string): void => {
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  run("cp", ["-cRp", from, to]);
};

const isDatabase = (path: string): boolean => {
  if (!statSync(path).isFile()) return false;
  const header = Buffer.alloc(15);
  const file = openSync(path, "r");
  try {
    return readSync(file, header, 0, 15, 0) === 15 && header.toString() === "SQLite format 3";
  } finally {
    closeSync(file);
  }
};

// Only for our own copies: a write-ahead-log database can't always be opened read-only, and opening it for writing lets
// SQLite finish a write that was cut short. undefined: the database doesn't record a version.
const databaseVersion = (path: string, key: "version" | "last_compatible_version"): number | undefined => {
  try {
    const database = new Database(path, { readwrite: true });
    try {
      if (!database.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get()) return undefined;
      const row: unknown = database.query("SELECT value FROM meta WHERE key = ?").get(key);
      const version = isRecord(row) ? Number(row["value"]) : Number.NaN;
      return Number.isFinite(version) ? version : undefined;
    } finally {
      database.close();
    }
  } catch (error) {
    throw new Error(`can't read ${basename(path)} (${error instanceof Error ? error.message : String(error)}); open and quit both browsers once, then try again`);
  }
};

// Arc updates its engine more often than ArcMod does. Chromium refuses a database marked as needing a newer
// version than it knows. stagedFile is our copy of Arc's. newerEngine decides when ArcMod has no such database to compare with.
export const needsNewerEngine = (stagedFile: string, arcModFile: string, newerEngine: boolean): boolean => {
  if (!isDatabase(stagedFile)) return false;
  const required = databaseVersion(stagedFile, "last_compatible_version");
  if (required === undefined) return false;
  if (!existsSync(arcModFile) || !isDatabase(arcModFile)) return newerEngine;
  const scratch = `${stagedFile}.arcmod`;
  const scratchFiles = ["", "-wal", "-journal", "-shm"];
  for (const suffix of scratchFiles) if (existsSync(arcModFile + suffix)) clone(arcModFile + suffix, scratch + suffix);
  const known = ((): number | undefined => {
    try {
      return databaseVersion(scratch, "version");
    } finally {
      for (const suffix of scratchFiles) rmSync(scratch + suffix, { force: true });
    }
  })();
  return known === undefined ? newerEngine : required > known;
};

// With empty, the database is another profile's and only its tables are wanted.
export const copyUserRows = (arcFile: string, stagedFile: string, empty = false): readonly string[] => {
  const database = new Database(stagedFile);
  try {
    database.run("ATTACH DATABASE ? AS arc", [arcFile]);
    const copied = userTables.filter((table) => {
      const schema = (owner: "main" | "arc"): string | undefined => {
        const row: unknown = database.query(`SELECT sql FROM ${owner}.sqlite_master WHERE type = 'table' AND name = ?`).get(table);
        return isRecord(row) ? String(row["sql"]) : undefined;
      };
      const rows: unknown = schema("arc") === undefined ? undefined : database.query(`SELECT count(*) AS n FROM arc.${table}`).get();
      return schema("arc") === schema("main") && isRecord(rows) && Number(rows["n"]) > 0;
    });
    const present = userTables.filter((table) => database.query("SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = ?").get(table));
    database.transaction(() => {
      if (empty) for (const table of present) database.run(`DELETE FROM main.${table}`);
      for (const table of copied) {
        database.run(`DELETE FROM main.${table}`);
        database.run(`INSERT INTO main.${table} SELECT * FROM arc.${table}`);
      }
    })();
    return copied;
  } finally {
    database.close();
  }
};

const profileName = /^(Default|Profile \d+)$/;

const sideFiles = ["", "-journal", "-wal", "-shm"] as const;

// Copies first and only then looks inside: opening a database, even read-only, can tidy up files beside it.
// Returns the databases that couldn't be copied as they are.
export const stageProfile = (source: string, current: string, reference: string, staging: string, newerEngine: boolean): readonly string[] => {
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  const files = readdirSync(source).filter((entry) => !excluded.has(entry));
  for (const entry of files) clone(join(source, entry), join(staging, entry));
  const tooNew = files.filter((entry) => needsNewerEngine(join(staging, entry), join(reference, entry), newerEngine));
  // Without these the import would look complete and sign you out everywhere.
  const essential = tooNew.filter((entry) => entry === "Cookies" || entry === "Login Data" || entry === "Login Data For Account");
  if (essential.length > 0) throw new Error(`Arc's ${essential.join(" and ")} need a newer engine than ArcMod has; update ArcMod, open it once and try again`);
  for (const entry of tooNew) {
    const copy = join(staging, `${entry}.arc`);
    for (const suffix of sideFiles) if (existsSync(join(staging, entry + suffix))) renameSync(join(staging, entry + suffix), copy + suffix);
    const own = existsSync(join(current, entry));
    const base = own ? current : reference;
    if (own || (entry === "Web Data" && existsSync(join(reference, entry)))) {
      for (const suffix of sideFiles) if (existsSync(join(base, entry + suffix))) clone(join(base, entry + suffix), join(staging, entry + suffix));
      copyUserRows(copy, join(staging, entry), !own);
    }
    for (const suffix of sideFiles) rmSync(copy + suffix, { force: true });
  }
  return tooNew;
};

// The extensions someone added to a profile (from the store, 1, or loaded unpacked, 4), by ID.
const extensions = (profile: string): ReadonlyMap<string, string> => new Map(["Preferences", "Secure Preferences"].flatMap((file) => {
  const preferences = tryReadJson(join(profile, file));
  const section = isRecord(preferences) ? preferences["extensions"] : undefined;
  const list = isRecord(section) ? section["settings"] : undefined;
  return Object.entries(isRecord(list) ? list : {}).flatMap(([id, value]): readonly (readonly [string, string])[] => {
    if (!isRecord(value) || (value["location"] !== 1 && value["location"] !== 4)) return [];
    // Chromium doesn't copy an unpacked extension's manifest, and allows comments in it.
    const folder = typeof value["path"] === "string" && value["location"] === 4 ? value["path"] : undefined;
    const manifest = value["manifest"] ?? (folder === undefined ? undefined : tryReadJson(join(folder, "manifest.json")));
    const name = isRecord(manifest) ? manifest["name"] : undefined;
    return [[id, typeof name === "string" && !name.startsWith("__MSG_") ? name : folder === undefined ? id : basename(folder)]];
  });
}));

// ArcMod's profile is replaced by Arc's, so extensions only ArcMod had have to be added again.
export const lostExtensions = (arcMod: string, arc: string): readonly string[] => {
  const kept = extensions(arc);
  return [...extensions(arcMod)].filter(([id]) => !kept.has(id)).map(([, name]) => name).toSorted();
};

// Chromium lists its profiles in Local State; add Arc's extra ones to ArcMod's list.
export const addProfiles = (arcMod: unknown, arc: unknown, names: readonly string[]): unknown => {
  const profiles = (state: unknown) => (isRecord(state) && isRecord(state["profile"]) ? state["profile"] : {});
  const cache = (state: unknown) => { const list = profiles(state)["info_cache"]; return isRecord(list) ? list : {}; };
  const order = profiles(arcMod)["profiles_order"];
  const known: readonly unknown[] = Array.isArray(order) ? order : Object.keys(cache(arcMod));
  return {
    ...(isRecord(arcMod) ? arcMod : {}),
    profile: {
      ...profiles(arcMod),
      info_cache: { ...cache(arcMod), ...Object.fromEntries(names.map((name) => [name, cache(arc)[name] ?? {}])) },
      profiles_order: [...known, ...names.filter((name) => !known.includes(name))],
    },
  };
};

// Swap each staged entry in, keeping what it replaces. Any failure puts everything back, and so does the result.
export const swapIn = (staging: string, target: string, backup: string, entries: readonly string[]): (() => void) => {
  const undo: (() => void)[] = [];
  const move = (from: string, to: string): void => {
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    renameSync(from, to);
    undo.unshift(() => renameSync(to, from));
  };
  // Every step runs, even after one that fails.
  const putBack = (): void => {
    const failed = undo.flatMap((step) => { try { step(); return []; } catch (error) { return [error]; } });
    if (failed.length > 0) throw new AggregateError(failed, `some of what was there before couldn't be put back; it's in ${backup}`);
  };
  try {
    for (const entry of entries) {
      if (existsSync(join(target, entry))) move(join(target, entry), join(backup, entry));
      move(join(staging, entry), join(target, entry));
    }
  } catch (error) {
    putBack();
    throw error;
  }
  return putBack;
};

// Chromium links SingletonLock to "<host>-<pid>" while a browser has a data folder open, wherever the app is and
// whatever it's called.
export const isOpen = (data: string): boolean => {
  try {
    const pid = Number(/-(\d+)$/.exec(readlinkSync(join(data, "User Data/SingletonLock")))?.[1]);
    return pid > 0 && Bun.spawnSync(["ps", "-o", "comm=", "-p", String(pid)]).stdout.toString().trim().endsWith("/Contents/MacOS/Arc");
  } catch {
    return false; // no lock
  }
};

const engineVersion = (data: string): number => {
  const file = join(data, "User Data/Last Version");
  return existsSync(file) ? Number.parseInt(readFileSync(file, "utf8"), 10) : Number.NaN;
};

const setting = (domain: string, key: string): string | undefined => {
  const exported = run("defaults", ["export", domain, "-"]);
  const result = Bun.spawnSync(["plutil", "-extract", key, "xml1", "-o", "-", "-"], { stdin: Buffer.from(exported), stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) return undefined;
  return /<plist[^>]*>\s*([\s\S]*?)\s*<\/plist>/.exec(result.stdout.toString())?.[1];
};

const copySettings = (domain: string, machines: readonly [string, string] | undefined): number => {
  const values = settings.flatMap((key) => {
    const value = setting(ARC_DOMAIN, key);
    return value === undefined ? [] : [[key, machines ? value.replaceAll(...machines) : value] as const];
  });
  for (const [key, value] of values) run("defaults", ["write", domain, key, value]);
  return values.length;
};

const machineId = (domain: string): string | undefined => {
  const result = Bun.spawnSync(["defaults", "read", domain, "machineID"], { stdout: "pipe", stderr: "ignore" });
  return result.exitCode === 0 ? result.stdout.toString().trim() || undefined : undefined;
};

const describe = (sidebar: SidebarImport): string => `${sidebar.spaces} spaces, ${sidebar.folders} folders and ${sidebar.tabs} tabs`;

const main = async (args: readonly string[]): Promise<void> => {
  const flags = new Set(["--validation", "--check", "--logins-only", "--wait", "--quit-arcmod", "--relaunch", "--json"]);
  const unknown = args.filter((arg, index) => !flags.has(arg) && !(arg === "--app" || args[index - 1] === "--app"));
  if (unknown.length > 0) throw new Error(`unrecognized argument: ${unknown.join(" ")}`);
  if (args.includes("--validation")) {
    throw new Error("test builds keep their data under Chromium's fixed test key; import only into the everyday ArcMod");
  }
  const everything = !args.includes("--logins-only");
  const session = sessionIdentity(false);
  const support = join(process.env["HOME"] ?? "", "Library/Application Support");
  const source = join(support, "Arc");
  const target = join(support, session.appName);
  if (!existsSync(join(source, "User Data/Default"))) throw new Error(`there's no Arc profile on this Mac (looked in ${source})`);
  if (!existsSync(join(target, "User Data")) || (everything && !existsSync(join(target, "StorableSidebar.json")))) {
    throw new Error(`open ${session.appName} once before importing`);
  }

  const arcMachine = machineId(ARC_DOMAIN);
  const ownMachine = machineId(session.bundleId);
  const machines = arcMachine !== undefined && ownMachine !== undefined ? [arcMachine, ownMachine] as const : undefined;
  const fromArc = (file: string): unknown => {
    const document = readJson(join(source, file));
    return machines ? replaceMachine(document, ...machines) : document;
  };
  const fromArcMod = (file: string): unknown => (existsSync(join(target, file)) ? readJson(join(target, file)) : undefined);
  // Reading the sidebar first means an unknown format stops the import before anything is closed or moved.
  const readDocuments = () => ({
    sidebar: importSidebar(fromArc("StorableSidebar.json"), fromArcMod("StorableSidebar.json")),
    archive: existsSync(join(source, "StorableArchiveItems.json"))
      ? importArchive(fromArc("StorableArchiveItems.json"), fromArcMod("StorableArchiveItems.json")) : undefined,
  });
  if (everything) {
    const { sidebar, archive } = readDocuments();
    report({ event: "found", spaces: sidebar.spaces, folders: sidebar.folders, tabs: sidebar.tabs, archived: archive?.items ?? 0 },
      `Found ${describe(sidebar)}${archive ? `, and ${archive.items} archived tabs` : ""}.`);
  }
  if (args.includes("--check")) return;

  const arc = (): boolean => isOpen(source) || isRunning("/Arc[.]app/Contents/MacOS/Arc( |$)");
  const mod = (): boolean => isOpen(target) || isRunning(`(^|/)${session.appName}[.]app/Contents/MacOS/Arc( |$)`);
  if (args.includes("--quit-arcmod") && mod()) Bun.spawnSync(["osascript", "-e", `tell application id "${session.bundleId}" to quit`]);
  if (args.includes("--quit-arcmod") || args.includes("--wait")) await waitUntilClosed(arc, mod, session.appName);
  const requireClosed = (): void => {
    if (arc()) throw new Error("quit Arc first so its profile is consistent");
    if (mod()) throw new Error(`quit ${session.appName} first`);
  };
  requireClosed();
  const newerEngine = !(engineVersion(source) <= engineVersion(target));

  const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
  const staging = join(target, `import-${stamp}`);
  const backup = join(target, `pre-import-${stamp}`);
  mkdirSync(staging, { mode: 0o700 });
  try {
    report({ event: "step", step: "profile" }, "Copying your profile…");
    const profiles = readdirSync(join(source, "User Data")).filter((name) => profileName.test(name) && existsSync(join(source, "User Data", name, "Preferences")));
    if (everything && profiles.length > 1 && !machines) throw new Error(`open ${session.appName} once, so your Arc profiles can be matched to it`);
    const tooNew = new Set(profiles.flatMap((name) => stageProfile(join(source, "User Data", name), join(target, "User Data", name),
      join(target, "User Data/Default"), join(staging, "User Data", name), newerEngine)));
    await checkInterrupted();
    const write = (file: string, document: unknown): string => {
      writeFileSync(join(staging, file), JSON.stringify(document), { mode: 0o600 });
      return file;
    };
    const extra = profiles.filter((name) => name !== "Default");
    const state = "User Data/Local State";
    const entries = [
      ...profiles.map((name) => join("User Data", name)),
      ...(extra.length > 0 ? [write(state, addProfiles(fromArcMod(state), readJson(join(source, state)), extra))] : []),
    ];
    report({ event: "step", step: "spaces" });
    await checkInterrupted();
    // Arc has quit, so these are its final files.
    const documents = everything ? readDocuments() : undefined;
    if (documents) {
      entries.push(write("StorableSidebar.json", documents.sidebar.document));
      if (documents.archive) entries.push(write("StorableArchiveItems.json", documents.archive.document));
      for (const file of plainFiles.filter((name) => existsSync(join(source, name)))) entries.push(write(file, file === "StorableWindows.json" ? withoutLittleArc(fromArc(file)) : fromArc(file)));
      for (const folder of sharedFolders.filter((name) => existsSync(join(source, name)))) {
        clone(join(source, folder), join(staging, folder));
        if (existsSync(join(target, folder))) Bun.spawnSync(["cp", "-cRpn", `${join(target, folder)}/.`, join(staging, folder)]);
        entries.push(folder);
      }
    }
    await checkInterrupted();
    requireClosed();
    report({ event: "step", step: "finish" });
    mkdirSync(backup, { mode: 0o700 });
    const preferences = join(backup, "Preferences.plist");
    if (documents) run("defaults", ["export", session.bundleId, preferences]);
    const lost = [...new Set(profiles.flatMap((name) => lostExtensions(join(target, "User Data", name), join(staging, "User Data", name))))];
    const undo = swapIn(staging, target, backup, entries);
    const copied = ((): number => {
      try {
        return documents ? copySettings(session.bundleId, machines) : 0;
      } catch (error) {
        undo();
        Bun.spawnSync(["defaults", "import", session.bundleId, preferences]);
        throw error;
      }
    })();
    const skipped = [...tooNew].filter((name) => name !== "Web Data");
    if (args.includes("--json")) {
      report({ event: "done", keptSpaces: documents?.sidebar.keptSpaces ?? 0, backup, lostExtensions: lost });
      return;
    }
    console.log(`Imported cookies, site storage, extensions, ${skipped.includes("History") ? "" : "history "}and permissions${profiles.length > 1 ? ` for ${profiles.length} profiles` : ""}.`);
    if (documents) {
      console.log(`Imported ${describe(documents.sidebar)}${documents.archive ? `, ${documents.archive.items} archived tabs` : ""} and ${copied} settings.`);
      if (documents.sidebar.keptSpaces > 0) console.log(`Kept ${documents.sidebar.keptSpaces} of ${session.appName}'s own spaces after Arc's.`);
    }
    if (tooNew.has("Web Data")) console.log("Arc's engine is newer, so autofill and search shortcuts were copied entry by entry.");
    if (skipped.length > 0) console.log(`Not copied, because they need a newer engine than ${session.appName}'s: ${skipped.join(", ")}.`);
    if (lost.length > 0) console.log(`Only ${session.appName} had these extensions, so add them again: ${lost.join(", ")}.`);
    console.log(`What ${session.appName} had before is in ${backup}`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { interruption.stopped = true; });
  try {
    await main(args);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (args.includes("--json")) report({ event: "failed", message });
    else console.error(`\nImport stopped: ${message}`);
    process.exitCode = 1;
  } finally {
    // From the ArcMod menu: reopen ArcMod whether or not the import worked.
    const validation = args.includes("--validation");
    const session = sessionIdentity(validation);
    if (args.includes("--relaunch") && !isRunning(`(^|/)${session.appName}[.]app/Contents/MacOS/Arc( |$)`)) {
      const app = args.indexOf("--app") >= 0 ? args[args.indexOf("--app") + 1] : undefined;
      const launch = app ? ["--app", app] : validation ? ["--validation"] : [];
      Bun.spawnSync([join(import.meta.dir, "run-mod.sh"), ...launch], { stdout: "inherit", stderr: "inherit" });
    }
  }
}
