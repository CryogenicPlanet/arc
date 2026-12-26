#!/usr/bin/env bun
// Builds and runs mods/local/CommandLinks.test.m, in a folder of its own.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "arcmod-links-")));
const run = (command: readonly string[]): void => {
  const result = Bun.spawnSync([...command], { stdout: "inherit", stderr: "inherit" });
  if (!result.success) throw new Error(`command links check failed (exit ${result.exitCode})`);
};
try {
  const test = join(scratch, "test");
  run(["clang", "-arch", "arm64", "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-framework", "Foundation", "-o", test,
    join(root, "mods/local/CommandLinks.m"), join(root, "mods/local/CommandLinks.test.m")]);
  run([test, scratch]);
} finally {
  Bun.spawnSync(["chmod", "-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
}
