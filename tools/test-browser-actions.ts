#!/usr/bin/env bun
// Builds and runs mods/local/BrowserActions.test.m. No browser is started.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "arcmod-actions-"));
const run = (command: readonly string[]): void => {
  const result = Bun.spawnSync([...command], { stdout: "inherit", stderr: "inherit" });
  if (!result.success) throw new Error(`browser actions check failed (exit ${result.exitCode})`);
};
try {
  const test = join(scratch, "test");
  run(["clang", "-arch", "arm64", "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-mmacosx-version-min=13.0", "-framework", "AppKit", "-o", test, join(root, "mods/local/BrowserActions.test.m")]);
  run([test]);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
