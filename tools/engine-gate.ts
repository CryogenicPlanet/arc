// Which builds may go into the everyday ArcMod or a release without more testing.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { arcmodSources } from "./build-arcmod";
import { engineRelease } from "./fetch-engine";
import { liveTestVerdict } from "./live/results";

// Tag discovery must distinguish an untagged development build from a failed Git command.
export const distributionTag = (root: string): string => {
  const tags = Bun.spawnSync(["git", "-C", root, "tag", "--points-at", "HEAD", "--list", "v[0-9]*"], { stderr: "pipe" });
  if (!tags.success) throw new Error("cannot verify the release tag in this checkout");
  const tag = tags.stdout.toString().trim();
  if (tag.includes("\n")) throw new Error("more than one release tag points at this commit");
  return tag;
};

// Files with a fixed name that end up in the app, or decide what does.
export const namedAppFiles = [
  "tools/build-mod.ts", "tools/patch-local-mode.ts", "tools/insert-dylib.ts", "tools/service-policy.ts", "tools/shortcut-policy.ts", "tools/app-icon.ts",
  // "Import from Arc…", which is an app of its own inside ArcMod.
  "tools/build-import-app.ts", "tools/import-arc-data.ts", "tools/arc-sidebar.ts", "tools/agent-session.ts",
  // The arcmod command, a program of its own inside ArcMod, and what it runs in pages. What main.ts imports comes with it.
  "tools/build-arcmod.ts", "tools/playwright-parts.ts", "tools/page-kit.js", "tools/arcmod-native/main.ts", "tools/arcmod-native/system.c", "tools/arcmod-native/ffi.json", "tools/arcmod-native/parts.d.ts",
  "skills/arcmod/SKILL.md", "bun.lock",
  "resources/local-service-policy.json", "resources/local-shortcut-policy.json", "resources/ArcModIcon.png", "site/install.sh",
] as const;

// Everything of ArcMod's own that ends up in the app. Not the engine, which has its own ID and SHA-256.
export const appFiles = (root: string): readonly string[] => {
  const named = (folder: string, pattern: RegExp): readonly string[] => readdirSync(join(root, folder)).filter((file) => pattern.test(file)).map((file) => join(folder, file));
  return [...new Set([...namedAppFiles, ...arcmodSources(root), ...named("tools", /^[a-z-]+-bridge\.ts$/), ...named("mods/import", /\.swift$/),
    ...["mods/hello", "mods/local"].flatMap((folder) => named(folder, /(?<!\.test)\.[mh]$/))])].toSorted();
};

// Of the packages, only those that something in the app is made from or with.
const packages = (root: string): string => {
  const lines = readFileSync(join(root, "bun.lock"), "utf8").match(/^ +"(?:playwright-core|@scriptc\/[\w-]+)": \[.*$/gm) ?? [];
  if (!["playwright-core", "@scriptc/"].every((name) => lines.some((line) => line.includes(`"${name}`)))) throw new Error("bun.lock doesn't have both playwright-core and scriptc where they were");
  return lines.join("\n");
};
export const appChanges = (root: string): string => {
  const hash = new Bun.CryptoHasher("sha256");
  appFiles(root).forEach((file) => { hash.update(`${file}\n`).update(file === "bun.lock" ? packages(root) : readFileSync(join(root, file))); });
  return hash.digest("hex").slice(0, 16);
};

// The engine a commit pins, and the last pair of engine and ArcMod that went through the live tests together before a
// release. Pinning another engine changes `sha256` alone, so the two differ until that engine is tested as well.
type Release = { readonly tag: string; readonly sha256: string; readonly tested: { readonly sha256: string; readonly appChanges: string } };
export const testedTogether = (release: Release, app: string): boolean => release.tested.sha256 === release.sha256 && release.tested.appChanges === app;

type Build = {
  readonly dist: boolean;
  readonly untested: boolean;
  // `pinned`: it came from tools/fetch-engine.ts, which checks its SHA-256.
  readonly engine: { readonly id: string; readonly path: string; readonly pinned: boolean };
  readonly app: string;
  // What the everyday ArcMod on this Mac is made of. `engine` is undefined without one.
  readonly installed: { readonly engine: string | undefined; readonly app: string };
  readonly results?: string;
  readonly release?: Release;
};

// Why this build may not go into the everyday ArcMod or a release, or undefined when it may. It may if the live tests
// passed on this Mac with this engine and these changes to Arc, or if it's what the everyday ArcMod already has.
// The results stay on the Mac that ran them, so a checkout of a release has none. There the engine and the changes to Arc
// are the pair that release was tested with, which resources/engine-release.json records. One of them alone says nothing
// about the two together.
export const buildRefusal = (build: Build): string | undefined => {
  const release = build.release ?? engineRelease;
  if (build.dist && build.untested) return "--untested cannot be used for distribution";
  if (build.untested || (!build.dist && build.installed.engine === build.engine.id && build.installed.app === build.app)) return undefined;
  const verdict = liveTestVerdict(build.engine.id, build.app, build.results, build.dist);
  if (verdict === undefined || (build.engine.pinned && testedTogether(release, build.app) && !build.dist && !verdict.failed)) return undefined;
  const version = release.tag.split("@")[0] ?? release.tag;
  const reason = !build.engine.pinned || build.dist || verdict.failed ? []
    : release.tested.sha256 !== release.sha256 ? [`This checkout pins an engine (${release.tag}) that no ArcMod has been tested with yet.`]
    : [`This checkout's changes to Arc (${build.app}) aren't the ones released in ${version} (${release.tested.appChanges}), so that release's tests don't cover them.`,
      `For the released ArcMod: git switch --detach ${version}, then build again.`];
  return [
    `${verdict.why}.`,
    ...reason,
    `To test this one: bun tools/build-mod.ts --validation --engine ${build.engine.pinned ? "release" : build.engine.path}, then bun run test:live, then build again.`,
    ...(build.dist ? [] : ["To install it untested: add --untested."]),
  ].join("\n");
};
