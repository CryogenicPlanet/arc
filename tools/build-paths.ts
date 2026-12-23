// Where builds go. tools/build-mod.ts builds into a staging bundle and swaps it in only when the build has
// succeeded, so a failed build leaves the previous app in place. tools/update.ts builds with --stage-only
// while ArcMod keeps running, then swaps once ArcMod has quit.
// The everyday ArcMod is installed in /Applications (or ~/Applications when /Applications isn't writable) and
// opens like any app; `--debug` builds, test (validation) and agent builds stay in build/.
import { accessSync, constants, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

const root = join(import.meta.dir, "..");

export const finalApp = (appName: string): string => join(root, `build/${appName}.app`);
export const stagedApp = (appName: string): string => join(root, `build/.${appName}.staging.app`);

const writable = (directory: string): boolean => {
  try {
    accessSync(directory, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

export const installDirectory = (): string => writable("/Applications") ? "/Applications" : join(homedir(), "Applications");
export const installedApp = (): string => join(installDirectory(), "ArcMod.app");

// The everyday ArcMod this checkout manages. ArcMod's menu passes its own path (--app); otherwise the installed
// one if it exists, else a --debug build in build/.
export const everydayApp = (app?: string): { readonly path: string; readonly debug: boolean } => {
  if (app !== undefined) return { path: app, debug: app === finalApp("ArcMod") };
  return existsSync(installedApp()) || !existsSync(finalApp("ArcMod")) ? { path: installedApp(), debug: false } : { path: finalApp("ArcMod"), debug: true };
};

// The value after `flag` in a list of command-line arguments.
export const flagValue = (args: readonly string[], flag: string): string | undefined => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};

// Processes running an app bundle's main executable, compared as strings (paths may contain regex characters).
export const runningAt = (app: string): readonly string[] => {
  const executable = join(app, "Contents/MacOS/Arc");
  const processes = Bun.spawnSync(["ps", "-axo", "pid=,command="]).stdout.toString();
  return processes.split("\n").filter((line) => {
    const command = line.trim().replace(/^\d+\s+/, "");
    return command === executable || command.startsWith(`${executable} `);
  });
};

export const runningApp = (appName: string): readonly string[] => runningAt(finalApp(appName));

const aside = (final: string): string => join(dirname(final), `.${basename(final)}.old`);

// Puts back an app that a killed replacement had moved aside, with nothing in its place yet. An update has to do this
// before it looks at the app, or it finds none and picks Arc's own engine for the new one.
export const putBack = (final: string): boolean => {
  if (!existsSync(aside(final)) || existsSync(final)) return false;
  renameSync(aside(final), final);
  return true;
};

// Puts `staged` where `final` is. The old app is only moved aside until the new one is in its place, so there's always a
// complete one, also after Ctrl-C or a closed Terminal window: deleting an app takes a while, a rename doesn't.
export const replaceApp = (staged: string, final: string): void => {
  const folder = dirname(final);
  const [old, incoming] = [aside(final), join(folder, `.${basename(final)}.new`)];
  mkdirSync(folder, { recursive: true });
  // Left by one that was stopped: between the two renames, or while it cleaned up.
  putBack(final);
  [old, incoming].forEach((path) => { rmSync(path, { recursive: true, force: true }); });
  // A rename can't cross volumes; copy first then.
  const sameVolume = statSync(dirname(staged)).dev === statSync(folder).dev;
  if (!sameVolume && !Bun.spawnSync(["ditto", staged, incoming]).success) {
    rmSync(incoming, { recursive: true, force: true });
    throw new Error(`couldn't copy the build to ${folder}`);
  }
  const replaces = existsSync(final);
  if (replaces) renameSync(final, old);
  try {
    renameSync(sameVolume ? staged : incoming, final);
  } catch (error) {
    if (replaces) renameSync(old, final);
    throw error;
  }
  rmSync(old, { recursive: true, force: true });
  if (!sameVolume) rmSync(staged, { recursive: true, force: true });
};

// Replaces `final` (build/<App>.app unless given, e.g. the installed ArcMod) with the verified staged build.
export const swapInStagedApp = (appName: string, final: string = finalApp(appName)): void => {
  const staged = stagedApp(appName);
  if (!existsSync(staged)) throw new Error(`no staged build at ${staged}`);
  // Only a complete build is swapped in: it must carry a valid signature.
  if (!Bun.spawnSync(["codesign", "--verify", "--deep", "--strict", staged]).success) throw new Error(`the staged build at ${staged} isn't complete`);
  if (runningAt(final).length > 0) throw new Error(`refusing to replace running ${appName}`);
  replaceApp(staged, final);
};
