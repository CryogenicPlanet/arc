// A stand-in for ArcMod's repository with three releases, all of it local: the newest one there is, this checkout's
// commit as the next one, and one after it. Then the app that someone who built the newest one has.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { compareVersions, parseVersion } from "../update";
import { buildId, checkout, complete, copy, describe, environment, folder, forget, inside, install, kept, must, opensAndQuits, output, remove, root, source, staged, startGitHub, startReport, type Plan } from "./lab";
import { updaterChanges, updaterFiles } from "./passed";

type Pin = { readonly tag: string; readonly chromium: string; readonly url: string; readonly sha256: string };
const isPin = (value: unknown): value is Pin => typeof value === "object" && value !== null &&
  ["tag", "chromium", "url", "sha256"].every((key) => typeof (value as Readonly<Record<string, unknown>>)[key] === "string");
const pinIn = (checkoutFolder: string): Pin => {
  const value: unknown = JSON.parse(readFileSync(join(checkoutFolder, "resources/engine-release.json"), "utf8"));
  if (!isPin(value)) throw new Error("resources/engine-release.json isn't what it was");
  return value;
};
const sum = (file: string): string => must(["shasum", "-a", "256", file]).split(" ")[0] ?? "";

const releases = inside("releases");
const inReleases = (...args: readonly string[]): string => must(["git", "-C", releases, ...args]);

const newestRelease = (): string => {
  const [head, tags] = [must(["git", "-C", root, "rev-parse", "HEAD"]), must(["git", "-C", root, "tag", "--merged", "HEAD", "--list", "v*"]).split("\n")];
  const found = tags.filter((tag) => parseVersion(tag) !== undefined && output(["git", "-C", root, "rev-parse", `${tag}^{commit}`]) !== head).toSorted((a, b) => {
    const [first, second] = [parseVersion(a), parseVersion(b)];
    return first === undefined || second === undefined ? 0 : compareVersions(second, first);
  })[0];
  if (found === undefined) throw new Error("this checkout has no release tag; run git fetch --tags");
  return found;
};
const later = (tag: string, by: number): string => {
  const found = parseVersion(tag);
  if (found === undefined) throw new Error(`${tag} isn't a release`);
  return `v${found[0]}.${found[1]}.${found[2] + by}`;
};

// The test apps' name and bundle ID, in the release's own source. The name is what keeps them off the Keychain and out of
// the everyday ArcMod's data, so a release whose source reads differently must not be built.
const rename = (): void => {
  const change = (file: string, from: string, to: string): void => {
    const text = readFileSync(join(releases, file), "utf8");
    if (text.includes(to)) return;
    if (text.split(from).length !== 2) throw new Error(`${file} has changed, so the rehearsal can't give its apps another name: no single ${from}`);
    writeFileSync(join(releases, file), text.replace(from, to));
  };
  const everyday = "company.thebrowser.Browser.mod";
  change("tools/agent-session.ts", `: "${everyday}",`, `: "${buildId}",`);
  change("tools/update.ts", `const BUNDLE_ID = "${everyday}"`, `const BUNDLE_ID = "${buildId}"`);
  change("tools/build-mod.ts", 'plutil("-replace", "CFBundleName", "-string", appName)', 'plutil("-replace", "CFBundleName", "-string", "ArcModValidation")');
};

// The engine a release pins, as the file that GitHub would send: downloaded once, or made from `framework`.
const engineFile = async (pin: Pin, framework: string | undefined): Promise<string> => {
  mkdirSync(inside("engines"), { recursive: true });
  if (framework !== undefined) {
    const [made, zip] = [inside("engines", "made"), inside("engines", "made.zip")];
    copy(framework, join(made, "ArcCore.framework"));
    must(["ditto", "-c", "-k", "--keepParent", join(made, "ArcCore.framework"), zip]);
    remove(made);
    const final = inside("engines", `${sum(zip)}.zip`);
    must(["mv", zip, final]);
    return final;
  }
  const file = inside("engines", `${pin.sha256}.zip`);
  if (existsSync(file) && sum(file) === pin.sha256) return file;
  console.log(`• downloading Arc Engine ${pin.tag}`);
  const response = await fetch(pin.url);
  if (!response.ok) throw new Error(`Arc Engine ${pin.tag} isn't on GitHub (HTTP ${response.status}); give the rehearsal a compiled one with --engine <ArcCore.framework>`);
  await Bun.write(file, response);
  if (sum(file) !== pin.sha256) throw new Error(`Arc Engine ${pin.tag} doesn't match its SHA-256`);
  return file;
};

// Commits what's in `releases` as a release, with its engine recorded as tested with it.
const release = async (tag: string, framework?: string): Promise<Readonly<Record<string, string>>> => {
  rename();
  const pin = pinIn(releases), file = await engineFile(pin, framework), sha256 = sum(file);
  // The next release may still pin the newest one's engine. A compiled one needs an address of its own then.
  const url = framework === undefined ? pin.url : `${pin.url}.${tag}`;
  const save = (appChanges: string): void => { writeFileSync(join(releases, "resources/engine-release.json"), `${JSON.stringify({ ...pin, url, sha256, tested: { sha256, appChanges } }, null, 2)}\n`); };
  save("0");
  if (existsSync(join(releases, "tools/engine-gate.ts"))) save(must(["bun", "-e", 'console.log((await import("./tools/engine-gate")).appChanges(process.cwd()))'], releases));
  inReleases("add", "-A");
  inReleases("commit", "-q", "-m", `Release ${tag}`);
  inReleases("tag", "-f", tag);
  return { [new URL(url).pathname]: file };
};

// Arc itself, from this checkout, where Git LFS looks for it.
const arcFiles = (): void => {
  for (const name of must(["git", "-C", releases, "ls-files", "bin"]).split("\n")) {
    const id = /^oid sha256:([0-9a-f]{64})$/m.exec(inReleases("show", `HEAD:${name}`))?.[1];
    if (id === undefined) continue;
    const own = join(root, name), stored = inside("origin.git/lfs/objects", id.slice(0, 2), id.slice(2, 4), id);
    if (!existsSync(own) || sum(own) !== id) throw new Error(`${name} isn't here; run git lfs pull --include="bin/*"`);
    mkdirSync(dirname(stored), { recursive: true });
    must(["cp", "-c", own, stored]);
  }
};

export const setUp = async (engines: { readonly old?: string; readonly next?: string }): Promise<Plan> => {
  mkdirSync(folder, { recursive: true });
  const changed = output(["git", "-C", root, "status", "--porcelain", "--", ...updaterFiles]);
  if (changed !== "") throw new Error(`commit first, because the rehearsal releases this checkout's commit:\n${changed}`);
  ["origin.git", "releases", "source", "installed", "kept", "served", "logs", "home", "tmp", "bin", "press", "plan.json", "passed.json"].forEach((name) => { remove(inside(name)); });
  writeFileSync(inside("gitconfig"), ["[user]", "name = test", "email = test@example.com", "[commit]", "gpgsign = false", "[tag]", "gpgsign = false", "[advice]", "detachedHead = false", '[filter "lfs"]', "required = true",
    "clean = git-lfs clean -- %f", "smudge = git-lfs smudge -- %f", "process = git-lfs filter-process", ""].join("\n"));
  must(["clang", "-fobjc-arc", "-arch", "arm64", "-framework", "AppKit", join(import.meta.dir, "windows.m"), "-o", inside("windows")]);
  must(["clang", "-dynamiclib", "-fobjc-arc", "-arch", "arm64", "-framework", "AppKit", join(import.meta.dir, "press.m"), "-o", inside("press.dylib")]);

  const from = newestRelease(), [next, after] = [later(from, 1), later(from, 2)], head = must(["git", "-C", root, "rev-parse", "HEAD"]);
  console.log(`• making three releases: ${from}, ${next} (this commit, ${head.slice(0, 7)}) and ${after}`);
  must(["git", "clone", "-q", "--shared", "--no-checkout", root, releases]);
  // No hooks: Git LFS's would look for a server.
  inReleases("config", "core.hooksPath", "/dev/null");
  inReleases("switch", "-q", "-C", "master", `${from}^{commit}`);
  const first = await release(from, engines.old);
  // This checkout's files on top, as one commit, so `next` comes after `from`.
  inReleases("read-tree", "--reset", "-u", head);
  const second = await release(next, engines.next);
  const file = join(releases, "mods/local/TidyTabs.m");
  writeFileSync(file, `// the release after that\n${readFileSync(file, "utf8")}`);
  // Its pin is already the one that `next` got.
  const third = await release(after);
  inReleases("tag", "--list").split("\n").filter((tag) => ![from, next, after].includes(tag)).forEach((tag) => { inReleases("tag", "-d", tag); });
  must(["git", "init", "-q", "--bare", inside("origin.git")]);
  inReleases("push", "-q", inside("origin.git"), "master", from, next, after);
  arcFiles();
  return { updater: updaterChanges(root), from, next, after, downloads: { ...first, ...second, ...third } };
};

// Builds the app that someone on `from` has, from its own source, as its README says.
export const buildFirst = async (plan: Plan): Promise<boolean> => {
  const report = startReport(), github = startGitHub(plan);
  report.note(`${plan.from}, built from source`);
  checkout(plan.from);
  must(["git", "-C", source, "lfs", "pull", "--include=bin/*"], source);
  must(["bun", "install", "--frozen-lockfile"], source);
  const child = Bun.spawn(["bun", "tools/build-mod.ts", "--engine", "release", "--untested", "--stage-only"], { cwd: source, stdout: "ignore", stderr: "inherit",
    env: { ...environment, REHEARSAL_GITHUB: github.url, BUN_OPTIONS: `--preload=${join(import.meta.dir, "github.ts")}` } });
  report.check("it builds", await child.exited === 0 && complete(staged), describe(staged));
  mkdirSync(inside("kept"), { recursive: true });
  must(["mv", staged, kept(plan.from)]);
  install(plan.from);
  forget(buildId);
  await opensAndQuits({ plan, github, report }, plan.from);
  github.stop();
  return report.wrong() === 0;
};
