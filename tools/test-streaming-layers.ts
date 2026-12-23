#!/usr/bin/env bun
// Builds and runs mods/local/StreamingLayers.test.m, with settings of its own that are deleted afterwards.
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

const root = join(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "arcmod-layers-"));
const suite = basename(scratch);
const run = (command: readonly string[]): void => {
  const result = Bun.spawnSync([...command], { stdout: "inherit", stderr: "inherit" });
  if (!result.success) throw new Error(`streaming layers check failed (exit ${result.exitCode})`);
};
try {
  const test = join(scratch, "test");
  run(["clang", "-arch", "arm64", "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-framework", "Foundation", "-o", test, join(root, "mods/local/StreamingLayers.test.m")]);
  run([test, suite]);
} finally {
  rmSync(scratch, { recursive: true, force: true });
  Bun.spawnSync(["defaults", "delete", suite], { stdout: "ignore", stderr: "ignore" });
  rmSync(join(homedir(), "Library/Preferences", `${suite}.plist`), { force: true }); // `defaults` leaves an empty file
}
