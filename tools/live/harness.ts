// Runs the test build (build/ArcModValidation.app) the way a person uses it, and reports what happened on screen.
// A check fails if the browser crashes, if Chromium writes a crash report while it keeps running, if the app stops
// answering, or if the visible result is wrong. Asking only the page isn't enough: a page can report full screen or
// picture-in-picture while the window shows nothing.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { finalApp, runningAt } from "../build-paths";
import type { Result } from "./results";
import { forgetWindows } from "./saved-state";
import { hasTurn, marked, takeTurn } from "./turn";

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
export type Window = { readonly class: string; readonly title: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly sheet: boolean; readonly parent: number; readonly attached: boolean; readonly fullScreen: boolean; readonly number: number; readonly covered: number; readonly onSpace: boolean; readonly key: boolean };
export type MenuItem = { readonly path: string; readonly enabled: boolean };
export type Target = { readonly id: string; readonly type: string; readonly url: string; readonly webSocketDebuggerUrl: string };

export const app = finalApp("ArcModValidation");
const executable = join(app, "Contents/MacOS/Arc");
export const bundleId = "company.thebrowser.Browser.mod.validation";
const data = join(homedir(), "Library/Application Support/ArcModValidation");
export const userData = join(data, "User Data");
const crashReports = join(homedir(), "Library/Application Support/Chromium/Crashpad/pending");
export const port = 19496;

export const output = (command: readonly string[]): string => Bun.spawnSync([...command], { stderr: "ignore" }).stdout.toString().trim();
export const waitFor = async <T>(read: () => Promise<T | undefined> | T | undefined, seconds: number): Promise<T | undefined> => {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (value !== undefined || Date.now() >= deadline) return value;
    await Bun.sleep(100);
  }
};

export const scratch = mkdtempSync(join(tmpdir(), "arcmod-live-"));
const appLog = join(scratch, "app.log");
export const downloads = join(scratch, "downloads");
// The lines of the browser's log with this in them.
export const logged = (part: string): readonly string[] => existsSync(appLog) ? readFileSync(appLog, "utf8").split("\n").filter((line) => line.includes(part)) : [];
const probeLibrary = join(scratch, "probe.dylib");
// What keychain.m answers when it's asked for the key.
const keychainAnswers = { given: 0, refused: -25293, locked: -25308, unsaved: -25300, broken: -25307 } as const;
const keychainLibrary = join(scratch, "keychain.dylib");
const buildProbe = (): void => {
  for (const [library, frameworks, sources] of [[probeLibrary, ["AppKit", "WebKit"], ["probe.m", "entry-probe.m"]], [keychainLibrary, ["Foundation", "Security"], ["keychain.m"]]] as const) {
    const built = Bun.spawnSync(["clang", "-dynamiclib", "-fobjc-arc", "-arch", "arm64", ...frameworks.flatMap((name) => ["-framework", name]), ...sources.map((name) => join(import.meta.dir, name)), "-o", library]);
    if (!built.success) throw new Error(`${sources.join(" and ")} didn't compile:\n${built.stderr.toString()}`);
  }
};

const processId = (): number | undefined => {
  const line = runningAt(app)[0];
  return line === undefined ? undefined : Number(line.trim().split(/\s+/)[0]);
};
// Crash reports from the test build's browser process. Other Chromium-based apps and helper processes don't count.
const reportCount = (): number => {
  const wanted = Buffer.from(executable, "utf16le");
  return existsSync(crashReports) ? readdirSync(crashReports).filter((name) => name.endsWith(".dmp") && readFileSync(join(crashReports, name)).includes(wanted)).length : 0;
};

export type Page = {
  readonly id: string;
  readonly send: (method: string, params?: { readonly [key: string]: Json }, sessionId?: string) => Promise<Record<string, unknown>>;
  readonly evaluate: (expression: string) => Promise<unknown>;
  // What Chromium wrote to the page's console, once the check has sent Log.enable.
  readonly logged: () => readonly string[];
  readonly close: () => void;
};
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

// `limit`: how long a page has to answer, in ms.
export const attach = async (url: string, limit = 6000): Promise<Page> => {
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error(`can't attach to ${url}`));
  });
  const waiting = new Map<number, (reply: Record<string, unknown>) => void>();
  const entries: string[] = [];
  socket.onmessage = (event) => {
    const message: unknown = JSON.parse(String(event.data));
    if (isRecord(message) && message.method === "Log.entryAdded" && isRecord(message.params) && isRecord(message.params.entry)) entries.push(String(message.params.entry.text));
    if (!isRecord(message) || typeof message.id !== "number") return;
    waiting.get(message.id)?.(isRecord(message.result) ? message.result : isRecord(message.error) ? { error: message.error } : {});
    waiting.delete(message.id);
  };
  const ids = { next: 0 };
  const send: Page["send"] = (method, params = {}, sessionId) => new Promise((resolve) => {
    const id = ids.next += 1;
    waiting.set(id, resolve);
    setTimeout(() => { if (waiting.delete(id)) resolve({ error: `timeout after ${limit / 1000} s` }); }, limit);
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    else resolve({ error: "closed" });
  });
  const evaluate: Page["evaluate"] = async (expression) => {
    const reply = await send("Runtime.evaluate", { expression, userGesture: true, awaitPromise: true, returnByValue: true });
    return isRecord(reply.result) ? reply.result.value : undefined;
  };
  return { id: url, send, evaluate, logged: () => [...entries], close: () => socket.close() };
};

const pageList = async (): Promise<readonly Target[] | undefined> => {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(6000) }).catch(() => undefined);
  return response === undefined ? undefined : await response.json() as readonly Target[];
};
export const targets = async (): Promise<readonly Target[]> => await pageList() ?? [];
// Whether a page is on screen. One that isn't loaded doesn't answer.
export const isVisible = async (target: Target): Promise<boolean> => {
  const page = await attach(target.webSocketDebuggerUrl).catch(() => undefined);
  const state = await Promise.race([page?.evaluate("document.visibilityState"), Bun.sleep(1500)]);
  page?.close();
  return state === "visible";
};
// Chromium calls a page "page" if a browser window owns it, and "other" if none does. Such a page looks fine on screen,
// but its links, page menu, shortcuts and full screen do nothing (SEV-2, 2026-12-22).
const lostPages = async (): Promise<string | undefined> => {
  const pages = await pageList();
  if (pages === undefined) return "the app doesn't say which pages it has";
  const strangers = pages.filter((target) => target.type === "other" && /^https?:/.test(target.url));
  const visible = await Promise.all(strangers.map(isVisible));
  const lost = strangers.filter((_, index) => visible[index]);
  return lost.length === 0 ? undefined : `no window owns ${lost.map((target) => target.url).join(", ")}`;
};
// The engine takes a moment to give a page its window back. An app started without the port can't be asked.
const debugging = { on: true };
const lasting = async (): Promise<string | undefined> => {
  if (!debugging.on || await waitFor(async () => await lostPages() === undefined ? true : undefined, 3) === true) return undefined;
  return await lostPages();
};
export const browserPage = async (): Promise<Page> => {
  const version: unknown = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(6000) })).json();
  if (!isRecord(version) || typeof version.webSocketDebuggerUrl !== "string") throw new Error("no browser endpoint");
  return await attach(version.webSocketDebuggerUrl);
};

const ask = { next: 0 };
export const probe = async (request: { readonly do: string; readonly [key: string]: Json }, seconds = 3): Promise<Record<string, unknown> | undefined> => {
  const id = ask.next += 1;
  const out = join(scratch, "out");
  rmSync(out, { force: true });
  writeFileSync(join(scratch, "in.part"), JSON.stringify({ id, ...request }));
  renameSync(join(scratch, "in.part"), join(scratch, "in"));
  return await waitFor(() => {
    if (!existsSync(out)) return undefined;
    const reply: unknown = JSON.parse(readFileSync(out, "utf8"));
    return isRecord(reply) && reply.id === id ? reply : undefined;
  }, seconds);
};
const locked = (): boolean => /CGSSessionScreenIsLocked"\s*=\s*Yes/.test(output(["ioreg", "-n", "Root", "-d1"]));
// How much of each window shows this color, from 0 to 1. Displays change colors a little, so close is enough.
export const shows = async (color: string): Promise<readonly { readonly window: string; readonly part: number }[]> => {
  const channels = (hex: string): readonly number[] => [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  const wanted = channels(color);
  const seen = ((await probe({ do: "look" }))?.windows ?? []) as readonly { readonly class: string; readonly colors: readonly string[] }[];
  // A locked or sleeping Mac gives black pictures of every window, and so does a window the app never drew.
  if (seen.length > 0 && seen.every((window) => window.colors.every((found) => found === "000000"))) {
    throw new Error(locked()
      ? "this Mac's screen is locked or asleep, so the test can't see the windows; unlock it and run again"
      : "every window is blank although the screen is unlocked: the app hasn't drawn them");
  }
  return seen.map((window) => ({
    window: window.class,
    part: window.colors.filter((found) => channels(found).every((value, at) => Math.abs(value - (wanted[at] ?? 0)) < 48)).length / Math.max(1, window.colors.length),
  }));
};
export const windows = async (): Promise<readonly Window[]> => ((await probe({ do: "windows" }))?.windows ?? []) as readonly Window[];
// Chrome's own windows and bubbles. Arc's app has its own, so one of these on screen is a mistake unless a check allows it.
export const chromeWindows = (all: readonly Window[]): readonly Window[] => all.filter((window) => /NativeWidget|ChromeNativeWidget|ViewsNSWindow/.test(window.class));

// macOS's colour picker, which EyeDropper.open() shows, runs in a shared helper that stays up until someone picks a
// colour or presses Esc, even after the page or the app is gone (as in Chrome), and it ignores SIGTERM. The checks
// force-quit the helpers that weren't already running when this run began, so one someone has open is left alone.
const colorPickers = (): readonly number[] => output(["pgrep", "-f", "ColorSampler.xpc/Contents/MacOS/ColorSampler"]).split("\n").filter((pid) => pid !== "").map(Number);
const pickersBefore = new Set(colorPickers());
export const endColorPickers = (): void => {
  for (const pid of colorPickers()) if (!pickersBefore.has(pid)) process.kill(pid, "SIGKILL");
};
// What decides whether macOS puts a new app in front, noted just before each start. On 2026-12-27 the same checks passed and
// failed on one Mac, and nothing told what was different.
const lastEnd = join(homedir(), ".arcmod", "live-tests", "last-end"); // also for the next run
const noteEnd = (): void => writeFileSync(lastEnd, "");
const launch = { at: 0, before: "nothing noted" };
// Every app's windows from front to back, as macOS has them, each with its number.
const windowOrder = (): readonly { readonly owner: string; readonly number: number }[] => output(["osascript", "-l", "JavaScript", "-e", `ObjC.import("CoreGraphics"); ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0)).js.map((each) => each.js).filter((each) => each.kCGWindowLayer.js === 0).map((each) => each.kCGWindowNumber.js + " " + each.kCGWindowOwnerName.js).join("\\n")`])
  .split("\n").filter((line) => line !== "").map((line) => ({ owner: line.slice(line.indexOf(" ") + 1), number: Number.parseInt(line, 10) }));
const noteLaunch = (): void => {
  const owners = windowOrder().map(({ owner }) => owner).join(", ");
  const ended = existsSync(lastEnd) ? `${Math.round((Date.now() - statSync(lastEnd).mtimeMs) / 1000)} s after a test app ended` : "with no earlier test app known";
  launch.before = `${ended}, ${frontApp()} in front, windows from front to back: ${owners || "none, or macOS didn't say"}`;
  launch.at = Date.now();
};
const aboutLaunch = (): string => launch.at === 0 ? "ArcMod not opened by this run yet" : `ArcMod was opened ${Math.round((Date.now() - launch.at) / 1000)} s ago, ${launch.before}`;
// What is in front, for a check that failed and for the start of a run: a failure can come from the window order alone.
export const inFront = async (): Promise<string> => {
  const order = windowOrder();
  const own = processId() === undefined ? [] : await windows();
  const modes = own.length === 0 ? "" : (await tell("get mode of every window")).replaceAll(/\s*[\r\n]+\s*/g, ", ");
  const shown = order.map(({ owner, number }) => { const mine = own.find((window) => window.number === number); return mine === undefined ? owner : `${owner} (${mine.class} ${number}${mine.key ? ", has the keyboard" : ""})`; });
  return `${frontApp()} in front; windows from front to back: ${shown.join(", ") || "none, or macOS didn't say"}; ArcMod's own, front first: ${modes || "none"}; ${aboutLaunch()}`;
};
// Another app with a window, for the checks that ArcMod stays behind it. The app that happens to be in front won't do: if
// it has no window, as Finder often doesn't, macOS puts a new app in front of it, and then nothing shows that ArcMod
// came forward by itself.
const otherApp = join(scratch, "Other App.app");
const frontApp = (): string => output(["lsappinfo", "info", "-only", "name", output(["lsappinfo", "front"])]).split('"')[3] ?? "no app";
export const toOtherApp = async (): Promise<void> => {
  if (!existsSync(otherApp)) {
    mkdirSync(join(otherApp, "Contents/MacOS"), { recursive: true });
    writeFileSync(join(otherApp, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>arcmod.live.other-app</string><key>CFBundleName</key><string>Other App</string><key>CFBundleExecutable</key><string>other-app</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
    const built = Bun.spawnSync(["clang", "-fobjc-arc", "-framework", "AppKit", join(import.meta.dir, "other-app.m"), "-o", join(otherApp, "Contents/MacOS/other-app")]);
    if (!built.success) throw new Error(`the other app didn't compile:\n${built.stderr.toString()}`);
  }
  output(["open", otherApp, "--args", String(process.pid)]);
  if (await waitFor(() => frontApp() === "Other App" ? true : undefined, 8) === undefined) throw new Error(`the other app didn't come to the front; ${frontApp()} is there (${aboutLaunch()})`);
};
// The same, after the person has used ArcMod. Until an app has been in front once, macOS doesn't let it come forward by
// itself in its first minute, and a check would pass for that reason.
export const fromArcModToOtherApp = async (): Promise<void> => {
  await toOtherApp();
  output(["open", app]);
  if (await waitFor(() => frontApp() === "Other App" ? undefined : true, 8) === undefined) throw new Error(`ArcMod didn't come to the front when it was opened (${aboutLaunch()})`);
  await toOtherApp();
};
export const cameForward = (): string | undefined => frontApp() === "Other App" ? undefined : `${frontApp()} came to the front (${aboutLaunch()})`;
// Something that the person does in ArcMod, which Arc brings to the front for it, before they go back to the other app.
export const asPerson = async (act: () => Promise<unknown>): Promise<void> => {
  await act();
  await waitFor(() => frontApp() === "Other App" ? undefined : true, 1.5);
  await Bun.sleep(400); // Arc may ask macOS twice
  await toOtherApp();
};
const otherAppRunning = (command: "pgrep" | "pkill"): boolean => output([command, "-f", join(otherApp, "Contents/MacOS/other-app")]) !== "";
// After the person had to do something in ArcMod. Does nothing in the checks without the other app.
export const backToOtherApp = async (): Promise<void> => { if (otherAppRunning("pgrep")) await toOtherApp(); };
export const stop = async (): Promise<void> => {
  otherAppRunning("pkill");
  const pid = processId();
  if (pid === undefined || !hasTurn()) return;
  process.kill(pid, "SIGKILL");
  await waitFor(() => processId() === undefined ? true : undefined, 8);
  noteEnd();
  await Bun.sleep(400);
};
// Whether the app ends by itself within a while, once something has told it to.
export const ends = async (): Promise<boolean> => await waitFor(() => processId() === undefined ? true : undefined, 12) === true;
// Quits the way a person does, so the app saves its state. Returns false if it's still running after a while.
export const quit = async (): Promise<boolean> => {
  await tell("quit");
  if (!await ends()) return false;
  noteEnd();
  return true;
};
// An earlier test app that is still exiting keeps the debugging port, and then the next one shows no pages.
const portOwner = (): string => output(["lsof", "-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"]).split("\n")[0] ?? "";
const freePort = async (): Promise<void> => {
  const pid = portOwner();
  if (pid === "") return;
  const command = output(["ps", "-o", "command=", "-p", pid]);
  if (!command.includes("ArcModValidation")) throw new Error(`port ${port} is used by ${command.slice(0, 120)}`);
  process.kill(Number(pid), "SIGKILL");
  if (await waitFor(() => portOwner() === "" ? true : undefined, 10) === undefined) throw new Error(`an earlier test app (${pid}) still holds port ${port}`);
};
// The tests' downloads never go to the person's own Downloads folder: 101 copies of test.zip had piled up in one by
// 2026-12-22, and after 100 Chromium stops numbering and asks where to save. Set through Arc's own setting, because
// Browser.setDownloadBehavior only lasts as long as its connection. A profile made later has to be set by its check.
export const keepDownloadsHere = async (): Promise<void> => {
  mkdirSync(downloads, { recursive: true });
  const profiles = (await probe({ do: "downloadsTo", path: downloads }))?.profiles;
  if (!Array.isArray(profiles) || profiles.length === 0) throw new Error("the test's download folder couldn't be set, so its downloads would go to your own");
};
const personalDownloads = join(homedir(), "Downloads");
// undefined: macOS doesn't let this process look.
export const inPersonalDownloads = (): ReadonlySet<string> | undefined => {
  try {
    return new Set(readdirSync(personalDownloads));
  } catch {
    return undefined;
  }
};
// Keeps the test app away from the servers of Arc's own services.
export const resolverRules = (): string => output(["/usr/libexec/PlistBuddy", "-c", "Print :ArcModHostResolverRules", join(app, "Contents/Info.plist")]);
const running: { pid: number | undefined } = { pid: undefined }; // the test app that start() last started
export const start = async (options: { readonly keepData?: boolean; readonly restore?: boolean; readonly args?: readonly string[]; readonly debuggingPort?: boolean; readonly keychain?: keyof typeof keychainAnswers; readonly settings?: Readonly<Record<string, boolean | string>>; readonly opening?: readonly string[]; readonly googleUpdates?: boolean } = {}, tries = 3): Promise<void> => {
  if (!existsSync(app)) throw new Error(`no test build at ${app}; make one with bun tools/build-mod.ts --validation`);
  if (!existsSync(probeLibrary)) buildProbe();
  await takeTurn();
  await stop();
  debugging.on = options.debuggingPort !== false;
  await freePort();
  if (options.keepData !== true) {
    rmSync(data, { recursive: true, force: true });
    rmSync(downloads, { recursive: true, force: true });
    output(["defaults", "delete", bundleId]);
    // Or macOS opens an earlier run's windows on a start with `restore`.
    const left = forgetWindows(bundleId);
    if (left.length > 0) console.log(`  (couldn't remove an earlier run's saved windows: ${left.join(", ")})`);
  }
  // Menu names differ between kinds of English.
  output(["defaults", "write", bundleId, "AppleLanguages", "-array", "en-US"]);
  for (const [key, value] of Object.entries(options.settings ?? {})) output(["defaults", "write", bundleId, key, ...(typeof value === "string" ? [value] : ["-bool", value ? "YES" : "NO"])]); // text: a property list
  // After a crash, macOS asks whether to reopen the windows, and that alert keeps the browser from starting. `restore`
  // is for a start after quit(), where the open tab has to come back as it does in the everyday app.
  output(["defaults", "write", bundleId, "ApplePersistenceIgnoreState", "-bool", options.restore === true ? "NO" : "YES"]);
  rmSync(appLog, { force: true });
  // `keychain`: the app takes its key from the Keychain in keychain.m, as the everyday app does from the real one. The
  // engine doesn't open the debugging port then, except for another data folder.
  // `googleUpdates`: leaves Chromium's own background downloads on, as in the everyday app; only for checking those.
  // `opening`: links or files that another app opens while the browser isn't running, so they start it. A Little Arc may
  // then be its only window.
  const opening = options.opening ?? [];
  noteLaunch();
  output(["open", "-g", "--stderr", appLog, "--env", `DYLD_INSERT_LIBRARIES=${[probeLibrary, ...(options.keychain === undefined ? [] : [keychainLibrary])].join(":")}`, "--env", `ARCMOD_PROBE=${scratch}`,
    ...(options.keychain === undefined ? [] : ["--env", `ARCMOD_LIVE_KEYCHAIN=${keychainAnswers[options.keychain]}`]), ...(opening.length === 0 ? [app] : ["-a", app, ...opening]), "--args", marked, "--use-mock-keychain",
    "--no-default-browser-check", "--disable-sync", ...(options.googleUpdates === true ? [] : ["--disable-background-networking"]), "--disable-backgrounding-occluded-windows", `--host-resolver-rules=${resolverRules()}`,
    ...(options.debuggingPort === false ? [] : ["--remote-debugging-address=127.0.0.1", `--remote-debugging-port=${port}`]), "--enable-unsafe-extension-debugging", "--enable-logging=stderr", ...(options.args ?? [])]);
  const opened = Date.now();
  const gone = (): boolean => Date.now() > opened + 3000 && processId() === undefined;
  // Without the port, as the everyday app runs: only a window to wait for, and the checks can't use the page protocol.
  if (options.debuggingPort === false) {
    const open = await waitFor<boolean>(async () => gone() ? false : (await windows()).some((window) => window.class === "Arc.BrowserWindow") ? true : undefined, 25);
    if (open !== true) throw new Error(open === false ? `the browser quit while it was starting${lastError()}` : "the test build didn't open a window");
    running.pid = processId();
    await Bun.sleep(1500);
    await probe({ do: "focus" });
    await keepDownloadsHere();
    return;
  }
  // A window restored with only pinned tabs has no loaded page yet, so this asks for the port, not for pages.
  const answers = async (): Promise<boolean> => await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) }).then((reply) => reply.ok, () => false);
  const ready = await waitFor<boolean>(async () => gone() ? false : (await windows()).some((window) => window.class === "Arc.BrowserWindow" || opening.length > 0 && window.class === "Arc.LittleBrowserWindow") && await answers() ? true : undefined, 25);
  if (ready === false) throw new Error(`the browser quit while it was starting${lastError()}`);
  // Right after an earlier test app was killed, the next one sometimes can't open the port. That says nothing about the
  // browser, so try again. No window while the port is open is a real failure.
  if (ready === undefined && tries > 1 && processId() !== undefined && portOwner() === "") return await start(options, tries - 1);
  if (ready === undefined) throw new Error(`the test build didn't open a window (${processId() === undefined ? "it isn't running" : `it has ${(await windows()).length} windows and ${(await targets()).length} pages`})`);
  running.pid = processId();
  await Bun.sleep(1500);
  await probe({ do: "focus" });
  await keepDownloadsHere();
};

// Whether macOS's log says that it lost what the last start() should open: it still had another app under that process ID.
export const lostByMacOS = async (): Promise<boolean> => {
  const text = `process == "appleeventsd" AND eventMessage BEGINSWITH "Attempted to hint an app for which we already have an app" AND eventMessage CONTAINS "pid=${running.pid} "`;
  return await waitFor(() => {
    const read = Bun.spawnSync(["/usr/bin/log", "show", "--last", "2m", "--style", "compact", "--predicate", text]);
    if (!read.success) throw new Error(`macOS's log can't be read: ${read.stderr.toString().trim().slice(0, 200)}`);
    return read.stdout.toString().includes("Attempted to hint") ? true : undefined;
  }, 5) === true;
};

// What ArcMod logged since the last start.
export const appSaid = (what: RegExp): RegExpExecArray | undefined => (existsSync(appLog) ? what.exec(readFileSync(appLog, "utf8")) : null) ?? undefined;

// Arc's feature flags for the next start, as `name=value|name=value`. Only while the app isn't running.
export const overrideFlags = (flags: string): void => { output(["defaults", "write", bundleId, "transientFeatureFlagOverrides", flags]); };

// Arc's own scripting commands, such as "tell front window to make new tab".
export const tell = async (text: string): Promise<string> => {
  const reply = await probe({ do: "script", source: `tell application id "${bundleId}" to ${text}` }, 8);
  return typeof reply?.value === "string" ? reply.value : "";
};
const tags = { next: 0 };
// Opens a page in a new tab and waits until that tab is the one on screen.
export const openTab = async (url: string): Promise<Page & { readonly target: Target }> => {
  const tag = `t${tags.next += 1}`;
  await tell(`tell front window to make new tab with properties {URL:"${url}${url.includes("?") ? "&" : "?"}${tag}"}`);
  const opened = await waitFor(async () => {
    const target = (await targets()).find((candidate) => candidate.url.endsWith(tag));
    if (target === undefined) return undefined;
    const page = await attach(target.webSocketDebuggerUrl);
    if (await page.evaluate("document.visibilityState + document.readyState") === "visiblecomplete") return { ...page, target };
    page.close();
    return undefined;
  }, 12);
  if (opened === undefined) throw new Error(`the tab for ${url} never came on screen`);
  await Bun.sleep(250);
  return opened;
};
export const closeTab = async (target: Target): Promise<void> => { await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`, { signal: AbortSignal.timeout(6000) }).catch(() => undefined); };

// Chromium's own words. Optimized engines leave them out, so use an ordinary build to read them.
const lastError = (): string => {
  const line = existsSync(appLog) ? readFileSync(appLog, "utf8").split("\n").findLast((text) => /:FATAL:|[Cc]heck failed|NOTREACHED|Fatal error:/.test(text)) : undefined;
  return line === undefined ? "" : `: ${line.slice(0, 220)}`;
};
// Runs one step and says whether the browser survived it. `check` looks at the result and returns what is wrong, if anything.
// Every check also fails if it leaves a page on screen that no window owns.
export const watch = async (name: string, step: () => Promise<string | undefined>): Promise<Result> => {
  const reports = reportCount();
  const wrong = await step().catch((error: unknown) => `the check itself failed: ${error instanceof Error ? error.message : String(error)}`);
  await Bun.sleep(300);
  // Also if it was gone before the step, as after a launch that failed. A step may start it again itself.
  const alive = (): boolean => running.pid !== undefined && processId() === running.pid;
  const quitted: Result = { name, outcome: "crash", detail: `the browser quit${lastError()}${wrong === undefined ? "" : `; ${wrong}`}` };
  if (!alive()) return quitted;
  if (await probe({ do: "windows" }, 8) === undefined) return alive() ? { name, outcome: "stuck", detail: "the app stopped answering" } : quitted;
  if (reportCount() > reports) return { name, outcome: "report", detail: `kept running, but Chromium reported an error${lastError()}${wrong === undefined ? "" : `; ${wrong}`}` };
  const problem = wrong ?? await lasting();
  if (problem !== undefined) console.log(`  (when this failed: ${await inFront()})`);
  return problem === undefined ? { name, outcome: "pass", detail: "" } : { name, outcome: "wrong", detail: problem };
};

// How many pixels of the window have this color; enough to see a sidebar icon.
export const pixels = async (color: string): Promise<number> => Number((await probe({ do: "count", color }))?.pixels ?? 0);

// The sidebar's containers hold [id, item, id, item…]. Moves the folder's tabs up to the space, and one to the favorites.
const spreadTabs = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    const items = value.filter((item) => isRecord(item) && isRecord(item.data) && Array.isArray(item.childrenIds)).filter(isRecord);
    const has = (kind: string) => (item: Record<string, unknown>): boolean => isRecord(item.data) && kind in item.data;
    const folder = items.find(has("list"));
    const favorites = items.find((item) => JSON.stringify(item.data).includes('"topApps"'));
    if (folder === undefined || favorites === undefined || !Array.isArray(folder.childrenIds)) return value.map(spreadTabs);
    const tabs = folder.childrenIds.filter((id: unknown) => items.some((item) => item.id === id && has("tab")(item)));
    const favorite: unknown = tabs[tabs.length - 1];
    const others = folder.childrenIds.filter((id: unknown) => id !== favorite);
    return value.filter((entry) => entry !== folder && entry !== folder.id).map((entry: unknown) => !isRecord(entry) ? entry
      : entry.id === folder.parentID ? { ...entry, childrenIds: others }
      : entry === favorites ? { ...entry, childrenIds: [favorite] }
      : entry.id === favorite ? { ...entry, parentID: favorites.id }
      : entry.parentID === folder.id ? { ...entry, parentID: folder.parentID } : entry);
  }
  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, spreadTabs(inner)])) : value;
};

// Makes every pinned tab of the test profile open this address, then starts again with it.
// `spread` also takes the tabs out of their folder, and makes one of them a favorite, so all of their icons show.
export const pinEverywhere = async (url: string, options: { readonly spread?: boolean; readonly restore?: boolean } = {}): Promise<void> => {
  await start();
  await quit();
  const file = join(data, "StorableSidebar.json");
  const change = (value: unknown): unknown => Array.isArray(value) ? value.map(change)
    : isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, key === "savedURL" ? url : change(inner)])) : value;
  const sidebar: unknown = change(JSON.parse(readFileSync(file, "utf8")));
  writeFileSync(file, JSON.stringify(options.spread === true ? spreadTabs(sidebar) : sidebar));
  await start({ keepData: true, restore: options.restore === true });
};
// Gives the test profile one favorite, one pinned tab and one pinned tab in a folder with these addresses, then starts
// again with it. Its other tabs all open `others`.
export const placeTabs = async (places: { readonly favorite: string; readonly pinned: string; readonly folder: string; readonly others: string }): Promise<void> => {
  await start();
  await quit();
  const file = join(data, "StorableSidebar.json");
  const space = "thebrowser.company.defaultPersonalSpacePinnedContainerID";
  const addresses: Readonly<Record<string, string>> = { arcResources: places.favorite, importLoginsAndBookmarks: places.pinned, arcMaxTutorial: places.folder };
  const change = (value: unknown, favorites: unknown, address: string): unknown => {
    if (Array.isArray(value)) {
      const found = value.filter(isRecord).find((item) => "childrenIds" in item && JSON.stringify(item.data).includes('"topApps"'))?.id ?? favorites;
      return value.map((item) => change(item, found, address));
    }
    if (!isRecord(value)) return value;
    const { id, childrenIds: children } = value;
    const own = typeof id === "string" && "data" in value ? addresses[id] ?? places.others : address;
    const inner = Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, key === "savedURL" ? own : change(entry, favorites, own)]));
    const parent = id === "arcResources" ? favorites : id === "importLoginsAndBookmarks" ? space : undefined;
    const moved = parent === undefined ? inner : { ...inner, parentID: parent };
    if (!Array.isArray(children)) return moved;
    const stay = children.filter((child) => child !== "arcResources" && child !== "importLoginsAndBookmarks");
    return { ...moved, childrenIds: id === favorites ? ["arcResources", ...stay] : id === space ? ["importLoginsAndBookmarks", ...stay] : stay };
  };
  writeFileSync(file, JSON.stringify(change(JSON.parse(readFileSync(file, "utf8")), undefined, places.others)));
  await start({ keepData: true });
};
// Moves every space of the test profile to this Chromium profile, then starts again with it.
export const useProfile = async (name: string): Promise<void> => {
  await quit();
  const file = join(data, "StorableSidebar.json");
  const profile = { custom: { _0: { machineID: output(["defaults", "read", bundleId, "machineID"]), directoryBasename: name } } };
  const isDefault = (value: unknown): boolean => isRecord(value) && value.default === true;
  const change = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(change);
    if (!isRecord(value)) return value;
    // The favorites belong to a profile, too: their container, and the list of those.
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, key === "profile" && isDefault(inner) ? profile
      : key === "topApps" && isRecord(inner) && isDefault(inner._0) ? { ...inner, _0: profile }
      : key === "topAppsContainerIDs" && Array.isArray(inner) ? inner.map((entry: unknown) => isDefault(entry) ? profile : entry) : change(inner)]));
  };
  writeFileSync(file, JSON.stringify(change(JSON.parse(readFileSync(file, "utf8")))));
  // As if the profile had a window at the last quit. "restarts" checks a start without one.
  const stateFile = join(userData, "Local State");
  const state: unknown = JSON.parse(readFileSync(stateFile, "utf8"));
  if (isRecord(state) && isRecord(state.profile)) writeFileSync(stateFile, JSON.stringify({ ...state, profile: { ...state.profile, last_active_profiles: ["Default", name] } }));
  await start({ keepData: true });
};
// Gives a fresh test profile a second, empty space with this name, then starts again with it.
export const addEmptySpace = async (title: string): Promise<void> => {
  await start();
  await quit();
  addSpaceOfSameProfile(title);
  await start({ keepData: true });
};
// Only while the app isn't running.
export const addSpaceOfSameProfile = (title: string): void => {
  const file = join(data, "StorableSidebar.json");
  const [space, pinned, unpinned] = ["LIVE-TEST-SPACE", "LIVE-TEST-PINNED", "LIVE-TEST-UNPINNED"] as const;
  const container = (id: string): Record<string, unknown> => ({ id, parentID: null, childrenIds: [], title: null, isUnread: false, createdAt: 0, data: { itemContainer: { containerType: { spaceItems: { _0: space } } } } });
  const change = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(change);
    if (!isRecord(value)) return value;
    const { spaces, items } = value;
    // Incognito windows have a space of their own, without pinned tabs.
    if (!Array.isArray(spaces) || !Array.isArray(items) || !JSON.stringify(spaces).includes('"pinned"')) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, change(inner)]));
    const added = { id: space, title, containerIDs: ["pinned", pinned, "unpinned", unpinned], newContainerIDs: [{ pinned: {} }, pinned, { unpinned: { _0: { shared: {} } } }, unpinned], profile: { default: true }, customInfo: {} };
    return { ...value, spaces: [...(spaces as readonly unknown[]), space, added], items: [...(items as readonly unknown[]), pinned, container(pinned), unpinned, container(unpinned)] };
  };
  writeFileSync(file, JSON.stringify(change(JSON.parse(readFileSync(file, "utf8")))));
};
// Puts this many copies of a tab beside it in the sidebar's file, each with an address of its own: `at=<mark>&` becomes `at=many0&` and so on.
// Only while the app isn't running.
export const addCopies = (mark: string, count: number): void => {
  const file = join(userData, "..", "StorableSidebar.json");
  const added = { times: 0 };
  const change = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(change);
    if (!isRecord(value)) return value;
    const items = Array.isArray(value.items) ? value.items : [];
    const model = items.find((item) => isRecord(item) && JSON.stringify(item).includes(`at=${mark}&`));
    if (!isRecord(model)) return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, change(child)]));
    added.times += 1;
    const copies = Array.from({ length: count }, (_, index) => ({ ...JSON.parse(JSON.stringify(model).replaceAll(`at=${mark}&`, `at=many${index}&`)), id: crypto.randomUUID().toUpperCase() }));
    const parents = items.map((item) => isRecord(item) && item.id === model.parentID && Array.isArray(item.childrenIds) ? { ...item, childrenIds: [...item.childrenIds, ...copies.map(({ id }) => id)] } : item);
    return { ...value, items: [...parents, ...copies.flatMap((copy) => [copy.id, copy])] };
  };
  const changed = JSON.stringify(change(JSON.parse(readFileSync(file, "utf8"))));
  if (added.times === 0) throw new Error(`the sidebar's file has no tab with at=${mark}&`);
  writeFileSync(file, changed);
};
// Adds a Space called "Work" that uses this Chromium profile, as Arc saves one. Only while the app isn't running.
export const addSpace = (profileName: string): void => {
  const file = join(data, "StorableSidebar.json");
  const profile = { custom: { _0: { machineID: output(["defaults", "read", bundleId, "machineID"]), directoryBasename: profileName } } };
  const [space, pinned, unpinned, favorites] = [1, 2, 3, 4].map(() => crypto.randomUUID().toUpperCase());
  const container = (id: string | undefined, containerType: Json): readonly Json[] => [id ?? "", { id: id ?? "", childrenIds: [], data: { itemContainer: { containerType } }, isUnread: false, createdAt: 0, parentID: null, title: null, originatingDevice: crypto.randomUUID().toUpperCase() }];
  const own = {
    id: space, title: "Work", profile, customInfo: { iconType: { icon: "planet" } }, containerIDs: ["unpinned", unpinned, "pinned", pinned],
    newContainerIDs: [{ pinned: {} }, pinned, { unpinned: { _0: { shared: {} } } }, unpinned],
  };
  const change = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(change);
    if (!isRecord(value)) return value;
    const { items, spaces, topAppsContainerIDs: tops } = value;
    if (!Array.isArray(items) || !Array.isArray(spaces) || !Array.isArray(tops)) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, change(inner)]));
    return {
      ...value, spaces: [...spaces, space, own], topAppsContainerIDs: [...tops, profile, favorites],
      items: [...items, ...[pinned, unpinned].flatMap((id) => container(id, { spaceItems: { _0: space ?? "" } })), ...container(favorites, { topApps: { _0: profile } })],
    };
  };
  const sidebar: unknown = JSON.parse(readFileSync(file, "utf8"));
  // Only what this Mac shows; the rest of the file is for Arc's sync.
  writeFileSync(file, JSON.stringify(isRecord(sidebar) ? { ...sidebar, sidebar: change(sidebar.sidebar) } : sidebar));
};
// Opens addresses or files, all at once, the way another app does, which Arc shows in a Little Arc window.
// By path: a Mac that keeps other copies of the test build (same bundle id) may hand the link to one of those.
export const openFromOutside = (...what: readonly string[]): void => { output(["open", "-g", "-a", app, ...what]); };

export const cleanUp = async (): Promise<void> => {
  await stop();
  rmSync(scratch, { recursive: true, force: true });
};
export const appChanges = (): string => output(["/usr/libexec/PlistBuddy", "-c", "Print :ArcModAppChanges", join(app, "Contents/Info.plist")]);
export const engineId = (): string => output(["dwarfdump", "--uuid", "--arch", "arm64", join(app, "Contents/Frameworks/ArcCore.framework/Versions/A/ArcCore")]).split(/\s+/)[1] ?? "unknown";
export const arcsOwnEngine = "4C4C4499-5555-3144-A13D-AE6919D09C85"; // Arc 1.168.0
