// The update from source, with the real build: finished, cancelled halfway, and stopped while the app is replaced.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { app, buildId, checkout, codeOf, comes, complete, copy, describe, end, engine, exitOf, forget, install, installed, isAt, kept, leftovers, must, open, opensAndQuits, ownWork, plist, processes, quit, remove, signalAll, source, sourceState, staged, update, version, windows, type Lab, type Run } from "./lab";

const fromMenu = ["--quit-arcmod", "--relaunch"];
const seconds = (since: number): string => `${((Date.now() - since) / 1000).toFixed(0)} s`;
const begin = async (): Promise<void> => { await end(); forget(buildId); };

const finishes = async ({ report }: Lab, run: Run, before: readonly number[], to: string): Promise<void> => {
  const began = Date.now(), code = await exitOf(run.child, 200);
  if (code === "never") signalAll(run, "SIGKILL");
  console.log(`       exit ${code} after ${seconds(began)}`);
  report.show(run);
  const back = await comes(() => windows() > 0, 40), [now] = processes();
  report.check(`the app is ${to} and complete`, code === 0 && version() === to && complete(), describe());
  report.check("it opened again with a window", back && processes().length === 1 && now !== undefined && !before.includes(now));
  report.nothingLeft(leftovers());
};

// From one release to the one after it, from ArcMod's menu while it's open. The first try gets a damaged engine.
const toNext = async (lab: Lab, from: string, to: string, on: "master" | "tag"): Promise<void> => {
  const { github, report } = lab;
  report.note(`${from} updates to ${to} from ArcMod's menu; the first try gets a damaged engine`);
  await begin();
  install(from);
  checkout(from, on);
  remove(join(source, "build/engines"));
  report.check("it opens", await open(), describe());
  const before = processes(), code = codeOf();
  github.set(to, "damaged");
  const damaged = update(`${to} damaged`, github.url, fromMenu);
  await exitOf(damaged.child, 200);
  report.show(damaged, 2);
  report.check("after the failed try the old app is the same and still open", codeOf() === code && processes()[0] === before[0]);
  report.nothingLeft(leftovers());
  github.set(to);
  await finishes(lab, update(to, github.url, fromMenu), before, to);
  report.check("the source is the release", isAt(to));
  report.check("the next update starts from this checkout", plist("ArcModRepository") === source, plist("ArcModRepository"));
  await quit();
  copy(app, kept(to));
  // The release after this commit always has this commit's engine.
  if (to === lab.plan.next && engine() === engine(kept(from))) console.log(`       ${from} and ${to} have the same engine, so nothing here shows that an update replaces it; setup --engine <another ArcCore.framework> does`);
  await opensAndQuits(lab, to);
};
export const fromNewestRelease = (lab: Lab): Promise<void> => toNext(lab, lab.plan.from, lab.plan.next, "master");
export const fromThisCommit = (lab: Lab): Promise<void> => toNext(lab, lab.plan.next, lab.plan.after, "tag");

export const ownCommits = async (lab: Lab): Promise<void> => {
  const { plan, github, report } = lab;
  report.note("a checkout with commits and changes of its own, ArcMod open");
  await begin();
  install(plan.from);
  checkout(plan.next);
  ownWork();
  github.set(plan.next);
  const state = sourceState();
  report.check("it opens", await open());
  await finishes(lab, update("own commits", github.url, fromMenu), processes(), plan.next);
  report.check("the checkout is as it was", sourceState() === state);
  report.check("the next update starts from this checkout", plist("ArcModRepository") === source, plist("ArcModRepository"));
  report.check("it has the release's engine", engine() === engine(kept(plan.next)), engine());
  await quit();
  await opensAndQuits(lab, plan.next);
};

type Stop = { readonly in: "a clean checkout" | "a checkout with own commits"; readonly signal: NodeJS.Signals; readonly at: string };
const stopBuild = async (lab: Lab, stop: Stop): Promise<void> => {
  const { plan, github, report } = lab, own = stop.in !== "a clean checkout";
  report.note(`${stop.in}: ${stop.signal} at "${stop.at}"`);
  await begin();
  install(plan.from);
  checkout(plan.next);
  if (own) ownWork();
  github.set(own ? plan.next : plan.after);
  const state = sourceState(), code = codeOf(), waits = stop.at.startsWith("the new build");
  await open();
  const before = processes(), run = update(`stop at ${stop.at}`, github.url, waits ? [] : fromMenu);
  const reached = await comes(() => run.text().includes(stop.at), 90);
  await Bun.sleep(stop.at === "signed" ? 1500 : 300);
  signalAll(run, stop.signal);
  const ended = await exitOf(run.child, 30);
  await Bun.sleep(800);
  report.show(run, 2);
  report.check("it ends at that moment", reached && ended !== "never" && ended !== 0, `reached ${reached}, exit ${ended}`);
  report.check("the app is the same and still open", codeOf() === code && complete() && before.length === 1 && processes()[0] === before[0]);
  // A cancelled build in the checkout itself may leave its unfinished app in build/, where the next build replaces it.
  report.nothingLeft(leftovers().filter((left) => own || left !== "source/build/.ArcMod.staging.app"));
  if (own) report.check("the checkout is as it was", sourceState() === state);
  await quit();
  await opensAndQuits(lab, "the old app");
};
export const cancelled = async (lab: Lab): Promise<void> => {
  await stopBuild(lab, { in: "a clean checkout", signal: "SIGINT", at: "signed" });
  await stopBuild(lab, { in: "a checkout with own commits", signal: "SIGINT", at: "signed" });
};
export const terminalClosed = async (lab: Lab): Promise<void> => {
  await stopBuild(lab, { in: "a checkout with own commits", signal: "SIGHUP", at: "compile" });
  await stopBuild(lab, { in: "a clean checkout", signal: "SIGINT", at: "the new build is ready" });
};

const aside = join(installed, ".ArcMod.app.old");
// Runs the update to the last release, which has to leave a complete app on the release's engine, whatever was there.
const putsRight = async (lab: Lab, name: string): Promise<void> => {
  const { plan, github, report } = lab;
  github.set(plan.after);
  const run = update(name, github.url), code = await exitOf(run.child, 200);
  report.show(run, 3);
  report.check("the update leaves a complete app", code === 0 && existsSync(app) && complete() && version() === plan.after, describe());
  report.check("it has the release's engine", engine() === engine(kept(plan.after)), engine());
  report.nothingLeft(leftovers());
  await opensAndQuits(lab, "the app after it");
};
export const stoppedWhileReplacing = async (lab: Lab): Promise<void> => {
  const { plan, github, report } = lab;
  for (const signal of ["SIGINT", "SIGKILL"] as const) {
    report.note(`${signal} while the app is replaced`);
    await begin();
    install(plan.from);
    checkout(plan.next);
    github.set(plan.after);
    const run = update(`replacing ${signal}`, github.url), parts = ["Info.plist", "MacOS/Arc", "_CodeSignature"].map((part) => join(app, "Contents", part));
    const ready = await comes(() => run.text().includes("staged build/.ArcMod"), 120), deadline = Date.now() + 20_000;
    // The first moment that something about the old app is different. Without waiting in between: it's very short.
    while (ready && !existsSync(aside) && parts.every((part) => existsSync(part)) && Date.now() < deadline && run.child.exitCode === null) await Bun.sleep(0);
    const caught = ready && run.child.exitCode === null && Date.now() < deadline;
    if (caught) signalAll(run, signal);
    const code = await exitOf(run.child, 30);
    await Bun.sleep(300);
    console.log(`       ${caught ? "stopped it there" : "it was already done"}, exit ${code}; ${describe()}; ${readdirSync(installed).join(", ")}`);
    if (existsSync(app)) {
      report.check("there's a complete app", complete(), describe());
      await opensAndQuits(lab, "the app after it");
    } else {
      // Only a forced kill can hit the moment between the two renames.
      report.check("the old app is complete under its other name", signal === "SIGKILL" && complete(aside), describe(aside));
      await putsRight(lab, "after replacing");
    }
  }
};
export const noAppInPlace = async (lab: Lab): Promise<void> => {
  const { plan, report } = lab;
  report.note("a power cut between the two renames: no app in its place, the old one and the new build beside it");
  await begin();
  install(plan.from);
  checkout(plan.next);
  must(["mv", app, aside]);
  copy(kept(plan.after), staged);
  await putsRight(lab, "no app in place");
};
export const brokenApp = async (lab: Lab): Promise<void> => {
  const { plan, report } = lab;
  report.note("an app that a stopped update of v0.2.5 or older broke");
  await begin();
  install(plan.from);
  checkout(plan.next);
  [join(app, "Contents/MacOS/Arc"), join(app, "Contents/_CodeSignature")].forEach(remove);
  report.check("it's broken first", !complete());
  await putsRight(lab, "broken app");
};
