// The decision tools/build-mod.ts takes before it builds, with real source files and real result files.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { appChanges, appFiles, buildRefusal, namedAppFiles } from "./engine-gate";
import { engineRelease } from "./fetch-engine";
import { type Result, saveResults } from "./live/results";

const folders: string[] = [];
afterEach(() => { folders.splice(0).forEach((folder) => { rmSync(folder, { recursive: true, force: true }); }); });

const passed: readonly Result[] = [{ name: "a", outcome: "pass", detail: "" }];
const broken: readonly Result[] = [{ name: "a", outcome: "wrong", detail: "blank" }];

// Also lines that bun.lock could have.
const lock = (version: string): string => `    "playwright-core": ["${version}"]\n    "@scriptc/cli-darwin-arm64": ["one"]`;
// A checkout of a release, on a Mac that has never run the live tests and has no ArcMod.
const checkout = () => {
  const root = mkdtempSync(join(tmpdir(), "arcmod-gate-test-"));
  folders.push(root);
  ["mods/hello", "mods/local", "mods/import", "resources", "tools/arcmod-native", "site", "skills/arcmod"].forEach((folder) => { mkdirSync(join(root, folder), { recursive: true }); });
  const write = (file: string, text: string): void => { writeFileSync(join(root, file), text); };
  namedAppFiles.forEach((file) => { write(file, lock("one")); });
  write("mods/hello/ArcMod.m", "one");
  write("mods/import/ImportWindow.swift", "one");
  write("mods/local/Launch.test.m", "test");
  const release = { tag: "v9.8.7@1.2.3.4", sha256: "aa", tested: { sha256: "aa", appChanges: appChanges(root) } };
  const results = join(root, "build/live-tests");
  const refusal = (build: { readonly engine?: string; readonly dist?: boolean; readonly untested?: boolean; readonly pin?: string; readonly installed?: { readonly engine: string; readonly app: string } } = {}): string | undefined => buildRefusal({
    dist: build.dist === true, untested: build.untested === true, app: appChanges(root), results, release: { ...release, sha256: build.pin ?? release.sha256 },
    engine: { id: build.engine ?? "PINNED", path: "/engines/mine", pinned: build.engine === undefined }, installed: build.installed ?? { engine: undefined, app: "" },
  });
  const ran = (what: readonly Result[], engine = "PINNED", part = ""): void => { saveResults(engine, appChanges(root), part, what, results); };
  const saved = (): string => readFileSync(join(results, "PINNED.json"), "utf8");
  return { write, refusal, ran, saved, release };
};

test("a checkout of a release builds without test results, also over an older ArcMod", () => {
  const { refusal } = checkout();
  expect(refusal()).toBeUndefined();
  expect(refusal({ installed: { engine: "OLD", app: "0123456789abcdef" } })).toBeUndefined();
});

test("app code that isn't the released one needs a passing run, whatever the engine", () => {
  const { write, refusal, ran } = checkout();
  write("mods/hello/ArcMod.m", "two");
  expect(refusal()).toContain("aren't the ones released in v9.8.7");
  expect(refusal()).toContain("git switch --detach v9.8.7");
  expect(refusal()).toContain("--untested");
  // Only some of the groups.
  ran(passed, "PINNED", "-extensions");
  expect(refusal()).toContain("hasn't been through all the live tests");
  ran(passed);
  expect(refusal()).toBeUndefined();
  write("site/install.sh", "changed after the run");
  expect(refusal()).toContain("tested with other changes to Arc");
  expect(refusal({ untested: true })).toBeUndefined();
});

test("an engine that was just pinned needs a run, also with the released app", () => {
  const { refusal, ran } = checkout();
  ran(passed, "PREVIOUS");
  expect(refusal({ pin: "bb" })).toContain("no ArcMod has been tested with yet");
  expect(refusal({ pin: "bb" })).not.toContain("git switch");
  ran(passed);
  expect(refusal({ pin: "bb" })).toBeUndefined();
});

test("a check that macOS kept from starting doesn't fail a run, but stays in its results", () => {
  const { write, refusal, ran, saved } = checkout();
  write("mods/hello/ArcMod.m", "two");
  ran([...passed, { name: "a link starts ArcMod", outcome: "untested", detail: "no link came" }]);
  expect(refusal()).toBeUndefined();
  expect(saved()).toContain("a link starts ArcMod");
  ran([...passed, { name: "a link starts ArcMod", outcome: "wrong", detail: "no page" }]);
  expect(refusal()).toContain("failed 1 live tests");
});

test("every kind of file that ends up in the app counts", () => {
  const { write, refusal } = checkout();
  for (const file of [...namedAppFiles, "mods/hello/ArcMod.m", "mods/import/ImportWindow.swift"]) {
    write(file, lock("two"));
    expect(refusal()).toBeDefined();
    write(file, file.includes("mods/hello") || file.includes("mods/import") ? "one" : lock("one"));
    expect(refusal()).toBeUndefined();
  }
  write("bun.lock", `${lock("one")}\n    "oxlint": ["another"]`);
  expect(refusal()).toBeUndefined();
  write("bun.lock", '    "playwright-core": ["one"]');
  expect(refusal).toThrow("both playwright-core and scriptc");
});

// So a new file isn't left out: whatever the build loads is in the hash, or is named here with a reason.
test("the hash covers all the code that makes the app", () => {
  const root = join(import.meta.dir, "..");
  const notInApp = new Set([
    "resources/engine-release.json", "tools/fetch-engine.ts", // the engine
    "tools/engine-gate.ts", "tools/live/results.ts", "tools/live/known.ts", "tools/agent-lease.ts", "tools/build-paths.ts", "tools/arc-source.ts", // may it be built, and where
    "tools/update.ts", "tools/release-build.ts", // the version it's stamped with
    "tools/shortcut-coverage.ts", "tools/shortcut-inventory.ts", "tools/shortcut-generated-coverage.ts", "resources/shortcut-menu-routing.json",
    "resources/shortcut-menu-inventory.json", "resources/shortcut-generated-inventory.json", // checks
  ]);
  const covered = new Set(appFiles(root));
  const imports = (file: string): readonly string[] => file.endsWith(".ts")
    ? new Bun.Transpiler({ loader: "ts" }).scanImports(readFileSync(join(root, file), "utf8").replace(/^#!.*/, "")).filter((found) => found.path.startsWith("."))
      .map((found) => normalize(join(dirname(file), found.path))).map((path) => /\.(ts|json)$/.test(path) ? path : `${path}.ts`)
    : [];
  const reach = (files: readonly string[], seen: ReadonlySet<string>): ReadonlySet<string> => {
    const fresh = [...new Set(files)].filter((file) => !seen.has(file));
    return fresh.length === 0 ? seen : reach(fresh.flatMap(imports), new Set([...seen, ...fresh]));
  };
  const loaded = reach(["tools/build-mod.ts", "tools/patch-local-mode.ts", "tools/insert-dylib.ts", "tools/import-arc-data.ts"], new Set());
  expect(loaded.size).toBeGreaterThan(20);
  expect([...loaded].filter((file) => !covered.has(file) && !notInApp.has(file))).toEqual([]);
});

test("a change to a unit test alone changes nothing", () => {
  const { write, refusal } = checkout();
  write("mods/local/Launch.test.m", "another test");
  expect(refusal()).toBeUndefined();
});

test("a run on this Mac that failed stops the release too, and one with other changes doesn't", () => {
  const { write, refusal, ran } = checkout();
  ran(broken);
  expect(refusal()).toContain("failed 1 live tests (a)");
  write("mods/hello/ArcMod.m", "two");
  ran(broken);
  write("mods/hello/ArcMod.m", "one");
  expect(refusal()).toBeUndefined();
});

test("a release and any other engine need a passing run", () => {
  const { refusal, ran } = checkout();
  expect(refusal({ dist: true })).toContain("hasn't been through all the live tests");
  expect(refusal({ engine: "MINE" })).toContain("--engine /engines/mine");
  ran(passed);
  ran(passed, "MINE");
  expect(refusal({ dist: true })).toBeUndefined();
  expect(refusal({ engine: "MINE" })).toBeUndefined();
});

test("the ArcMod that's installed can be built again, but not released", () => {
  const { write, refusal, release } = checkout();
  write("mods/hello/ArcMod.m", "two");
  expect(refusal({ installed: { engine: "PINNED", app: release.tested.appChanges } })).toBeDefined();
  write("mods/hello/ArcMod.m", "one");
  const same = { engine: "MINE", installed: { engine: "MINE", app: release.tested.appChanges } };
  expect(refusal(same)).toBeUndefined();
  expect(refusal({ ...same, dist: true })).toBeDefined();
});

test("the pinned release records what was tested together", () => {
  expect(engineRelease.tested.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(engineRelease.tested.appChanges).toMatch(/^[0-9a-f]{16}$/);
});
