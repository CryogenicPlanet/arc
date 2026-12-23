// Where macOS keeps an app's open windows between launches. Up to macOS 15 that's a folder named after the app. From macOS
// 26 on, it's a folder with a random name, and a list that alternates between an app and its folder.
import { existsSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

// The folders of the app with exactly this bundle ID, so never the everyday ArcMod's, whose ID the test app's begins with.
export const stateFolders = (list: unknown, bundleId: string): readonly string[] =>
  Array.isArray(list) && list.length % 2 === 0 ? list.flatMap((entry: unknown, index) => {
    if (index % 2 !== 0) return [];
    const folder: unknown = list[index + 1];
    const app = isRecord(entry) ? Object.values(entry).find(isRecord) : undefined;
    return app?.signingIdentifier === bundleId && typeof folder === "string" && /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i.test(folder) ? [`${folder}.savedState`] : [];
  }) : [];

// Only while the app isn't running. Returns what couldn't be removed, since macOS may refuse access to its own folders.
export const forgetWindows = (bundleId: string): readonly string[] => {
  const library = join(homedir(), "Library");
  const daemons = join(library, "Daemon Containers");
  const remove = (path: string): readonly string[] => {
    try { rmSync(path, { recursive: true, force: true }); return []; } catch { return [path]; }
  };
  const places = existsSync(daemons) ? readdirSync(daemons).map((name) => join(daemons, name, "Data/Library/Saved Application State")).filter((place) => existsSync(join(place, "ApplicationMapping.plist"))) : [];
  return [
    ...remove(join(library, "Saved Application State", `${bundleId}.savedState`)),
    ...places.flatMap((place) => {
      const read = Bun.spawnSync(["plutil", "-convert", "json", "-o", "-", join(place, "ApplicationMapping.plist")], { stdout: "pipe", stderr: "ignore" });
      if (!read.success) return [join(place, "ApplicationMapping.plist")];
      const list: unknown = JSON.parse(read.stdout.toString());
      return stateFolders(list, bundleId).flatMap((folder) => remove(join(place, folder)));
    }),
  ];
};
