// What every part of the rehearsal uses: a folder of its own, a stand-in for GitHub, the source checkout and the app to
// update, and ways to look at both. Nothing here touches the everyday ArcMod: the test apps have the validation build's
// name, so they use its data folder and Chromium's test key, never the Keychain.
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { runningAt } from "../build-paths";

export const root = join(import.meta.dir, "../..");
export const folder = join(root, "build/update-rehearsal");
export const inside = (...path: readonly string[]): string => join(folder, ...path);
export const source = inside("source");
export const installed = inside("installed");
export const app = join(installed, "ArcMod.app");
export const staged = join(source, "build/.ArcMod.staging.app");
export const buildId = "company.thebrowser.Browser.mod.validation";

// `from` is the newest release, `next` the one that's coming, from this checkout's commit, and `after` the one after it.
export type Plan = { readonly updater: string; readonly from: string; readonly next: string; readonly after: string; readonly downloads: Readonly<Record<string, string>> };
const isPlan = (value: unknown): value is Plan => typeof value === "object" && value !== null &&
  ["updater", "from", "next", "after"].every((key) => typeof (value as Readonly<Record<string, unknown>>)[key] === "string") && typeof (value as { readonly downloads?: unknown }).downloads === "object";
export const readPlan = (): Plan | undefined => {
  if (!existsSync(inside("plan.json"))) return undefined;
  const value: unknown = JSON.parse(readFileSync(inside("plan.json"), "utf8"));
  return isPlan(value) ? value : undefined;
};

const gitLfs = Bun.which("git-lfs");
export const environment: Readonly<Record<string, string>> = {
  HOME: homedir(), TMPDIR: tmpdir(), USER: process.env["USER"] ?? "", LANG: "en_US.UTF-8",
  PATH: [dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin", ...(gitLfs === null ? [] : [dirname(gitLfs)])].join(":"),
  ARCMOD_SIGN_IDENTITY: "-", GIT_LFS_SKIP_SMUDGE: "1", GIT_CONFIG_GLOBAL: inside("gitconfig"),
};

export const succeeds = (command: readonly string[], cwd = folder): boolean => Bun.spawnSync([...command], { cwd, env: environment, stdout: "ignore", stderr: "ignore" }).success;
// What it printed, also when it failed. `must` throws then.
export const output = (command: readonly string[], cwd = folder): string => Bun.spawnSync([...command], { cwd, env: environment, stderr: "ignore" }).stdout.toString().trim();
export const must = (command: readonly string[], cwd = folder): string => {
  const result = Bun.spawnSync([...command], { cwd, env: environment, stderr: "pipe" });
  if (!result.success) throw new Error(`${command.join(" ")}\n${result.stderr.toString().trim()}`);
  return result.stdout.toString().trim();
};
export const git = (...args: readonly string[]): string => output(["git", "-C", source, ...args]);
export const remove = (path: string): void => { rmSync(path, { recursive: true, force: true }); };
export const copy = (from: string, to: string): void => { remove(to); mkdirSync(dirname(to), { recursive: true }); must(["cp", "-cR", from, to]); };

export const waitFor = async <T>(read: () => Promise<T | undefined> | T | undefined, seconds: number): Promise<T | undefined> => {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (value !== undefined || Date.now() > deadline) return value;
    await Bun.sleep(200);
  }
};
export const comes = async (test: () => Promise<boolean> | boolean, seconds: number): Promise<boolean> => await waitFor(async () => await test() ? true : undefined, seconds) === true;
export const exitOf = async (child: Bun.Subprocess, seconds: number): Promise<number | "never"> => await Promise.race([child.exited, Bun.sleep(seconds * 1000).then(() => "never" as const)]);

// --- The app ---

export const plist = (key: string, at = app): string => output(["plutil", "-extract", key, "raw", join(at, "Contents/Info.plist")]);
export const version = (at = app): string => plist("ArcModVersion", at);
export const engine = (at = app): string => output(["dwarfdump", "--uuid", "--arch", "arm64", join(at, "Contents/Frameworks/ArcCore.framework/Versions/A/ArcCore")]).split(" ")[1] ?? "none";
export const codeOf = (at = app): string => /CDHash=(\w+)/.exec(Bun.spawnSync(["codesign", "-dvvv", at], { stderr: "pipe" }).stderr.toString())?.[1] ?? "none";
// Without --strict: an app that was opened has an icon of its own from Finder, which strict checking refuses.
export const complete = (at = app): boolean => succeeds(["codesign", "--verify", "--deep", at]);
export const describe = (at = app): string => existsSync(at) ? `${version(at)}, engine ${engine(at).slice(0, 8)}, ${complete(at) ? "complete" : "NOT COMPLETE"}` : "no app";

export const kept = (name: string): string => inside("kept", `${name}.app`);
export const install = (name: string): void => { remove(installed); copy(kept(name), app); };
export const processes = (): readonly number[] => runningAt(app).map((line) => Number.parseInt(line, 10));
export const windows = (): number => { const [first] = processes(); return first === undefined ? 0 : Number(output([inside("windows"), String(first)])); };
export const end = async (): Promise<void> => {
  processes().forEach((pid) => { process.kill(pid, "SIGKILL"); });
  await comes(() => processes().length === 0, 8);
  await Bun.sleep(500);
};
// A test app without data from an earlier one, and without macOS bringing windows back.
export const forget = (id: string): void => {
  remove(join(homedir(), "Library/Application Support/ArcModValidation"));
  succeeds(["defaults", "delete", id]);
  must(["defaults", "write", id, "ApplePersistenceIgnoreState", "-bool", "YES"]);
};
export const open = async (): Promise<boolean> => { output([join(source, "tools/run-mod.sh"), "--app", app, "--background"], source); return await comes(() => windows() > 0, 40); };
export const quit = async (): Promise<boolean> => { succeeds(["osascript", "-e", `tell application "${app}" to quit`]); return await comes(() => processes().length === 0, 20); };

// --- The source checkout ---

// As someone who builds from source has it: on master, or at a release's tag.
export const checkout = (at: string, on: "master" | "tag" = "master"): void => {
  const origin = `file://${inside("origin.git")}`;
  if (!existsSync(source)) must(["git", "clone", "-q", origin, source]);
  git("remote", "set-url", "origin", origin);
  git("merge", "--abort");
  must(["git", "-C", source, "switch", "-q", "--discard-changes", "--detach", at]);
  git("clean", "-fdq", "-e", "build", "-e", "node_modules");
  git("branch", "-D", "master");
  if (on === "master") must(["git", "-C", source, "switch", "-q", "-c", "master", at]);
  git("worktree", "prune");
  [join(source, "build/release-source"), staged].forEach(remove);
};
// A commit and changes of one's own, which an update has to leave alone.
export const ownWork = (): void => {
  must(["git", "-C", source, "commit", "-q", "--allow-empty", "-m", "own work"]);
  writeFileSync(join(source, "LICENSE"), "changed");
  writeFileSync(join(source, "own.txt"), "own");
};
export const sourceState = (): string => [git("status", "--porcelain"), git("rev-parse", "HEAD"), git("symbolic-ref", "-q", "HEAD"), git("diff"), git("stash", "list")].join("\n");
export const isAt = (tag: string): boolean => git("rev-parse", "HEAD") === git("rev-parse", `${tag}^{commit}`) && git("status", "--porcelain") === "";

const commands = (): readonly string[] => output(["ps", "-axo", "pid=,command="]).split("\n").map((line) => line.trim());
export const stillRunning = (test: (command: string) => boolean): readonly string[] => commands().filter(test).map((line) => `still running: ${line.slice(0, 120)}`);
// What an update from source may leave behind.
export const leftovers = (): readonly string[] => [
  ...[join(source, "build/release-source"), staged, join(source, ".git/index.lock")].filter((path) => existsSync(path)).map((path) => path.slice(folder.length + 1)),
  ...(git("worktree", "list").split("\n").length > 1 ? ["a Git worktree"] : []),
  ...(existsSync(installed) ? readdirSync(installed).filter((name) => name !== "ArcMod.app").map((name) => `installed/${name}`) : []),
  ...stillRunning((command) => command.includes(`${source}/`) || (command.includes("tools/build-mod.ts") && command.includes("--stage-only"))),
];

// --- The stand-in for GitHub ---

export type Mode = "ok" | "server error" | "rate limit" | "not found" | "damaged" | "cut" | "stall";
type GitHub = {
  readonly url: string;
  // What it answers from now on: the newest release and how downloads go.
  readonly set: (newest: string, mode?: Mode) => void;
  // Whether a download was asked for since the last `set`.
  readonly downloading: () => boolean;
  readonly stop: () => void;
};
export const startGitHub = (plan: Plan): GitHub => {
  const now: { newest: string; mode: Mode; downloads: number } = { newest: plan.from, mode: "ok", downloads: 0 };
  const releases = (): Response => {
    const order = [plan.from, plan.next, plan.after], page = "https://github.com/CryogenicPlanet/arc/releases/tag/";
    return Response.json([
      ...order.slice(0, order.indexOf(now.newest) + 1).map((tag) => ({ tag_name: tag, html_url: `${page}${tag}`, draft: false, prerelease: false })),
      { tag_name: "v99.0.0", html_url: `${page}v99.0.0`, draft: true, prerelease: false },
    ]);
  };
  const download = async (path: string): Promise<Response> => {
    const file = plan.downloads[path.replace("/github.com", "")] ?? inside("served", basename(path));
    if (!path.endsWith(".sha256")) now.downloads += 1;
    if (now.mode === "not found" || !existsSync(file)) return new Response("Not Found", { status: 404 });
    const whole = Bun.file(file);
    if (path.endsWith(".sha256") || now.mode === "ok") return new Response(whole);
    if (now.mode === "damaged") {
      const bytes = new Uint8Array(await whole.arrayBuffer());
      bytes[1000] = ((bytes[1000] ?? 0) + 1) % 256;
      return new Response(bytes);
    }
    // Half of it, and then the connection breaks or nothing more comes.
    const half = new Uint8Array(await whole.slice(0, Math.floor(whole.size / 2)).arrayBuffer()), breaks = now.mode === "cut";
    return new Response(new ReadableStream({ start: async (stream) => {
      stream.enqueue(half);
      if (breaks) { await Bun.sleep(300); stream.error(new Error("cut")); }
    } }), { headers: { "content-length": String(whole.size) } });
  };
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: async (request) => {
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/api.github.com")) return await download(path);
    return now.mode === "server error" ? new Response("no", { status: 500 }) : now.mode === "rate limit" ? Response.json({ message: "API rate limit exceeded" }) : releases();
  } });
  return {
    url: `http://127.0.0.1:${server.port}`,
    set: (newest, mode = "ok") => { Object.assign(now, { newest, mode, downloads: 0 }); },
    downloading: () => now.downloads > 0,
    stop: () => { void server.stop(true); },
  };
};
export const nowhere = "http://127.0.0.1:9";

// --- Running an updater ---

export type Run = { readonly child: Bun.Subprocess; readonly text: () => string };
export const runLogged = (name: string, command: readonly string[], options: { readonly cwd: string; readonly env: Readonly<Record<string, string>>; readonly group?: boolean }): Run => {
  const log = inside("logs", `${name.replaceAll(/[^\w.]+/g, "-")}.log`);
  mkdirSync(dirname(log), { recursive: true });
  writeFileSync(log, "");
  const to = openSync(log, "a");
  return { child: Bun.spawn([...command], { cwd: options.cwd, env: options.env, detached: options.group === true, stdin: "ignore", stdout: to, stderr: to }), text: () => readFileSync(log, "utf8") };
};
// The checkout's own updater, in a process group of its own, as in a Terminal window.
export const update = (name: string, github: string, args: readonly string[] = []): Run =>
  runLogged(name, ["bun", "tools/update.ts", ...args, "--app", app], { cwd: source, group: true, env: { ...environment, REHEARSAL_GITHUB: github, BUN_OPTIONS: `--preload=${join(import.meta.dir, "github.ts")}` } });
// What Ctrl-C or closing the Terminal window does: the signal goes to everything in it.
export const signalAll = (run: Run, signal: NodeJS.Signals): void => { process.kill(-run.child.pid, signal); };

// --- What it found ---

export type Report = {
  readonly note: (text: string) => void;
  readonly check: (what: string, good: boolean, detail?: string) => void;
  readonly show: (run: Run, lines?: number) => void;
  readonly nothingLeft: (left: readonly string[]) => void;
  readonly wrong: () => number;
};
export const startReport = (): Report => {
  const found: string[] = [];
  const check = (what: string, good: boolean, detail = ""): void => {
    console.log(`${good ? "  ok   " : "WRONG  "}${what}${detail === "" ? "" : ` — ${detail}`}`);
    if (!good) found.push(what);
  };
  return {
    note: (text) => { console.log(`\n## ${text}`); },
    check,
    show: (run, lines = 5) => {
      const last = run.text().replaceAll(/\r[^\n]*\r/g, "\n").split("\n").filter((line) => line.trim() !== "" && !/^ {2}signed |^[#=O\- ]*[\d.]*%?$/.test(line)).slice(-lines);
      console.log(last.map((line) => `       | ${line.slice(-200)}`).join("\n"));
    },
    nothingLeft: (left) => { check("nothing is left behind", left.length === 0, left.join("; ")); },
    wrong: () => found.length,
  };
};

export type Lab = { readonly plan: Plan; readonly github: GitHub; readonly report: Report };
// Starts, shows a window, keeps running and quits.
export const opensAndQuits = async ({ report }: Lab, what: string): Promise<void> => {
  await end();
  const opened = await open();
  await Bun.sleep(4000);
  const stays = processes().length === 1, left = await quit();
  report.check(`${what} starts, shows a window and quits`, opened && stays && left, `window ${opened}, running ${stays}, quit ${left}`);
  await end();
};
