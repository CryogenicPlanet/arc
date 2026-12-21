#!/usr/bin/env bun
// Builds "ArcMod Import.app", the window behind ArcMod's "Import from Arc…": mods/import/ImportWindow.swift, with
// tools/import-arc-data.ts compiled beside it so it needs neither Bun nor this repository. tools/build-mod.ts puts it
// in ArcMod.app/Contents/Helpers and signs it with the rest.
//   bun tools/build-import-app.ts <folder> [--importer <executable>]   (on its own, to work on the window)
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { writeAppIcon } from "./app-icon";
import { flagValue } from "./build-paths";

const root = join(import.meta.dir, "..");
const NAME = "ArcMod Import";

const run = (command: readonly string[]): void => {
  const result = Bun.spawnSync([...command], { stdout: "pipe", stderr: "pipe" });
  if (!result.success) throw new Error(`${command.join(" ")}\n${result.stderr.toString()}`);
};

// importer: an executable to use instead of the real one, e.g. a stand-in that prints made-up events.
export const buildImportApp = (folder: string, icon: string, importer?: string): string => {
  const app = join(folder, `${NAME}.app`);
  const executables = join(app, "Contents/MacOS");
  rmSync(app, { recursive: true, force: true });
  [executables, join(app, "Contents/Resources")].forEach((path) => mkdirSync(path, { recursive: true }));
  copyFileSync(icon, join(app, "Contents/Resources/ArcModIcon.icns"));
  const plist = join(app, "Contents/Info.plist");
  writeFileSync(plist, JSON.stringify({
    CFBundleIdentifier: "company.thebrowser.Browser.mod.import",
    CFBundleName: NAME,
    CFBundleDisplayName: NAME,
    CFBundleExecutable: NAME,
    CFBundleIconFile: "ArcModIcon",
    CFBundlePackageType: "APPL",
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleShortVersionString: "1.0",
    CFBundleVersion: "1",
    LSMinimumSystemVersion: "13.0",
    NSHighResolutionCapable: true,
    ...(importer === undefined ? {} : { ArcModImportBrowsers: ["company.thebrowser.Browser.mod.import-test"] }),
  }));
  run(["plutil", "-convert", "xml1", plist]);
  run(["xcrun", "swiftc", "-O", "-parse-as-library", "-warnings-as-errors", "-target", "arm64-apple-macos13.0",
    "-o", join(executables, NAME), join(root, "mods/import/ImportWindow.swift")]);
  const tool = join(executables, "arc-importer");
  if (importer !== undefined) copyFileSync(importer, tool);
  else {
    run([process.execPath, "build", "--compile", "--target=bun-darwin-arm64", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig",
      join(root, "tools/import-arc-data.ts"), "--outfile", tool]);
  }
  return app;
};

if (import.meta.main) {
  const [folder] = process.argv.slice(2);
  if (folder === undefined || folder.startsWith("--")) throw new Error("usage: bun tools/build-import-app.ts <folder> [--importer <executable>]");
  const icon = join(root, "build/ArcModIcon.icns");
  mkdirSync(join(root, "build"), { recursive: true });
  writeAppIcon(icon);
  const app = buildImportApp(resolve(folder), icon, flagValue(process.argv, "--importer"));
  for (const path of [join(app, "Contents/MacOS/arc-importer"), app]) run(["codesign", "--force", "--sign", "-", "--timestamp=none", path]);
  console.log(`built ${app}`);
}
