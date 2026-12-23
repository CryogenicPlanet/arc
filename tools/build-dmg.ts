#!/usr/bin/env bun
// Builds a distributable ArcMod DMG (Apple Silicon, ad-hoc signed) without touching /Applications/ArcMod.app.
//   bun tools/build-dmg.ts [--version v0.1.0] [--engine release|<ArcCore.framework>]
//                          [--source /Applications/Arc.app] [--out build/ArcMod-arm64.dmg]
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { stagedApp } from "./build-paths";
import { chromiumBehind } from "./chromium-current";
import { appChanges, testedTogether } from "./engine-gate";
import { engineRelease as pinned } from "./fetch-engine";
import { rehearsalMissing } from "./update-rehearsal/passed";

const root = join(import.meta.dir, "..");

const parseArgs = (args: readonly string[]) => {
  let version: string | undefined;
  let engine: string | undefined;
  let source: string | undefined;
  let out: string | undefined;
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (!["--version", "--engine", "--source", "--out"].includes(flag)) throw new Error(`unrecognized argument: ${flag}`);
    if (seen.has(flag)) throw new Error(`duplicate argument: ${flag}`);
    seen.add(flag);
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new Error(`missing value for ${flag}`);
    if (flag === "--version") {
      const trimmed = value.trim();
      if (!trimmed) throw new Error("missing value for --version");
      version = trimmed;
    } else if (flag === "--engine") {
      engine = value === "release" ? value : resolve(value);
    } else if (flag === "--source") {
      source = resolve(value);
    } else {
      const resolved = resolve(value);
      out = resolved.endsWith(".dmg") ? resolved : `${resolved}.dmg`;
    }
  }
  return { version, engine, source, out };
};

const sh = (cmd: readonly string[]): string => {
  const result = Bun.spawnSync([...cmd], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (!result.success) throw new Error(`${cmd.join(" ")}\n${result.stderr.toString()}`);
  return result.stdout.toString();
};

const sha256File = async (path: string): Promise<string> => {
  const hasher = new Bun.CryptoHasher("sha256");
  const stream = Bun.file(path).stream();
  for await (const chunk of stream) hasher.update(chunk);
  return hasher.digest("hex");
};

const formatBytes = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

const options = parseArgs(Bun.argv.slice(2));
const exactTag = Bun.spawnSync(["git", "-C", root, "describe", "--tags", "--exact-match", "--match", "v[0-9]*"], { stderr: "pipe" }).stdout.toString().trim();
const version = options.version ?? (exactTag || "dev");
// A release of ArcMod ships the Arc Engine release of the same version, tagged with the Chromium it's built on
// (ArcMod v0.2.3 ships Arc Engine v0.2.3@159.0.8154.113; resources/engine-release.json pins it), so the two never drift
// and the tag says what's inside.
if (options.engine === "release" && version !== "dev") {
  const engineRelease = JSON.parse(readFileSync(join(root, "resources/engine-release.json"), "utf8")) as { readonly tag?: unknown; readonly chromium?: unknown };
  // Arc's own layer is kept off the network, so ArcMod's security rests on Chromium updates: never ship an old one.
  if (typeof engineRelease.chromium !== "string") throw new Error("resources/engine-release.json has no chromium version");
  const engineTag = `${version}@${engineRelease.chromium}`;
  if (engineRelease.tag !== engineTag) throw new Error(`ArcMod ${version} would ship Arc Engine ${String(engineRelease.tag)}; release Arc Engine ${engineTag} with it`);
  // Building this release from source without test results only works if the recorded pair is the one in it.
  const changes = appChanges(root);
  if (!testedTogether(pinned, changes)) throw new Error(`resources/engine-release.json doesn't record this engine and these changes to Arc as tested together. Once the live tests have passed with them, set "tested" to ${JSON.stringify({ sha256: pinned.sha256, appChanges: changes })}, commit and tag again`);
  const missing = rehearsalMissing(root);
  if (missing !== undefined) throw new Error(missing);
  const latest = await chromiumBehind(engineRelease.chromium);
  if (latest) throw new Error(`Arc Engine ${String(engineRelease.tag)} is on Chromium ${engineRelease.chromium}, behind Google's stable ${latest}; bump it first (arc-engine ./sync-chromium.sh ${latest})`);
}
const outPath = options.out ?? join(root, "build/ArcMod-arm64.dmg");
const dmgStage = join(root, "build/dmg-stage");

console.log(`• building distributable ArcMod (${version})`);
const buildArgs = [
  process.execPath,
  join(root, "tools/build-mod.ts"),
  "--dist",
  "--version",
  version,
  ...(options.engine ? ["--engine", options.engine] : []),
  ...(options.source ? ["--source", options.source] : []),
];
const buildResult = Bun.spawnSync(buildArgs, { cwd: root, stdout: "inherit", stderr: "inherit" });
if (!buildResult.success) throw new Error("build-mod.ts --dist failed");

const appPath = stagedApp("ArcMod");
if (!existsSync(appPath)) throw new Error(`expected staged app at ${appPath}`);

// Verify no local builder metadata leaked into the distributable Info.plist.
const plist = join(appPath, "Contents/Info.plist");
const repoCheck = Bun.spawnSync(["defaults", "read", plist, "ArcModRepository"], { stderr: "pipe" });
if (repoCheck.success) throw new Error("distributable Info.plist must not contain ArcModRepository");
const engineStamp = Bun.spawnSync(["defaults", "read", plist, "ArcModBuildEngine"], { stderr: "pipe" }).stdout.toString().trim();
if (engineStamp.startsWith("/")) throw new Error(`distributable Info.plist must not contain a local path in ArcModBuildEngine: ${engineStamp}`);

try {
  console.log("• preparing DMG folder");
  rmSync(dmgStage, { recursive: true, force: true });
  mkdirSync(dmgStage, { recursive: true });
  sh(["cp", "-cR", appPath, join(dmgStage, "ArcMod.app")]);
  symlinkSync("/Applications", join(dmgStage, "Applications"));
  writeFileSync(
    join(dmgStage, "First Launch.txt"),
    [
      `ArcMod ${version} (Apple Silicon, based on Arc 1.168.0)`,
      "",
      "1. Drag ArcMod.app into Applications.",
      "2. Because this build is ad-hoc signed (not notarized with an Apple Developer ID),",
      "   macOS Gatekeeper blocks downloaded copies until quarantine is cleared once:",
      "",
      "   xattr -dr com.apple.quarantine /Applications/ArcMod.app",
      "",
      "3. Open ArcMod from Applications. On first launch, macOS asks to access",
      '   "Arc Safe Storage" in Keychain — enter your login password and choose Always Allow.',
      "",
      "Your existing /Applications/Arc.app and its data are never modified.",
      "Source & updates: https://arc.cryo.wtf  |  https://github.com/CryogenicPlanet/arc",
      "",
    ].join("\n"),
  );

  mkdirSync(dirname(outPath), { recursive: true });
  rmSync(outPath, { force: true });

  console.log(`• creating compressed DMG → ${outPath}`);
  sh(["hdiutil", "create", "-volname", "ArcMod", "-srcfolder", dmgStage, "-ov", "-format", "ULMO", outPath]);

  console.log("• verifying DMG");
  try {
    sh(["hdiutil", "verify", outPath]);
  } catch (error) {
    rmSync(outPath, { force: true });
    throw error;
  }
} finally {
  rmSync(dmgStage, { recursive: true, force: true });
}

const bytes = statSync(outPath).size;
const sha256 = await sha256File(outPath);
const shaPath = `${outPath}.sha256`;
writeFileSync(shaPath, `${sha256}  ${basename(outPath)}\n`);

console.log(`\nDMG ready:`);
console.log(`  file:    ${outPath}`);
console.log(`  version: ${version}`);
console.log(`  size:    ${formatBytes(bytes)} (${bytes} bytes)`);
console.log(`  sha256:  ${sha256}`);
console.log(`  digest:  ${shaPath}`);
