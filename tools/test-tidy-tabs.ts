#!/usr/bin/env bun
// Builds and runs mods/local/TidyTabs.test.m with fake CLIs in a scratch folder. No model is called.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

const root = join(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "arcmod-tidy-"));
// The program's settings are named after it, in the real home folder. A new name each time keeps runs apart.
const name = basename(scratch);
const run = (command: readonly string[], environment: Readonly<Record<string, string>> = {}): void => {
  const result = Bun.spawnSync([...command], { stdout: "inherit", stderr: "inherit", env: { ...process.env, ...environment } });
  if (!result.success) throw new Error(`tidy tabs check failed (exit ${result.exitCode})`);
};
try {
  const tools = join(scratch, "tools");
  const temporary = join(scratch, "tmp");
  const home = join(scratch, "home");
  [tools, temporary, home].forEach((folder) => mkdirSync(folder));
  const test = join(scratch, name);
  run(["clang", "-arch", "arm64", "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-DARCMOD_TIDY_TEST", "-framework", "Foundation", "-o", test, join(root, "mods/local/TidyTabs.test.m")]);
  run([test], { ARCMOD_TIDY_TEST_TOOLS: tools, TMPDIR: temporary, CFFIXED_USER_HOME: home });
} finally {
  rmSync(scratch, { recursive: true, force: true });
  Bun.spawnSync(["defaults", "delete", name], { stdout: "ignore", stderr: "ignore" });
  rmSync(join(homedir(), "Library/Preferences", `${name}.plist`), { force: true }); // `defaults` leaves an empty file
}
