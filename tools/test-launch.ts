#!/usr/bin/env bun
// Builds and runs mods/local/Launch.test.m, and mods/local/LaunchSwitches.test.m with the functions it tests from ArcMod.m.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

  const source = readFileSync(join(root, "mods/hello/ArcMod.m"), "utf8");
  const from = source.indexOf("static NSString *ArcModTrimmed(");
  const to = source.indexOf("// An init method: it consumes self", from);
  if (from < 0 || to < 0) throw new Error("launch check: ArcMod.m's launch switches aren't where they were");
  writeFileSync(join(scratch, "LaunchSwitches.inc"), source.slice(from, to));
  const info = join(scratch, "Info.plist");
  writeFileSync(info, `<plist version="1.0"><dict><key>ArcModHostResolverRules</key><string>MAP a.test ~NOTFOUND</string></dict></plist>`);
  const switches = join(scratch, "switches");
  run(["clang", "-arch", "arm64", "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-framework", "Foundation", "-I", scratch,
    `-Wl,-sectcreate,__TEXT,__info_plist,${info}`, "-o", switches, join(root, "mods/local/LaunchSwitches.test.m")]);
  run([switches]);
} finally {
  rmSync(scratch, { recursive: true, force: true });
  Bun.spawnSync(["defaults", "delete", name], { stdout: "ignore", stderr: "ignore" });
  rmSync(join(homedir(), "Library/Preferences", `${name}.plist`), { force: true }); // `defaults` leaves an empty file
}
