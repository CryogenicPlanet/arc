// The update of the downloaded app and the one-line install, with the real script, disk image and signature check. In the
// script's PATH, `curl` sends GitHub's addresses to the stand-in, and `osascript` writes its alert to a file. The app itself
// asks the real GitHub which release is the newest, so the disk image gets that version.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { latestRelease } from "../update";
import { app, codeOf, comes, complete, copy, describe, end, environment, exitOf, folder, forget, inside, install, installed, kept, must, nowhere, output, processes, remove, runLogged, stillRunning, succeeds, version, waitFor, windows, type Lab, type Mode, type Run } from "./lab";

// Not the validation build's: there ArcMod doesn't check for updates.
const id = "company.thebrowser.Browser.mod.updatetest";
const [bin, home, temporary, press, alerts] = [inside("bin"), inside("home"), inside("tmp"), inside("press"), inside("alerts")];
const old = "old-installer", next = "new-installer", image = inside("served", "ArcMod-arm64.dmg");
const longAgo = "v0.0.1";

// As the downloaded app is: no checkout to update from, and a version of its own.
const make = (from: string, to: string, stamp: string): void => {
  copy(from, to);
  // Finder's icon, which an app that was opened has.
  remove(join(to, "Icon\r"));
  succeeds(["/usr/bin/xattr", "-d", "com.apple.FinderInfo", to]);
  const info = join(to, "Contents/Info.plist");
  must(["plutil", "-replace", "CFBundleIdentifier", "-string", id, info]);
  succeeds(["plutil", "-remove", "ArcModRepository", info]);
  must(["plutil", "-replace", "ArcModVersion", "-string", stamp, info]);
  must(["codesign", "--force", "--sign", "-", to]);
  must(["codesign", "--verify", "--deep", "--strict", to]);
};
const imageVersion = (): string => readFileSync(inside("served", "version"), "utf8");

export const diskImage = async ({ plan, report }: Lab): Promise<void> => {
  report.note("the apps and the disk image");
  const newest = (await latestRelease())?.tag;
  if (newest === undefined) throw new Error("GitHub has no release");
  make(kept(plan.from), kept(old), longAgo);
  make(kept(plan.next), kept(next), longAgo);
  const contents = inside("image");
  remove(contents);
  mkdirSync(inside("served"), { recursive: true });
  make(kept(plan.next), join(contents, "ArcMod.app"), newest);
  must(["hdiutil", "create", "-volname", "ArcMod", "-srcfolder", contents, "-ov", "-format", "ULMO", image]);
  // macOS sometimes keeps the image it just made attached, which would look like something the updaters left behind.
  const attached = output(["hdiutil", "info"]).split("image-path").find((one) => one.includes(image))?.match(/^\/dev\/disk\d+/m)?.[0];
  if (attached !== undefined) must(["hdiutil", "detach", "-force", attached]);
  writeFileSync(`${image}.sha256`, `${must(["shasum", "-a", "256", image]).split(" ")[0]}  ArcMod-arm64.dmg\n`);
  writeFileSync(inside("served", "version"), newest);
  remove(contents);
  report.check("they're made", existsSync(image), `installed: ${describe(kept(old))} and ${describe(kept(next))}; image: ${newest}`);
};

const prepare = (github: string): Readonly<Record<string, string>> => {
  [bin, temporary, join(home, ".Trash"), press].forEach((path) => { mkdirSync(path, { recursive: true }); });
  const program = (name: string, body: string): void => { writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  program("curl", 'args=(); for one in "$@"; do args+=("${one/https:\\/\\/github.com/$REHEARSAL_GITHUB/github.com}"); done; exec /usr/bin/curl "${args[@]}"');
  program("osascript", `cat > /dev/null; printf '%s\\n' "$2" >> "${alerts}"`);
  remove(alerts);
  return { ...environment, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: `${temporary}/`, HOME: home, REHEARSAL_GITHUB: github };
};
const alert = (): string => existsSync(alerts) ? readFileSync(alerts, "utf8").trim() : "";
const leftBehind = (): readonly string[] => [
  ...readdirSync(installed).filter((name) => name !== "ArcMod.app").map((name) => `installed/${name}`),
  ...readdirSync(temporary).filter((name) => /^tmp\.|arcmod-update\.owner/.test(name)).map((name) => `tmp/${name}`),
  ...output(["hdiutil", "info"]).split("\n").filter((line) => line.includes(folder)).map((line) => `still mounted: ${line.trim()}`),
  ...stillRunning((command) => command.includes("arcmod-install.sh") || (command.includes(folder) && /curl |ditto /.test(command))),
];

type Failure = { readonly name: string; readonly mode: Mode; readonly offline?: true; readonly stop?: { readonly signal: NodeJS.Signals; readonly at: "download" | "copy" | "ready" } };
const everyInstaller: readonly Failure[] = [{ name: "no network", mode: "ok", offline: true }, { name: "the image isn't there", mode: "not found" }, { name: "a damaged download", mode: "damaged" }, { name: "the download breaks off", mode: "cut" }];
const newInstaller: readonly Failure[] = [
  { name: "the download stalls", mode: "stall" },
  { name: "Cancel during the download", mode: "stall", stop: { signal: "SIGTERM", at: "download" } },
  { name: "Cancel while it copies", mode: "ok", stop: { signal: "SIGTERM", at: "copy" } },
  { name: "Cancel while it waits for ArcMod to quit", mode: "ok", stop: { signal: "SIGTERM", at: "ready" } },
  { name: "Terminal closed while it copies", mode: "ok", stop: { signal: "SIGHUP", at: "copy" } },
];
// The app isn't started: a sleeping process stands in for it.
export const failedDownloads = async ({ github, report }: Lab): Promise<void> => {
  for (const which of [old, next]) {
    const base = prepare(github.url);
    install(which);
    const code = codeOf();
    for (const one of [...everyInstaller, ...(which === next ? newInstaller : [])]) {
      report.note(`${which}: ${one.name}`);
      github.set("v0.0.0", one.mode);
      remove(alerts);
      const standIn = Bun.spawn(["sleep", "300"]);
      const run = runLogged(`${which} ${one.name}`, ["/bin/bash", join(app, "Contents/Resources/arcmod-install.sh")], { cwd: folder,
        env: { ...base, ARCMOD_UPDATE_PID: String(standIn.pid), ARCMOD_TAG: imageVersion(), ARCMOD_APP: app, ...(one.offline ? { REHEARSAL_GITHUB: nowhere } : {}) } });
      if (one.stop !== undefined) {
        const { at, signal } = one.stop;
        const reached = await comes(() => at === "download" ? github.downloading() : at === "ready" ? run.text().includes("ARCMOD-UPDATE-READY") : readdirSync(installed).some((name) => name.startsWith(".ArcMod-update")), 60);
        await Bun.sleep(at === "copy" ? 150 : 1000);
        run.child.kill(signal);
        report.check("it reached that moment", reached);
      }
      const ended = await exitOf(run.child, 90);
      if (ended === "never") run.child.kill("SIGKILL");
      standIn.kill();
      await Bun.sleep(300);
      report.show(run, 2);
      report.check(one.stop === undefined ? "it ends and tells the person" : "it ends without an alert", ended !== 0 && ended !== "never" && (alert() === "") === (one.stop !== undefined), `exit ${ended}, alert "${alert()}"`);
      report.check("the app is as it was", codeOf() === code && complete());
      report.nothingLeft(leftBehind());
    }
  }
};

// Asks what tools/update-rehearsal/press.m offers: "look", "menu <title>", "button <title>" or "queue".
const ask = async (question: string): Promise<string> => {
  remove(join(press, "out"));
  writeFileSync(join(press, "in.new"), question);
  must(["mv", join(press, "in.new"), join(press, "in")]);
  return await waitFor(() => existsSync(join(press, "out")) ? readFileSync(join(press, "out"), "utf8") : undefined, 8) ?? "no answer";
};
const shows = (text: RegExp, seconds = 20): Promise<boolean> => comes(async () => text.test(await ask("look")), seconds);
const launch = async (base: Readonly<Record<string, string>>): Promise<boolean> => {
  ["in", "out"].forEach((name) => { remove(join(press, name)); });
  const own = { DYLD_INSERT_LIBRARIES: inside("press.dylib"), REHEARSAL_PRESS: press, PATH: base["PATH"] ?? "", REHEARSAL_GITHUB: base["REHEARSAL_GITHUB"] ?? "", TMPDIR: `${temporary}/`, HOME: homedir() };
  must(["open", "-g", ...Object.entries(own).flatMap(([name, value]) => ["--env", `${name}=${value}`]), app]);
  return await comes(() => windows() > 0, 40);
};
// Without a connection the app offers nothing, which looks like a broken updater (seen on 2026-12-24).
const reachesGitHub = async (): Promise<void> => {
  if (await latestRelease().catch(() => undefined) === undefined) throw new Error("not tested: the app asks the real GitHub for the newest release, and this Mac can't reach it");
};
const question = /Update ArcMod to v[\d.]+\?/;
const offered = async (): Promise<boolean> => {
  // The item is called "Update to …" once it knows of a newer release.
  if ((await ask("menu Check for Updates…")).startsWith("missing")) await ask("menu Update to");
  return await shows(question);
};

// The replaced app went to the real Trash, since the app has to run with the real home folder.
const emptyTrash = (): void => {
  const trash = join(homedir(), ".Trash");
  // Without permission to look into the Trash, it stays there.
  if (!succeeds(["ls", trash])) return;
  readdirSync(trash).filter((name) => /^ArcMod [\d-]+ [\d.]+\.app$/.test(name)).map((name) => join(trash, name))
    .filter((path) => output(["plutil", "-extract", "CFBundleIdentifier", "raw", join(path, "Contents/Info.plist")]) === id).forEach(remove);
};

const updateButton = async ({ github, report }: Lab, which: typeof old | typeof next): Promise<void> => {
  report.note(`${which}: Update in ArcMod's menu`);
  await reachesGitHub();
  await end();
  forget(id);
  const base = prepare(github.url);
  install(which);
  const code = codeOf();
  report.check("it opens", await launch(base), describe());
  await Bun.sleep(4000);
  const before = processes();
  if (which === next) for (const mode of ["stall", "damaged"] as const) {
    github.set("v0.0.0", mode);
    report.check("it offers the update", await offered());
    await ask("button Update");
    if (mode === "stall") {
      report.check("it shows the download", await shows(/Downloading/) && await comes(() => github.downloading(), 10));
      await ask("button Cancel");
    }
    const closed = await comes(async () => !/Updating ArcMod/.test(await ask("look")), 20);
    await Bun.sleep(1000);
    report.check(`${mode === "stall" ? "after Cancel" : "after a damaged download"} its window is gone, and the app is the same and still open`, closed && codeOf() === code && processes()[0] === before[0], `alert "${alert()}"`);
    report.nothingLeft(leftBehind());
  }
  github.set("v0.0.0");
  report.check("it offers the update", await offered());
  await ask("button Update");
  const reopened = await comes(() => { const [now] = processes(); return now !== undefined && now !== before[0]; }, 120) && await comes(() => windows() > 0, 40);
  report.check("it closed, was replaced and opened again", reopened && version() === imageVersion() && complete(), describe());
  await Bun.sleep(3000);
  report.check("it stays open", processes().length === 1);
  report.nothingLeft(leftBehind());
  await end();
  emptyTrash();
};
export const oldButton = (lab: Lab): Promise<void> => updateButton(lab, old);
export const newButton = (lab: Lab): Promise<void> => updateButton(lab, next);

export const oneLine = async ({ github, report }: Lab): Promise<void> => {
  // /Applications can't be written to in here, so the script installs into the home folder, which is the rehearsal's own.
  const applications = join(home, "Applications"), target = join(applications, "ArcMod.app"), base = prepare(github.url);
  const command = ["/usr/bin/sandbox-exec", "-p", '(version 1)(allow default)(deny file-write* (subpath "/Applications"))', "/bin/bash", "-c", `cat "${join(kept(next), "Contents/Resources/arcmod-install.sh")}" | bash`];
  const opened = (): readonly number[] => output(["ps", "-axo", "pid=,command="]).split("\n").map((line) => line.trim())
    .filter((line) => line.replace(/^\d+\s+/, "").startsWith(`${target}/Contents/MacOS/Arc`)).map((line) => Number.parseInt(line, 10));
  const start = async (name: string): Promise<{ readonly run: Run; readonly code: number | "never" }> => {
    const run = runLogged(name, command, { cwd: folder, env: base }), code = await exitOf(run.child, 120);
    report.show(run, 3);
    return { run, code };
  };
  remove(applications);
  forget(id);
  github.set("v0.0.0");
  for (const name of ["the one-line install", "the one-line install over an ArcMod that's there"]) {
    report.note(name);
    const { code } = await start(name), up = await comes(() => opened().length > 0, 30);
    await Bun.sleep(5000);
    report.check("it's installed and open", code === 0 && up && opened().length > 0 && complete(target), `exit ${code}, ${describe(target)}`);
    report.check("only the app is there", readdirSync(applications).join() === "ArcMod.app", readdirSync(applications).join());
    const refused = await start("while open");
    report.check("it refuses while ArcMod is open", refused.code === 1 && refused.run.text().includes("Quit ArcMod first"));
    opened().forEach((pid) => { process.kill(pid, "SIGKILL"); });
    await Bun.sleep(1500);
  }
  report.check("the replaced one is in the Trash", readdirSync(join(home, ".Trash")).length > 0);
};

// The question before an update and the answer to a check. Test builds don't check, so the live tests can't reach them.
export const questions = async ({ github, report }: Lab): Promise<void> => {
  for (const [stamp, wanted] of [[longAgo, question], ["v99.0.0", /ArcMod is up to date/]] as const) {
    report.note(`Check for Updates…, installed as ${stamp}`);
    await reachesGitHub();
    await end();
    forget(id);
    const base = prepare(github.url);
    make(kept(next), app, stamp);
    report.check("it opens", await launch(base), describe());
    await Bun.sleep(4000);
    await ask("menu Check for Updates…");
    report.check("the answer comes", await shows(wanted));
    const runs = async (): Promise<number> => Number((await ask("queue")).split("\n")[0]);
    const first = await runs();
    await Bun.sleep(1000);
    report.check("the main queue, and with it Arc's page titles, goes on behind it", await runs() > first);
    report.check("it's still open", wanted.test(await ask("look")));
    must(["osascript", "-e", `ignoring application responses`, "-e", `tell application "${app}" to quit`, "-e", "end ignoring"]);
    report.check("ArcMod quits while it's open", await comes(() => processes().length === 0, 12));
    await end();
  }
};
