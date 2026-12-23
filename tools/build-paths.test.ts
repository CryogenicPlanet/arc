// Replacing an app, with small folders in place of apps.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putBack, replaceApp } from "./build-paths";

const folders: string[] = [];
afterEach(() => { folders.splice(0).forEach((folder) => { rmSync(folder, { recursive: true, force: true }); }); });

const setUp = () => {
  const folder = mkdtempSync(join(tmpdir(), "arcmod-replace-test-"));
  folders.push(folder);
  const apps = join(folder, "apps"), staged = join(folder, "build/staged.app"), final = join(apps, "ArcMod.app");
  const app = (path: string, version: string, files = 1): void => {
    mkdirSync(path, { recursive: true });
    Array.from({ length: files }, (_, index) => { writeFileSync(join(path, `file${index}`), version); });
    writeFileSync(join(path, "version"), version);
  };
  const version = (): string => existsSync(join(final, "version")) ? readFileSync(join(final, "version"), "utf8") : "none";
  return { apps, staged, final, app, version };
};

test("the new app takes the old one's place, and nothing else is left", () => {
  const { apps, staged, final, app, version } = setUp();
  app(staged, "new");
  app(final, "old");
  replaceApp(staged, final);
  expect(version()).toBe("new");
  expect(readdirSync(apps)).toEqual(["ArcMod.app"]);
  expect(existsSync(staged)).toBe(false);
});

test("a first install works", () => {
  const { staged, final, app, version } = setUp();
  app(staged, "new");
  replaceApp(staged, final);
  expect(version()).toBe("new");
});

test("the old app comes back when the new one can't take its place", () => {
  const { apps, staged, final, app, version } = setUp();
  app(join(staged, "../other.app"), "other");
  app(final, "old");
  expect(() => { replaceApp(staged, final); }).toThrow();
  expect(version()).toBe("old");
  expect(readdirSync(apps)).toEqual(["ArcMod.app"]);
});

test("what a stopped one left is put right", () => {
  const { apps, staged, final, app, version } = setUp();
  // Stopped between the two renames; the next one can't finish either, and still gives the old app back.
  app(join(apps, ".ArcMod.app.old"), "old");
  mkdirSync(join(staged, ".."), { recursive: true });
  expect(() => { replaceApp(staged, final); }).toThrow();
  expect(version()).toBe("old");
  // Stopped while it deleted the old app.
  mkdirSync(join(apps, ".ArcMod.app.old"));
  app(staged, "new");
  replaceApp(staged, final);
  expect(version()).toBe("new");
  expect(readdirSync(apps)).toEqual(["ArcMod.app"]);
});

test("an app that was moved aside comes back, but never over another one", () => {
  const { apps, final, app, version } = setUp();
  mkdirSync(apps, { recursive: true });
  expect(putBack(final)).toBe(false);
  app(join(apps, ".ArcMod.app.old"), "old");
  expect(putBack(final)).toBe(true);
  expect(version()).toBe("old");
  app(join(apps, ".ArcMod.app.old"), "older");
  expect(putBack(final)).toBe(false);
  expect(version()).toBe("old");
});

for (const signal of ["SIGINT", "SIGHUP", "SIGKILL"] as const) {
  test(`${signal} while the old app is being deleted leaves the new one`, async () => {
    const { apps, staged, final, app, version } = setUp();
    app(staged, "new");
    app(final, "old", 20_000);
    const child = Bun.spawn([process.execPath, "-e", `import { replaceApp } from ${JSON.stringify(join(import.meta.dir, "build-paths.ts"))}; replaceApp(${JSON.stringify(staged)}, ${JSON.stringify(final)});`]);
    for (const deadline = Date.now() + 10_000; !existsSync(join(apps, ".ArcMod.app.old")) && child.exitCode === null && Date.now() < deadline;) await Bun.sleep(0);
    child.kill(signal);
    await child.exited;
    expect(child.signalCode).toBe(signal);
    // The signal may land between the two renames, and then the next update puts it right.
    expect(version() === "new" || existsSync(join(apps, ".ArcMod.app.old/version"))).toBe(true);
  }, 20_000);
}
