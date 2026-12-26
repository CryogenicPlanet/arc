#!/usr/bin/env bun
// Builds the arcmod command as a program of its own, with scriptc (https://scriptc.dev), which compiles TypeScript
// without putting a JavaScript engine in the result. tools/build-mod.ts puts it in ArcMod.app/Contents/Helpers.
//   bun tools/build-arcmod.ts <file> [--stand-in]   (with the pages of tools/arcmod-stand-in.ts, for tests)
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize, resolve } from "node:path";
import type { PageParts } from "./page-driver";
import { readPlaywrightParts } from "./playwright-parts";

const root = join(import.meta.dir, "..");
const native = "tools/arcmod-native";
const [system, manifest, pages, standIn, parts] = ["system.c", "ffi.json", "pages.ts", "stand-in-pages.ts", "parts.ts"].map((name) => join(native, name)) as [string, string, string, string, string];
// bun.lock has the hashes of its packages, and `bun install` checks them.
const compiler = join(root, "node_modules/@scriptc/cli-darwin-arm64/dist/bin/scriptc");

// The files, and every one that they bring in. Those with only types count: the compiler checks them too.
const importedBy = (files: readonly string[], from: string, seen: ReadonlySet<string> = new Set()): ReadonlySet<string> => {
  const fresh = [...new Set(files)].filter((file) => !seen.has(file) && existsSync(join(from, file)));
  if (fresh.length === 0) return seen;
  return importedBy(fresh.filter((file) => file.endsWith(".ts")).flatMap((file) => [...readFileSync(join(from, file), "utf8").matchAll(/^(?:import|export|\}) .*from "(\.[^"]+)";$/gm)]
    .map(([, path = ""]) => normalize(join(dirname(file), `${path}.ts`)))), from, new Set([...seen, ...fresh]));
};
export const arcmodSources = (from = root): readonly string[] => [...importedBy([join(native, "main.ts")], from), system, manifest, join(native, "parts.d.ts"), "tools/page-kit.js"];

// Unless told otherwise, scriptc leaves two helpers running for ten minutes, to be faster the next time.
const noHelpers = { SCRIPTC_CHECKER_SERVER: "0", SCRIPTC_CODEGEN_SERVER: "0" };
const run = (command: readonly string[], cwd: string): string => {
  const result = Bun.spawnSync([...command], { cwd, env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: process.env.HOME, TMPDIR: tmpdir(), ...noHelpers }, stdout: "pipe", stderr: "pipe" });
  if (!result.success) throw new Error(`${command.join(" ")}\n${result.stdout.toString()}${result.stderr.toString()}`);
  return `${result.stdout.toString()}${result.stderr.toString()}`;
};
// The folder's path ends up in the program.
export const buildArcmod = (program: string, { withStandIn = false, folder = mkdtempSync(join(tmpdir(), "arcmod-build-")) }: { readonly withStandIn?: boolean; readonly folder?: string } = {}): void => {
  if (!existsSync(compiler)) throw new Error("scriptc is missing. Run `bun install`. It needs macOS 15 and Xcode's command line tools");
  try {
    rmSync(folder, { recursive: true, force: true }); // left by one that was killed
    for (const file of [...arcmodSources(), ...(withStandIn ? importedBy([standIn], root) : [])]) {
      mkdirSync(join(folder, dirname(file)), { recursive: true });
      copyFileSync(join(root, file), join(folder, file));
    }
    if (withStandIn) copyFileSync(join(root, standIn), join(folder, pages));
    else {
      const texts: PageParts = { ...readPlaywrightParts(), kit: readFileSync(join(root, "tools/page-kit.js"), "utf8") };
      writeFileSync(join(folder, parts), `export const parts = ${JSON.stringify(texts)};\n`);
      rmSync(join(folder, native, "parts.d.ts"));
    }
    writeFileSync(join(folder, "package.json"), '{ "type": "module" }\n');
    run(["/usr/bin/xcrun", "clang", "-arch", "arm64", "-mmacosx-version-min=14.0", "-O2", "-Wall", "-Wextra", "-Werror", "-c", "system.c", "-o", "system.o"], join(folder, native));
    run(["/usr/bin/xcrun", "libtool", "-static", "-o", "system.a", "system.o"], join(folder, native));
    run([compiler, "build", join(native, "main.ts"), "--ffi", manifest, "--strip", "-o", "arcmod"], folder);
    mkdirSync(dirname(program), { recursive: true });
    copyFileSync(join(folder, "arcmod"), program);
  } finally { rmSync(folder, { recursive: true, force: true }); }
};
// Once it's signed. A compiler or macOS that's newer could change any of this without an error.
export const checkArcmod = (program: string): void => {
  const say = (...command: readonly string[]): string => run(command, "/");
  const wrong = [
    [say("/usr/bin/lipo", "-archs", program).trim() === "arm64", "isn't for arm64 alone"],
    [/minos 14\.0\b/.test(say("/usr/bin/xcrun", "vtool", "-show-build", program)), "isn't for macOS 14"],
    [/flags=\S*\([^)]*\bruntime\b/.test(say("/usr/bin/codesign", "-dv", program)), "has no hardened runtime"],
    [!say("/usr/bin/codesign", "-d", "--entitlements", "-", "--xml", program).includes("<plist"), "has entitlements"],
    [say(program, "help").includes("arcmod open"), "doesn't say its help"],
  ].flatMap(([good, problem]) => good === true ? [] : [problem]);
  if (wrong.length > 0) throw new Error(`the arcmod command ${wrong.join(", ")}`);
};

if (import.meta.main) {
  const [program, ...rest] = process.argv.slice(2);
  if (program === undefined || program.startsWith("--")) throw new Error("usage: bun tools/build-arcmod.ts <file> [--stand-in]");
  buildArcmod(resolve(program), { withStandIn: rest.includes("--stand-in") });
}
