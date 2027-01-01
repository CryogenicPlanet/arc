// The decision tools/build-mod.ts takes before it builds, with real source files and real result files.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appChanges, appFiles, buildRefusal, namedAppFiles } from "./engine-gate";
import checks from "../resources/live-checks.json";
import { parseBuildOptions } from "./agent-session";
import { engineRelease } from "./fetch-engine";
import { beginFullRun, missingCoverage, type Result, saveResults, withImports } from "./live/results";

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
  return { write, refusal, ran, saved, release, results };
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
  expect(refusal).toThrow("bun.lock doesn't have @scriptc/");
});

// So a new file isn't left out: whatever the build loads is in the hash, or is named here with a reason.
test("the hash covers all the code that makes the app", () => {
  const root = join(import.meta.dir, "..");
  const notInApp = new Set([
    "resources/engine-release.json", "tools/fetch-engine.ts", // the engine
    "tools/chromium-current.ts", "tools/update-rehearsal/passed.ts", "resources/live-checks.json",
    "tools/engine-gate.ts", "tools/live/results.ts", "tools/live/known.ts", "tools/live/exceptions.ts", "tools/agent-lease.ts", "tools/build-paths.ts", "tools/arc-source.ts", // may it be built, and where
    "tools/update.ts", "tools/release-build.ts", // the version it's stamped with
    "tools/shortcut-coverage.ts", "tools/shortcut-inventory.ts", "tools/shortcut-generated-coverage.ts", "resources/shortcut-menu-routing.json",
    "resources/shortcut-menu-inventory.json", "resources/shortcut-generated-inventory.json", // checks
  ]);
  const covered = new Set(appFiles(root));
  const loaded = withImports(root, ["tools/build-mod.ts", "tools/patch-local-mode.ts", "tools/insert-dylib.ts", "tools/import-arc-data.ts"]);
  expect(loaded.length).toBeGreaterThan(20);
  expect(loaded.filter((file) => !covered.has(file) && !notInApp.has(file))).toEqual([]);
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
  ran(fullRun);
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

const fullRun = Object.entries(checks).flatMap(([group, names]) => names.map((name) => ({ group, name, outcome: "pass", detail: "" } as const)));
const [first, ...others] = fullRun;
if (first === undefined) throw new Error("no release checks");

for (const [reason, results] of [
  ["an empty run", []],
  ["one missing check", others],
  ["a run without the synthetic login", fullRun.filter((row) => row.name !== "synthetic Google login survives restart")],
  ["a duplicate in place of a missing check", [...others, others[0]!]],
  ["the right name reported by the wrong group", [...others, { ...first, group: "other" }]],
  ["an untested check", [...others, { ...first, outcome: "untested", detail: "screen locked" }]],
  ["a forged known result", [...others, { ...first, outcome: "known" }]],
] as const) {
  test(`a release refuses ${reason}`, () => {
    const { ran, refusal } = checkout();
    ran(results);
    expect(refusal({ dist: true })).toBeDefined();
  });
}

for (const [reason, changed] of [
  ["a legacy summary without passing names", { passes: undefined }],
  ["another engine's file", { engine: "OTHER" }],
  ["a previous test suite", { suite: "old" }],
  ["a missing untested list", { untested: undefined }],
  ["inconsistent totals", { passed: 0 }],
] as const) {
  test(`a release refuses ${reason}`, () => {
    const { results, saved, ran, refusal } = checkout();
    ran(fullRun);
    writeFileSync(join(results, "PINNED.json"), JSON.stringify({ ...JSON.parse(saved()), ...changed }));
    expect(refusal({ dist: true })).toBeDefined();
  });
}

test("no release override even when the same pair is installed", () => {
  const { refusal, release } = checkout();
  expect(refusal({ dist: true, untested: true, installed: { engine: "PINNED", app: release.tested.appChanges } })).toBeDefined();
});

for (const args of [
  ["--dist"], ["--dist", "--engine", "arc"], ["--dist", "--engine", "release", "--untested"],
  ["--dist", "--engine", "custom"], ["--dist", "--engine", "release", "--version", "dev"],
  ["--dist", "--engine", "release", "--version", "v9.8.6"],
]) {
  test(`a tagged build refuses ${args.join(" ")}`, () => {
    expect(() => parseBuildOptions(args, "v9.8.7")).toThrow();
  });
}
test("a tagged distribution takes its version from the tag", () => {
  expect(parseBuildOptions(["--dist", "--engine", "release"], "v9.8.7").version).toBe("v9.8.7");
});

test("a full run that stops before saving invalidates an earlier pass", () => {
  const { results, ran, refusal } = checkout();
  ran(fullRun);
  expect(refusal({ dist: true })).toBeUndefined();
  beginFullRun("PINNED", results);
  expect(refusal({ dist: true })).toBeDefined();
});

test("only one named check can be excused with a reason", () => {
  const exception = { group: first.group, name: first.name, reason: "Synthetic unavailable hardware" };
  expect(missingCoverage(others, [exception])).toBeUndefined();
  expect(missingCoverage([...others, { ...first, outcome: "untested" }], [exception])).toBeUndefined();
  expect(missingCoverage(others, [{ ...exception, reason: "  " }])).toBeDefined();
  expect(missingCoverage(others, [{ ...exception, group: "*" }])).toBeDefined();
  expect(missingCoverage(others.slice(1), [exception])).toBeDefined();
});

test("a release lists every inventory difference in one refusal", () => {
  const { ran, refusal } = checkout();
  const [second, third, fourth, ...rest] = others;
  if (!second || !third || !fourth) throw new Error("need four checks");
  ran([...rest, { ...fourth, outcome: "wrong" }, { ...first, outcome: "untested" }, { ...first, name: "extra one" }, { ...first, name: "extra two" }]);
  const problem = refusal({ dist: true });
  for (const name of [first.name, second.name, third.name, fourth.name, "extra one", "extra two"]) expect(problem).toContain(name);
});

// Each invocation loads policy afresh, just as a build after the run does.
// Edit only the temporary checkout. No browser or real results are involved.
const liveCheckout = () => {
  const root = mkdtempSync(join(tmpdir(), "arcmod-live-policy-"));
  folders.push(root);
  cpSync(join(import.meta.dir, "../bun.lock"), join(root, "bun.lock"));
  for (const folder of ["tools", "resources"]) cpSync(join(import.meta.dir, "..", folder), join(root, folder), { recursive: true });
  const write = (file: string, text: string): void => writeFileSync(join(root, file), text);
  const run = (args: string[]): string => {
    const proc = Bun.spawnSync([process.execPath, ...args], { cwd: root });
    if (!proc.success) throw new Error(proc.stderr.toString());
    return proc.stdout.toString().trim();
  };
  const verdict = (): string => run(["-e", 'import {liveTestVerdict} from "./tools/live/results"; console.log(liveTestVerdict("E", "app", undefined, true)?.why ?? "ok")']);
  const save = (outcome: string): void => {
    run(["-e", `import {saveResults} from "./tools/live/results"; saveResults("E", "app", "", [
      {group:"group", name:"control", outcome:"pass", detail:""},
      {group:"group", name:"second", outcome:${JSON.stringify(outcome)}, detail:""}
    ])`]);
  };
  const inventory = (...checks: string[]): void => write("resources/live-checks.json", JSON.stringify({ group: ["control", ...checks] }));
  // Real exceptions refer to the real inventory, never these fixture names.
  write("tools/live/exceptions.ts", "export const exceptions = []");
  write("tools/live/known.ts", "export const excuse = () => undefined");
  inventory("second");
  return { root, write, run, save, verdict, inventory };
};

test("correcting the inventory rechecks the saved run in both directions", () => {
  const { inventory, save, verdict } = liveCheckout();
  inventory("old name");
  save("pass");
  expect(verdict()).toContain("old name");
  inventory("second");
  expect(verdict()).toBe("ok");
  inventory("second", "third");
  expect(verdict()).toContain("third");
});

test("a pass ends with a change to any file that the checks run", () => {
  const { root, write, save, verdict } = liveCheckout();
  // Imported by a check, imported by an imported file, started by a path, and imported by that one.
  for (const file of ["tools/oscrypt.ts", "tools/agent-session.ts", "tools/playwright-arcmod.sh", "tools/playwright-arcmod.ts", "tools/agent-tools-setting.ts"]) {
    save("pass");
    expect(verdict()).toBe("ok");
    write(file, `${readFileSync(join(root, file), "utf8")}\n`);
    expect(`${file}: ${verdict()}`).toContain("live suite does not match");
  }
  // Another version of a package counts if the checks start it, and only then.
  const change = (name: string): void => write("bun.lock", readFileSync(join(root, "bun.lock"), "utf8").replace(`"${name}": ["${name}@`, `"${name}": ["${name}@9`));
  for (const name of ["@playwright/mcp", "playwright", "playwright-core"]) {
    save("pass");
    change(name);
    expect(`${name}: ${verdict()}`).toContain("live suite does not match");
  }
  save("pass");
  change("oxlint");
  expect(verdict()).toBe("ok");
});

test("a reviewed exception can be added and withdrawn after a run", () => {
  const { write, save, verdict } = liveCheckout();
  save("untested");
  expect(verdict()).toContain("untested");
  write("tools/live/exceptions.ts", 'export const exceptions = [{group:"group", name:"second", reason:"fixture lacks hardware"}]');
  expect(verdict()).toBe("ok");
  write("tools/live/exceptions.ts", "export const exceptions = []");
  expect(verdict()).toContain("untested");
});

test("known issues are rechecked without excusing crashes or stale approvals", () => {
  const { write, save, verdict } = liveCheckout();
  save("wrong");
  expect(verdict()).toContain("failed");
  write("tools/live/known.ts", 'export const excuse = row => row.outcome === "wrong" && row.name === "second" ? "fixture" : undefined');
  expect(verdict()).toBe("ok");
  save("crash");
  expect(verdict()).toContain("failed");
  save("known");
  expect(verdict()).toBe("ok");
  write("tools/live/known.ts", "export const excuse = () => undefined");
  expect(verdict()).toContain("second");
});

const downloadsCheck = "nothing lands in your own Downloads folder";
const runner = (reads: readonly (readonly string[] | null)[]) => {
  const fixture = liveCheckout();
  const { write } = fixture;
  write("tools/test-google-signin.ts", "export const checkGoogleSignIn = async () => {}");
  write("tools/live/entries.ts", "export const entryGroups = []");
  write("tools/live/entry-coverage.ts", "export const checksNotRun = () => []");
  write("tools/live/known-menus.ts", "export const builtInPages = []");
  write("tools/live/turn.ts", "export const takeTurn = async () => {}");
  write("tools/live/harness.ts", `
    export const engineId = () => "E", appChanges = () => "app";
    const reads = ${JSON.stringify(reads)};
    export const cleanUp = async () => {};
    export const inFront = async () => "";
    export const inPersonalDownloads = () => {
      if (!reads.length) throw new Error("unexpected Downloads read");
      const files = reads.shift();
      return files === null ? undefined : new Set(files);
    };`);
  write("tools/live/checks.ts", "export const groups = [], withSite = async run => run({})");
  write("resources/live-checks.json", JSON.stringify({ suite: ["synthetic Google login survives restart", "every check that entry-coverage.ts counts on ran", downloadsCheck] }));
  return fixture;
};

for (const [label, reads, outcome, bucket] of [
  ["unchanged", [["existing"], ["existing"]], "pass", "passes"],
  ["a new file", [[], ["new"]], "wrong", "failed"],
  ["unreadable at the start", [null, []], "untested", "untested"],
  ["unreadable at the end", [[], null], "untested", "untested"],
] as const) {
  test(`a full run reports Downloads in suite when ${label}`, () => {
    const { root, verdict } = runner(reads);
    const proc = Bun.spawnSync([process.execPath, "tools/live/run.ts"], { cwd: root });
    const saved = JSON.parse(readFileSync(join(root, "build/live-tests/E.json"), "utf8"));
    expect(saved[bucket]).toContainEqual(expect.objectContaining({ name: downloadsCheck, group: "suite", outcome }));
    expect(proc.exitCode).toBe(outcome === "pass" ? 0 : 1);
    if (outcome === "pass") expect(verdict()).toBe("ok");
    else expect(verdict()).toContain(outcome === "wrong" ? "failed" : "untested");
  });
}

for (const [flags, file] of [[["--only", "fixture"], "E-fixture.json"], [["fixture"], "E-fixture-.json"]] as const) {
  test(`a filtered run skips the Downloads check (${flags.join(" ")})`, () => {
    const { root, run, write } = runner([]);
    write("tools/live/checks.ts", 'export const groups = [{name: "fixture", run: async () => {}}], withSite = async run => run({})');
    run(["tools/live/run.ts", ...flags]);
    const saved = readFileSync(join(root, "build/live-tests", file), "utf8");
    expect(saved).not.toContain(downloadsCheck);
  });
}

test("a full run saves the starting identities even when a check changes during the run", () => {
  const { root, write, run, verdict } = runner([[], []]);
  write("tools/live/checks.ts", `
    import { appendFileSync } from "node:fs";
    export const groups = [], withSite = async run => { await run({}); appendFileSync(import.meta.path, "// edited"); };`);
  const suite = run(["-e", 'import {liveSuite} from "./tools/live/results"; console.log(liveSuite())']);
  const output = run(["tools/live/run.ts"]);
  expect(output).toContain("3 passed");
  expect(JSON.parse(readFileSync(join(root, "build/live-tests/E.json"), "utf8"))).toMatchObject({ engine: "E", app: "app", suite, passed: 3 });
  expect(verdict()).toContain("live suite does not match");
});
