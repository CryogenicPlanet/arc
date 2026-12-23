#!/usr/bin/env bun
// Builds and runs mods/local/Launch.test.m.
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

const root = join(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "arcmod-launch-"));
// The program's settings are named after it, in the real home folder. A new name each time keeps runs apart.
const name = basename(scratch);
const run = (command: readonly string[]): void => {
  const result = Bun.spawnSync([...command], { stdout: "inherit", stderr: "inherit" });
  if (!result.success) throw new Error(`launch check failed (exit ${result.exitCode})`);
};
try {
  const test = join(scratch, name);
  run(["clang", "-arch", "arm64", "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-framework", "Foundation", "-o", test,
    join(root, "mods/local/Launch.m"), join(root, "mods/local/Launch.test.m")]);
  run([test]);
  run([test, "-transientFeatureFlagOverrides", "flag-a=1|use-session-restoration=true|broken", "-other", "kept"]);
} finally {
  rmSync(scratch, { recursive: true, force: true });
  Bun.spawnSync(["defaults", "delete", name], { stdout: "ignore", stderr: "ignore" });
  rmSync(join(homedir(), "Library/Preferences", `${name}.plist`), { force: true }); // `defaults` leaves an empty file
}
