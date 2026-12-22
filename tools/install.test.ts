// Runs site/install.sh the way ArcMod's Update button does, with stand-ins for the programs that touch the network, disk
// images or other apps. Everything it writes stays in a scratch folder.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const installer = join(import.meta.dir, "../site/install.sh");
const folders: string[] = [];
const processes: Bun.Subprocess[] = [];
afterEach(() => {
  processes.splice(0).forEach((process) => { process.kill("SIGKILL"); });
  folders.splice(0).forEach((folder) => { rmSync(folder, { recursive: true, force: true }); });
});

const program = (path: string, body: string): void => { writeFileSync(path, `#!/bin/bash\n${body}\n`); chmodSync(path, 0o755); };
const setUp = (fakes: Readonly<Record<string, string>> = {}) => {
  const folder = mkdtempSync(join(tmpdir(), "arcmod-install-test-"));
  folders.push(folder);
  const bin = join(folder, "bin"), home = join(folder, "home"), temporary = join(folder, "tmp"), apps = join(folder, "apps");
  [bin, join(home, ".Trash"), temporary, join(apps, "ArcMod.app")].forEach((path) => { mkdirSync(path, { recursive: true }); });
  writeFileSync(join(apps, "ArcMod.app/version"), "old");
  const tools: Readonly<Record<string, string>> = {
    // The "disk image" is a file, and its checksum is the real one.
    curl: `printf '%s\\n' "$*" >> "${folder}/curl"; while [ "$1" != -o ]; do shift; done
      case "$2" in *.sha256) shasum -a 256 "\${2%.sha256}" > "$2" ;; *) echo image > "$2" ;; esac`,
    hdiutil: `[ "$1" = attach ] || exit 0; while [ "$1" != -mountpoint ]; do shift; done; mkdir -p "$2/ArcMod.app"; echo new > "$2/ArcMod.app/version"`,
    ditto: `cp -R "$2" "$3"`,
    codesign: "exit 0",
    osascript: `cat > /dev/null; printf '%s\\n' "$2" >> "${folder}/alerts"`,
    open: `printf '%s\\n' "$1" >> "${folder}/opened"`,
    ...fakes,
  };
  Object.entries(tools).forEach(([name, body]) => { program(join(bin, name), body); });
  const lock = join(temporary, "arcmod-update.owner");
  const read = (name: string): string => existsSync(join(folder, name)) ? readFileSync(join(folder, name), "utf8") : "";
  // Stands in for ArcMod itself, which quits once the update is ready.
  const app = Bun.spawn(["sleep", "60"]);
  processes.push(app);
  const start = (): Bun.Subprocess<"ignore", Bun.BunFile, Bun.BunFile> => {
    const log = Bun.file(join(folder, "log"));
    const running = Bun.spawn(["/bin/bash", installer], {
      stdin: "ignore", stdout: log, stderr: log,
      env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, TMPDIR: temporary, ARCMOD_UPDATE_PID: String(app.pid), ARCMOD_TAG: "v9.9.9", ARCMOD_APP: join(apps, "ArcMod.app") },
    });
    processes.push(running);
    return running;
  };
  const says = async (text: string): Promise<void> => {
    for (const deadline = Date.now() + 10_000; !read("log").includes(text); await Bun.sleep(50)) {
      if (Date.now() > deadline) throw new Error(`the installer never said ${text}:\n${read("log")}`);
    }
  };
  // Nothing of the update is left, and the app is the one named.
  const leaves = (version: "old" | "new"): void => {
    expect(readdirSync(apps)).toEqual(["ArcMod.app"]);
    expect(readFileSync(join(apps, "ArcMod.app/version"), "utf8").trim()).toBe(version);
    expect(lstatSync(lock, { throwIfNoEntry: false })).toBeUndefined();
  };
  return { folder, home, lock, app, read, start, says, leaves };
};

test("an update replaces the app after ArcMod quits, and keeps the old one in the Trash", async () => {
  const update = setUp();
  const running = update.start();
  await update.says("ARCMOD-UPDATE-READY");
  update.app.kill();
  expect(await running.exited).toBe(0);
  update.leaves("new");
  expect(readdirSync(join(update.home, ".Trash"))).toHaveLength(1);
  expect(update.read("opened")).toContain("ArcMod.app");
  // Both downloads give up when they can't connect or stall.
  const downloads = update.read("curl").trim().split("\n");
  expect(downloads).toHaveLength(2);
  downloads.forEach((line) => { expect(line).toMatch(/--connect-timeout \d+ --speed-limit \d+ --speed-time \d+/); });
}, 20_000);

test("a download that fails leaves the app alone and says so once", async () => {
  const update = setUp({ curl: "exit 28" });
  expect(await update.start().exited).not.toBe(0);
  update.leaves("old");
  expect(update.read("log")).toContain("ARCMOD-UPDATE-FAILED");
  expect(update.read("alerts").trim().split("\n")).toHaveLength(1);
});

test("an update stops when ArcMod was closed and opened again during the download", async () => {
  const update = setUp();
  // The one that asked for the update is gone, and another runs from the same place.
  update.app.kill();
  await update.app.exited;
  processes.push(Bun.spawn(["/bin/bash", "-c", 'exec -a "$0" sleep 60', join(update.folder, "apps/ArcMod.app/Contents/MacOS/Arc")]));
  expect(await update.start().exited).toBe(1);
  update.leaves("old");
  expect(update.read("alerts")).toContain("opened while the update");
  expect(update.read("opened")).toBe("");
}, 20_000);

test("test and preview builds don't stop an update", async () => {
  const update = setUp();
  for (const name of ["ArcModValidation", "ArcModPreview"]) processes.push(Bun.spawn(["/bin/bash", "-c", 'exec -a "$0" sleep 60', join(update.folder, `apps/${name}.app/Contents/MacOS/Arc`)]));
  const running = update.start();
  await update.says("ARCMOD-UPDATE-READY");
  update.app.kill();
  expect(await running.exited).toBe(0);
  update.leaves("new");
}, 20_000);

test("a signal while a failed update cleans up doesn't stop the cleanup, and the lock is free before the alert", async () => {
  const update = setUp({
    codesign: "exit 1",
    hdiutil: `if [ "$1" = detach ]; then echo cleaning; sleep 1; exit 0; fi; while [ "$1" != -mountpoint ]; do shift; done; mkdir -p "$2/ArcMod.app"`,
    osascript: `cat > /dev/null; if [ -L "$TMPDIR/arcmod-update.owner" ]; then echo locked; else echo free; fi >> "$HOME/../alerts"`,
  });
  const running = update.start();
  await update.says("cleaning");
  running.kill("SIGTERM");
  expect(await running.exited).toBe(1);
  update.leaves("old");
  expect(update.read("alerts").trim()).toBe("free");
}, 20_000);

test("Cancel stops a download that hangs, without an alert", async () => {
  const update = setUp({ curl: 'echo "$$" > "$TMPDIR/curl-pid"; exec sleep 60' });
  const running = update.start();
  for (const deadline = Date.now() + 10_000; update.read("tmp/curl-pid").trim() === "" && Date.now() < deadline;) await Bun.sleep(50);
  const download = Number(update.read("tmp/curl-pid"));
  const before = Date.now();
  running.kill("SIGTERM");
  await running.exited;
  expect(Date.now() - before).toBeLessThan(5000);
  expect(download).toBeGreaterThan(0);
  expect(() => process.kill(download, 0)).toThrow();
  update.leaves("old");
  expect(update.read("log")).toContain("ARCMOD-UPDATE-CANCELLED");
  expect(update.read("log")).not.toContain("ARCMOD-UPDATE-FAILED");
  expect(update.read("alerts")).toBe("");
}, 20_000);

test("Cancel works while the update waits for ArcMod to quit", async () => {
  const update = setUp();
  const running = update.start();
  await update.says("ARCMOD-UPDATE-READY");
  running.kill("SIGTERM");
  await running.exited;
  update.leaves("old");
  expect(update.read("log")).toContain("ARCMOD-UPDATE-CANCELLED");
}, 20_000);

test("a lock whose owner is gone, or is another program by now, doesn't block an update", async () => {
  const gone = Bun.spawn(["true"]);
  await gone.exited;
  for (const owner of [gone.pid, process.pid]) {
    const update = setUp({ curl: "exit 28" });
    symlinkSync(String(owner), update.lock);
    await update.start().exited;
    expect(update.read("log")).not.toContain("already running");
    update.leaves("old");
  }
});

test("a second update stops while the first one runs, and leaves its lock", async () => {
  const update = setUp({ curl: "exec sleep 60" });
  update.start();
  for (const deadline = Date.now() + 10_000; lstatSync(update.lock, { throwIfNoEntry: false }) === undefined && Date.now() < deadline;) await Bun.sleep(50);
  const owner = readlinkSync(update.lock);
  const second = update.start();
  expect(await second.exited).toBe(1);
  expect(readlinkSync(update.lock)).toBe(owner);
  expect(update.read("alerts")).toContain("already running");
}, 20_000);

test("the old app comes back when the new one can't take its place", async () => {
  const update = setUp({ mv: 'case "$1" in *.ArcMod-update.*) exit 1 ;; esac; exec /bin/mv "$@"' });
  const running = update.start();
  await update.says("ARCMOD-UPDATE-READY");
  update.app.kill();
  expect(await running.exited).toBe(1);
  update.leaves("old");
  expect(update.read("opened")).toContain("ArcMod.app");
}, 20_000);

test("when the old app can't come back either, the alert says where it is", async () => {
  const update = setUp({ mv: 'case "$1" in *.ArcMod-update.*|*.ArcMod-old.*) exit 1 ;; esac; exec /bin/mv "$@"' });
  const running = update.start();
  await update.says("ARCMOD-UPDATE-READY");
  update.app.kill();
  expect(await running.exited).toBe(1);
  const left = readdirSync(join(update.folder, "apps"));
  expect(left).toHaveLength(1);
  expect(left[0]).toMatch(/^\.ArcMod-old\.\d+\.app$/);
  expect(update.read("alerts")).toContain(join(update.folder, "apps", left[0] ?? ""));
}, 20_000);
