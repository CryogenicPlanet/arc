#!/usr/bin/env bun
// Builds build/ArcMod.app: a local-mode APFS clone of Arc 1.168.0 (/Applications/Arc.app while it's still
// 1.168.0, else the copy in bin/).
//   - own bundle id (company.thebrowser.Browser.mod) and Sparkle auto-update disabled
//   - arm64 executable, required ArcMod.dylib, fingerprinted local UI/URL/single-Little-Arc patches
//   - every nested binary re-signed inside-out (ad hoc, or the everyday ArcMod with this Mac's own Apple
//     Development certificate), WITHOUT hardened runtime (so no library validation) and without Arc's restricted entitlements (iCloud, keychain groups, push)
// /Applications/Arc.app is never modified.
//
//   bun tools/build-mod.ts [--source /Applications/Arc.app] [--validation | --agent <slug> | --preview]
//                          [--engine <ArcCore.framework> | release | arc]   (Arc Engine; see README)

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { hostResolverRules, servicePolicyHeader } from "./service-policy";
import { shortcutPolicyHeader } from "./shortcut-policy";
import { defaultArcSource } from "./arc-source";
import { engineRelease, fetchEngine } from "./fetch-engine";
import { finalApp, installedApp, putBack, runningAt, stagedApp, swapInStagedApp } from "./build-paths";
import { describeArgs } from "./update";
import { buildArcmod, checkArcmod } from "./build-arcmod";
import { buildImportApp } from "./build-import-app";
import { writeAppIcon } from "./app-icon";
import { verifyShippedShortcutCoverage } from "./shortcut-coverage";
import { parseBuildOptions, previewIdentity } from "./agent-session";
import { acquireLease } from "./agent-lease";
import { appChanges, buildRefusal, distributionTag, testedTogether } from "./engine-gate";
import { chromiumBehind } from "./chromium-current";
import { rehearsalMissing } from "./update-rehearsal/passed";

// All bundles share generated headers/dylib, so serialize complete builds.
const buildLease = acquireLease("global", join(homedir(), ".arcmod", "build-locks"));
process.on("exit", () => buildLease.release());
const root = join(import.meta.dir, "..");
const options = parseBuildOptions(Bun.argv.slice(2), Bun.argv.includes("--dist") ? distributionTag(root) : "");
const { session } = options;
// The everyday ArcMod, installed or --debug: both open the user's own profile.
const EVERYDAY = session.agent === undefined && session.appName === "ArcMod" && !options.dist;
// build/ArcModPreview.app: to try something next to the everyday ArcMod, with real logins but its own data.
const PREVIEW = session === previewIdentity;
if (EVERYDAY) putBack(installedApp()); // before anything asks which engine it has
// Which engine an ArcMod app was built with: "arc", "release", "custom" or the path it came from.
const engineName = (app: string): string | undefined => {
  const result = Bun.spawnSync(["plutil", "-extract", "ArcModBuildEngine", "raw", join(app, "Contents/Info.plist")], { stdout: "pipe", stderr: "ignore" });
  return result.success ? result.stdout.toString().trim() : undefined;
};
// The installed ArcMod's engine. A path may hold a newer compile by now, so take the copy inside the app itself.
const installedEngine = (): string | undefined => {
  const engine = engineName(installedApp());
  return engine === undefined || engine === "arc" || engine === "release" ? engine : join(installedApp(), "Contents/Frameworks/ArcCore.framework");
};
const APP_CHANGES = appChanges(root);
const installedChanges = (): string => Bun.spawnSync(["plutil", "-extract", "ArcModAppChanges", "raw", join(installedApp(), "Contents/Info.plist")], { stdout: "pipe", stderr: "ignore" }).stdout.toString().trim();
const requested = options.engine ?? (EVERYDAY ? installedEngine() : undefined);
const engineChoice = requested === "arc" ? undefined : requested;
// --engine release: the Arc Engine release this commit pins, downloaded and checked by tools/fetch-engine.ts.
// --engine arc: Arc's own. Without --engine, the everyday ArcMod keeps the engine it has.
const ENGINE = engineChoice === "release" ? await fetchEngine() : engineChoice === undefined ? undefined : resolve(engineChoice);
// Without --source: the installed Arc while it's still 1.168.0, else the copy in bin/.
const SOURCE = Bun.argv.includes("--source") ? options.source : defaultArcSource();
const { appName, bundleId: MOD_BUNDLE_ID } = session;
// Built into a staging bundle and swapped in at the end, so a failed build leaves the previous app in place.
// The everyday ArcMod is installed in Applications unless --debug or --dist; test and agent builds stay in build/.
const INSTALL = session.agent === undefined && appName === "ArcMod" && !options.debug && !options.dist;
const FINAL = INSTALL ? installedApp() : finalApp(appName);
const OUT = stagedApp(appName);
const DYLIB_INSTALL = "@executable_path/../Frameworks/ArcMod.dylib";

const sh = (cmd: readonly string[], opts: { quiet?: boolean } = {}): string => {
  const r = Bun.spawnSync([...cmd], { stderr: "pipe", stdout: "pipe" });
  if (!r.success) throw new Error(`${cmd.join(" ")}\n${r.stderr.toString()}`);
  if (!opts.quiet && r.stderr.length > 0) process.stderr.write(r.stderr);
  return r.stdout.toString();
};
const step = (msg: string): void => console.log(`• ${msg}`);

// Here and not in tools/update.ts: a release is built in a worktree of its own (tools/release-build.ts), which has none.
step("the packages in bun.lock");
sh([process.execPath, "install", "--frozen-lockfile", "--cwd", root], { quiet: true });

const walk = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isSymbolicLink() ? [] : e.isDirectory() ? [p, ...walk(p)] : [p];
  });

const isMachO = (p: string): boolean => {
  if (!statSync(p).isFile()) return false;
  const head = new Uint8Array(Bun.file(p).size >= 4 ? Bun.spawnSync(["head", "-c", "4", p]).stdout : []);
  const magic = head.length === 4 ? ((head[0] ?? 0) << 24) | ((head[1] ?? 0) << 16) | ((head[2] ?? 0) << 8) | (head[3] ?? 0) : 0;
  return [0xcffaedfe, 0xcefaedfe, 0xcafebabe, 0xfeedfacf].includes(magic >>> 0);
};

const CODE_BUNDLE = /\.(app|xpc|appex|plugin|framework)$/;
const depth = (p: string): number => p.split("/").length;

// ---------------------------------------------------------------------------------------------

// A staged build (--stage-only) can be made while the app runs; replacing the app can't.
const assertOutputStopped = (): void => {
  const running = runningAt(FINAL);
  if (running.length > 0) throw new Error(`refusing to overwrite running ${appName}: ${running.map((line) => line.trim()).join(", ")}`);
};
if (!options.stageOnly) assertOutputStopped();
if (!existsSync(SOURCE)) throw new Error(`source app not found: ${SOURCE}`);
const version = sh(["defaults", "read", join(SOURCE, "Contents/Info.plist"), "CFBundleShortVersionString"]).trim();
const build = sh(["defaults", "read", join(SOURCE, "Contents/Info.plist"), "CFBundleVersion"]).trim();
if (version !== "1.168.0" || build !== "88413") throw new Error(`unsupported Arc ${version} (${build}); local-mode patch targets 1.168.0 (88413)`);
step(`source ${SOURCE} (Arc ${version})`);
step(`verify complete menu coverage (${verifyShippedShortcutCoverage(SOURCE).length} actions)`);
step("verify native Foundation formatting ABI for compact state serialization");
console.log(`  ${sh(["xcrun", "swift", "-O", join(root, "tools/verify-foundation-abi.swift")]).trim()}`);
mkdirSync(join(root, "build"), { recursive: true });
writeFileSync(join(root, "build/ArcModServiceHosts.h"), servicePolicyHeader);
writeFileSync(join(root, "build/ArcModShortcutPolicy.h"), shortcutPolicyHeader);

const dylib = join(root, "build/ArcMod.dylib");
step("compile mods/hello/ArcMod.m → build/ArcMod.dylib");
sh([
  "clang", "-dynamiclib", "-arch", "arm64", "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-mmacosx-version-min=13.0",
  "-framework", "AppKit", "-framework", "CoreServices", "-framework", "WebKit", "-I", join(root, "build"), "-install_name", DYLIB_INSTALL, "-o", dylib,
  join(root, "mods/hello/ArcMod.m"), join(root, "mods/local/Launch.m"), join(root, "mods/local/ServicePolicy.m"), join(root, "mods/local/CommandLinks.m"),
  join(root, "mods/local/ShortcutPolicy.m"), join(root, "mods/local/TidyTabs.m"),
  join(root, "mods/local/ArcSidebar.m"), join(root, "mods/local/BrowserActions.m"),
  join(root, "mods/local/SafariStreaming.m"), join(root, "mods/local/StreamingLayers.m"),
]);

// Chromium upgrades a profile in place, and an older one then drops what it can't read.
const major = (version: string): number => Number.parseInt(version, 10);
if (EVERYDAY) {
  const framework = ENGINE ?? join(SOURCE, "Contents/Frameworks/ArcCore.framework");
  const version = sh(["plutil", "-extract", "CFBundleShortVersionString", "raw", join(framework, "Versions/A/Resources/Info.plist")]).trim();
  const last = join(homedir(), "Library/Application Support/ArcMod/User Data/Last Version");
  const profile = existsSync(last) ? readFileSync(last, "utf8").trim() : "";
  if (major(version) < major(profile)) {
    throw new Error(`your ArcMod profile was last opened by Chromium ${profile}, and this engine is ${version}: going back would lose data. Use --engine with that version or a newer one`);
  }
}

// What hasn't been through the live tests stays out of the everyday ArcMod and out of releases (tools/engine-gate.ts).
if ((EVERYDAY || options.dist) && ENGINE !== undefined) {
  const engineId = (framework: string): string => Bun.spawnSync(["dwarfdump", "--uuid", "--arch", "arm64", join(framework, "Versions/A/ArcCore")]).stdout.toString().split(/\s+/)[1] ?? "unknown";
  const current = join(installedApp(), "Contents/Frameworks/ArcCore.framework");
  const refusal = buildRefusal({
    dist: options.dist === true, untested: options.untested === true, app: APP_CHANGES,
    engine: { id: engineId(ENGINE), path: ENGINE, pinned: engineChoice === "release" },
    installed: { engine: existsSync(current) ? engineId(current) : undefined, app: installedChanges() },
  });
  if (refusal !== undefined) throw new Error(refusal);
}

// The DMG and a direct staged distribution must both pass the tagged release checks.
if (options.dist && options.version !== "dev") {
  const engineTag = `${options.version}@${engineRelease.chromium}`;
  if (engineRelease.tag !== engineTag) throw new Error(`ArcMod ${options.version} would ship Arc Engine ${engineRelease.tag}. Release Arc Engine ${engineTag} with it`);
  if (!testedTogether(engineRelease, APP_CHANGES)) throw new Error(`resources/engine-release.json must record this tested pair: ${JSON.stringify({ sha256: engineRelease.sha256, appChanges: APP_CHANGES })}`);
  const missing = rehearsalMissing(root);
  if (missing !== undefined) throw new Error(missing);
  const latest = await chromiumBehind(engineRelease.chromium);
  if (latest) throw new Error(`Arc Engine ${engineRelease.tag} is on Chromium ${engineRelease.chromium}, behind Google's stable ${latest}. Bump Chromium before release`);
}

step(`APFS-clone app → ${relative(root, OUT)}`);
rmSync(OUT, { recursive: true, force: true });
sh(["cp", "-cR", SOURCE, OUT]);
if (ENGINE !== undefined) {
  // Arc's app links @executable_path/../Frameworks/ArcCore.framework/Versions/A/ArcCore; the replacement
  // must have that layout and install name. It is re-signed with the rest of the bundle below.
  const engineBinary = join(ENGINE, "Versions/A/ArcCore");
  if (!existsSync(engineBinary)) throw new Error(`not an ArcCore.framework (no Versions/A/ArcCore): ${ENGINE}`);
  const installName = sh(["otool", "-D", engineBinary]).trim().split("\n").at(-1)?.trim();
  if (installName !== "@executable_path/../Frameworks/ArcCore.framework/Versions/A/ArcCore") {
    throw new Error(`engine install name is ${installName}, expected Arc's ArcCore path`);
  }
  // The everyday ArcMod keeps its keys in the Keychain item "Arc Safe Storage", like Arc's engine. An engine
  // that uses Chromium's own item couldn't read that profile.
  if ((MOD_BUNDLE_ID === "company.thebrowser.Browser.mod" || PREVIEW) && readFileSync(engineBinary).includes("Chromium Safe Storage")) {
    throw new Error(`this engine keeps keys under "Chromium Safe Storage", so the everyday ArcMod couldn't read its profile; `
      + "use Arc's engine or an Arc Engine build from eabe48ea on (`./package-engine.sh`)");
  }
  // Arc Engine v0.2.0 can't read a profile that Arc's engine wrote: it would sign you out and reset your extensions.
  if (MOD_BUNDLE_ID === "company.thebrowser.Browser.mod" && engineChoice === "release" && engineRelease.tag === "v0.2.0") {
    throw new Error("Arc Engine v0.2.0 is for test builds only (--validation); the everyday ArcMod needs a newer one");
  }
  const uuid = (binary: string): string => Bun.spawnSync(["dwarfdump", "--uuid", binary]).stdout.toString().split(" ")[1] ?? "unknown";
  const before = join(FINAL, "Contents/Frameworks/ArcCore.framework/Versions/A/ArcCore");
  step(`engine → ${ENGINE} (${uuid(engineBinary)}${existsSync(before) ? uuid(before) === uuid(engineBinary) ? ", unchanged" : `, was ${uuid(before)}` : ""})`);
  const frameworks = join(OUT, "Contents/Frameworks/ArcCore.framework");
  rmSync(frameworks, { recursive: true, force: true });
  sh(["cp", "-cR", ENGINE, frameworks]);
}
sh(["xattr", "-cr", OUT], { quiet: true });

step("Info.plist: bundle id, display name, Sparkle off");
const plist = join(OUT, "Contents/Info.plist");
const plutil = (...args: string[]): string => sh(["plutil", ...args, plist]);
plutil("-replace", "CFBundleIdentifier", "-string", MOD_BUNDLE_ID);
plutil("-replace", "CFBundleDisplayName", "-string", session.displayName);
// Arc's Swift layer names its data folder after CFBundleName (~/Library/Application Support/<name>),
// so this keeps the mod out of the real ~/Library/Application Support/Arc.
plutil("-replace", "CFBundleName", "-string", appName);
if (session.agent !== undefined) plutil("-insert", "ArcModAgentSession", "-string", session.agent);
plutil("-insert", "ArcModLocalMode", "-bool", "YES");
plutil("-insert", "ArcModHostResolverRules", "-string", hostResolverRules);
plutil("-replace", "SUEnableAutomaticChecks", "-bool", "NO");
plutil("-replace", "SUAutomaticallyUpdate", "-bool", "NO");
plutil("-replace", "SUFeedURL", "-string", "https://127.0.0.1:9/arcmod-updates-disabled.xml");
// Arc's Dock tile plug-in shows the chosen icon while Arc isn't running, without ArcMod's badge, and Arc
// tells it about changes by a notification name the real Arc's plug-in also receives. ArcMod's dylib
// badges the bundle's own custom icon instead, which the Dock uses once the plug-in is gone.
plutil("-remove", "NSDockTilePlugIn");
// ArcMod's own icon, which Finder, the DMG and the Dock show before ArcMod has run. Arc's asset catalog icon
// (CFBundleIconName) would win over it.
writeAppIcon(join(OUT, "Contents/Resources/ArcModIcon.icns"));
// ArcMod's Update button runs the same installer as the one-line install (site/install.sh), from inside the app.
copyFileSync(join(root, "site/install.sh"), join(OUT, "Contents/Resources/arcmod-install.sh"));
plutil("-replace", "CFBundleIconFile", "-string", "ArcModIcon");
plutil("-remove", "CFBundleIconName");
// The shown name is the localized CFBundleName (ArcMod menu → Rename App…). Arc names its data folder after
// the unlocalized CFBundleName, so renaming never moves the data. Only the normal ArcMod can be renamed.
plutil("-insert", "LSHasLocalizedDisplayName", "-bool", "YES");
// Read by tools/update.ts and ArcMod's update check: the release this build came from, its engine and its source.
const describe = options.version
  ?? Bun.spawnSync(["git", "-C", root, "describe", "--tags", "--always", "--dirty", ...describeArgs]).stdout.toString().trim();
plutil("-insert", "ArcModVersion", "-string", describe || "unknown");
plutil("-insert", "ArcModBuildEngine", "-string", engineChoice === "release" ? "release" : options.dist ? (ENGINE ? "custom" : "arc") : ENGINE ? engineName(resolve(ENGINE, "../../..")) ?? ENGINE : "arc");
plutil("-insert", "ArcModAppChanges", "-string", APP_CHANGES);
if (!options.dist) plutil("-insert", "ArcModRepository", "-string", options.repository ?? root);
// The everyday ArcMod uses the Keychain, not Chromium's test key (tools/keychain-profile.ts checks for this).
if (MOD_BUNDLE_ID === "company.thebrowser.Browser.mod") plutil("-insert", "ArcModKeychain", "-bool", "YES");
const shownName = !options.dist && session.agent === undefined && MOD_BUNDLE_ID === "company.thebrowser.Browser.mod"
  ? Bun.spawnSync(["defaults", "read", MOD_BUNDLE_ID, "ArcModAppName"]).stdout.toString().trim()
  : "";
if (shownName) {
  step(`shown name: ${shownName}`);
  const resources = join(OUT, "Contents/Resources");
  const folders = new Set(["en.lproj", ...readdirSync(resources).filter((name) => name.endsWith(".lproj"))]);
  folders.forEach((folder) => {
    mkdirSync(join(resources, folder), { recursive: true });
    const strings = join(resources, folder, "InfoPlist.strings");
    writeFileSync(strings, JSON.stringify({ CFBundleName: shownName, CFBundleDisplayName: shownName }));
    sh(["plutil", "-convert", "xml1", strings]);
  });
}
rmSync(join(OUT, "Contents/embedded.provisionprofile"), { force: true });
rmSync(join(OUT, "Icon\r"), { force: true });

step("main executable: thin to arm64, strip signature, apply local patches, insert required dylib");
const exe = join(OUT, "Contents/MacOS/Arc");
sh(["lipo", exe, "-thin", "arm64", "-output", `${exe}.arm64`]);
sh(["mv", `${exe}.arm64`, exe]);
sh(["codesign", "--remove-signature", exe]);
console.log(`  ${sh(["bun", join(root, "tools/patch-local-mode.ts"), exe]).trim()}`);
console.log(`  ${sh(["bun", join(root, "tools/insert-dylib.ts"), exe, DYLIB_INSTALL, "--strong"]).trim()}`);
sh(["cp", dylib, join(OUT, "Contents/Frameworks/ArcMod.dylib")]);

// Test and agent builds never hold real sessions, so only the everyday ArcMod can import.
if (MOD_BUNDLE_ID === "company.thebrowser.Browser.mod") {
  step("import window → Contents/Helpers");
  buildImportApp(join(OUT, "Contents/Helpers"), join(OUT, "Contents/Resources/ArcModIcon.icns"));
}

// Every build has it, for the tests. Only the everyday ArcMod links it into a folder of commands (mods/hello/ArcMod.m).
const COMMAND = join(OUT, "Contents/Helpers/arcmod");
step("arcmod command → Contents/Helpers, its skill → Contents/Resources");
// Always in the same folder, so that the same source gives the same program. Only one build runs at a time.
buildArcmod(COMMAND, { folder: join(tmpdir(), "arcmod-build") });
mkdirSync(join(OUT, "Contents/Resources/skills"), { recursive: true });
sh(["cp", "-R", join(root, "skills/arcmod"), join(OUT, "Contents/Resources/skills/arcmod")]);
// Of what's compiled into it (THIRD_PARTY_NOTICES.md).
const LICENSES = join(OUT, "Contents/Resources/arcmod-licenses");
mkdirSync(LICENSES, { recursive: true });
const packages = join(root, "node_modules");
sh(["cp", "-R", join(packages, "@scriptc/runtime-darwin-arm64/artifacts/licenses"), join(LICENSES, "scriptc-runtime")]);
sh(["cp", join(packages, "@scriptc/cli-darwin-arm64/dist/LICENSE"), join(LICENSES, "scriptc.txt")]);
sh(["cp", join(packages, "playwright-core/LICENSE"), join(LICENSES, "playwright.txt")]);
sh(["cp", join(packages, "playwright-core/NOTICE"), join(LICENSES, "playwright-notice.txt")]);

// Inside-out: loose Mach-O files that aren't a bundle's main executable, then bundles deepest first.
// macOS recognizes an ad hoc app only by the hash of that one build, so "Always Allow" for the Keychain, and camera and
// microphone permission, would end with every build. With a certificate they carry over. A certificate holds a person's
// name, so builds for others (--dist) never use one. ARCMOD_SIGN_IDENTITY picks another; "-" is ad hoc.
const signingIdentity = (): string => {
  if (options.dist) return "-";
  const chosen = process.env.ARCMOD_SIGN_IDENTITY;
  if (chosen !== undefined && chosen !== "") return chosen;
  if (!EVERYDAY && !PREVIEW) return "-";
  return /\b([0-9A-F]{40}) "Apple Development: /.exec(sh(["security", "find-identity", "-v", "-p", "codesigning"], { quiet: true }))?.[1] ?? "-";
};
const IDENTITY = signingIdentity();
step(`re-sign ${IDENTITY === "-" ? "ad hoc" : "with this Mac's Apple Development certificate"}, inside-out (no entitlements, and no hardened runtime but for arcmod)`);
const all = walk(OUT);
const bundles = all.filter((p) => CODE_BUNDLE.test(p) && statSync(p).isDirectory() && p !== OUT);
const bundleMains = new Set(
  bundles.flatMap((b) => {
    const name = b.split("/").at(-1)?.replace(CODE_BUNDLE, "") ?? "";
    return [join(b, "Contents/MacOS", name), join(b, name), join(b, "Versions/A", name), join(b, "Versions/B", name)];
  }),
);
const loose = all.filter((p) => !bundleMains.has(p) && !p.startsWith(exe) && isMachO(p));
const ordered = [...loose.toSorted((a, b) => depth(b) - depth(a)), ...bundles.toSorted((a, b) => depth(b) - depth(a)), OUT];
// Arc Engine can let this one program in without asking, whoever starts it. The hardened runtime keeps macOS from loading
// anyone else's library into it.
const sign = (p: string): void => void sh(["codesign", "--force", "--sign", IDENTITY, "--timestamp=none", ...(p === COMMAND ? ["--options", "runtime"] : []), p], { quiet: true });
ordered.forEach((p) => {
  sign(p);
  console.log(`  signed ${relative(OUT, p) || "ArcMod.app"}`);
});

step("verify");
sh(["codesign", "--verify", "--deep", "--strict", OUT], { quiet: true });
checkArcmod(COMMAND);
const loads = sh(["otool", "-L", exe]).split("\n").filter((l) => l.includes("ArcMod"));
console.log(`  codesign --verify --deep --strict: ok\n  ${loads.join("\n  ").trim()}`);
if (options.stageOnly) {
  console.log(`\nstaged ${relative(root, OUT)} from Arc ${version}`);
} else {
  assertOutputStopped();
  swapInStagedApp(appName, FINAL);
  if (INSTALL) {
    // One everyday ArcMod: drop an older build/ArcMod.app so two copies don't share the bundle ID.
    const lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
    if (existsSync(finalApp(appName)) && runningAt(finalApp(appName)).length === 0) {
      Bun.spawnSync([lsregister, "-u", finalApp(appName)]);
      rmSync(finalApp(appName), { recursive: true, force: true });
      console.log(`  removed the old ${relative(root, finalApp(appName))}; re-pin ArcMod in the Dock if you had it there`);
    }
    Bun.spawnSync([lsregister, "-f", FINAL]);
  }
  console.log(`\nbuilt ${INSTALL ? FINAL : relative(root, FINAL)} from Arc ${version}`);
}
