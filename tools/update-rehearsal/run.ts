#!/usr/bin/env bun
// Runs both updaters from start to finish, with a stand-in for GitHub: from the newest release to this commit, and from
// this commit to a release after it. Also failed, cancelled and stopped at bad moments.
//   bun tools/update-rehearsal/run.ts                    everything, about 20 minutes
//   bun tools/update-rehearsal/run.ts setup [--engine <ArcCore.framework>] [--old-engine <ArcCore.framework>]
//   bun tools/update-rehearsal/run.ts <part>…            some of it, after setup
// The releases, the checkout and the apps are its own, in build/update-rehearsal. Its apps use the data folder of the
// validation build, which it empties. It needs the pinned engines on GitHub, or compiled ones with the flags above.
// Once every part has passed, it writes resources/update-rehearsal.json, which tools/build-dmg.ts asks for.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { flagValue } from "../build-paths";
import { diskImage, failedDownloads, newButton, oldButton, oneLine, questions } from "./download";
import { failures } from "./failures";
import { end, inside, readPlan, root, startGitHub, startReport, type Lab } from "./lab";
import { record, updaterChanges } from "./passed";
import { buildFirst, setUp } from "./setup";
import { brokenApp, cancelled, fromNewestRelease, fromThisCommit, noAppInPlace, ownCommits, stoppedWhileReplacing, terminalClosed } from "./source";

// In this order: the first ones make the apps that the later ones start from.
const parts: Readonly<Record<string, (lab: Lab) => Promise<void>>> = {
  "from-newest-release": fromNewestRelease, "from-this-commit": fromThisCommit, "own-commits": ownCommits, "cancelled": cancelled, "terminal-closed": terminalClosed,
  "stopped-while-replacing": stoppedWhileReplacing, "no-app-in-place": noAppInPlace, "broken-app": brokenApp, "failures": failures,
  "disk-image": diskImage, "failed-downloads": failedDownloads, "old-button": oldButton, "new-button": newButton, "one-line": oneLine, "questions": questions,
};

const passedFile = inside("passed.json");
const passed = (): readonly string[] => {
  const value: unknown = existsSync(passedFile) ? JSON.parse(readFileSync(passedFile, "utf8")) : [];
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];
};
const save = (names: readonly string[]): void => { writeFileSync(passedFile, JSON.stringify(names)); };

const runPart = async (name: string, part: (lab: Lab) => Promise<void>): Promise<boolean> => {
  const plan = readPlan();
  if (plan === undefined) throw new Error("run setup first");
  if (plan.updater !== updaterChanges(root)) throw new Error("an updater changed since setup; commit it and run setup again");
  console.log(`\n# ${name}`);
  const lab: Lab = { plan, github: startGitHub(plan), report: startReport() };
  // The other parts still run when something here can't go on.
  await part(lab).catch((error: unknown) => { lab.report.check("it got to the end", false, error instanceof Error ? error.message : String(error)); });
  await end();
  lab.github.stop();
  const good = lab.report.wrong() === 0;
  save([...passed().filter((other) => other !== name), ...(good ? [name] : [])]);
  return good;
};

const args = process.argv.slice(2), flags = ["--engine", "--old-engine"];
const named = args.filter((arg, index) => !flags.includes(arg) && !flags.includes(args[index - 1] ?? ""));
const unknown = named.filter((name) => name !== "setup" && parts[name] === undefined);
if (unknown.length > 0) {
  console.error(`no such part: ${unknown.join(", ")}\nparts: setup, ${Object.keys(parts).join(", ")}`);
  process.exit(1);
}
// Only looks whether someone else is using the test app. It can't keep the turn: the updaters open the app with
// tools/run-mod.sh, which looks as well and would find it taken.
const free = (): void => { if (!Bun.spawnSync([process.execPath, join(root, "tools/live/turn.ts")], { stdout: "inherit", stderr: "inherit" }).success) process.exit(1); };
free();
if (named.length === 0 || named.includes("setup")) {
  const [next, old] = flags.map((flag) => flagValue(args, flag));
  const plan = await setUp({ ...(next === undefined ? {} : { next: resolve(next) }), ...(old === undefined ? {} : { old: resolve(old) }) });
  if (!await buildFirst(plan)) process.exit(1);
  writeFileSync(inside("plan.json"), JSON.stringify(plan));
}
const wrong: string[] = [];
for (const [name, part] of Object.entries(parts)) if (named.length === 0 || named.includes(name)) {
  free();
  if (!await runPart(name, part)) wrong.push(name);
}
const missing = Object.keys(parts).filter((name) => !passed().includes(name));
if (wrong.length > 0) console.log(`\nwrong: ${wrong.join(", ")}`);
if (missing.length > 0) console.log(`\nnot passed yet: ${missing.join(", ")}`);
else {
  const plan = readPlan();
  writeFileSync(join(root, record), `${JSON.stringify({ updater: updaterChanges(root), from: plan?.from }, null, 2)}\n`);
  console.log(`\neverything passed; recorded in ${record}`);
}
process.exit(wrong.length > 0 ? 1 : 0);
