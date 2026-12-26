// Whether both updaters were run for real since they last changed. tools/build-dmg.ts refuses to build a release otherwise.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The update from source and the one in the downloaded app. ArcMod.m, which shows the downloaded one's window, changes
// in every release, so it isn't in here: run the rehearsal after changing that part of it.
export const updaterFiles = ["tools/update.ts", "tools/build-paths.ts", "tools/release-build.ts", "tools/fetch-engine.ts", "site/install.sh",
  "tools/build-mod.ts", "tools/build-arcmod.ts", "tools/playwright-parts.ts", "bun.lock"] as const;
export const record = "resources/update-rehearsal.json";

export const updaterChanges = (root: string): string => {
  const hash = new Bun.CryptoHasher("sha256");
  updaterFiles.forEach((file) => { hash.update(`${file}\n`).update(readFileSync(join(root, file))); });
  return hash.digest("hex").slice(0, 16);
};

export const recorded = (root: string): string | undefined => {
  const file = join(root, record);
  if (!existsSync(file)) return undefined;
  const value: unknown = JSON.parse(readFileSync(file, "utf8"));
  return typeof value === "object" && value !== null && "updater" in value && typeof value.updater === "string" ? value.updater : undefined;
};

// Why this release can't be built yet, or undefined.
export const rehearsalMissing = (root: string): string | undefined => {
  const now = updaterChanges(root);
  return recorded(root) === now ? undefined : `an updater changed (${now}) since both were last run for real (${recorded(root) ?? "never"}). Run bun tools/update-rehearsal/run.ts, which records it in ${record}, commit and tag again`;
};
