#!/usr/bin/env bun
// Builds and runs mods/local/SafariStreaming.test.m.
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

const root = join(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "arcmod-safari-"));
// The program's settings are named after it, in the real home folder. A new name each time keeps runs apart.
const name = basename(scratch);
const run = (command: readonly string[]): void => {
  const result = Bun.spawnSync([...command], { stdout: "inherit", stderr: "inherit" });
  if (!result.success) throw new Error(`Safari streaming check failed (exit ${result.exitCode})`);
};
try {
  const test = join(scratch, name);
  run(["clang", "-arch", "arm64", "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-mmacosx-version-min=13.0", "-framework", "AppKit", "-framework", "WebKit",
    "-o", test, join(root, "mods/local/SafariStreaming.test.m"), join(root, "mods/local/StreamingLayers.m")]);
  run([test]);
} finally {
  rmSync(scratch, { recursive: true, force: true });
  Bun.spawnSync(["defaults", "delete", name], { stdout: "ignore", stderr: "ignore" });
  rmSync(join(homedir(), "Library/Preferences", `${name}.plist`), { force: true }); // `defaults` leaves an empty file
  for (const folder of ["Library/WebKit", "Library/Caches", "Library/HTTPStorages"]) rmSync(join(homedir(), folder, name), { recursive: true, force: true });
}
