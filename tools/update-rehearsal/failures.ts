// Updates from source that fail or are stopped before anything is built. The app isn't started here.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkout, codeOf, comes, complete, exitOf, git, install, isAt, leftovers, must, nowhere, ownWork, remove, signalAll, source, sourceState, update, type Lab, type Mode } from "./lab";

type Case = {
  readonly name: string;
  readonly at: string;
  readonly newest: string;
  readonly on?: "tag";
  readonly mode?: Mode;
  readonly offline?: true;
  readonly before?: () => void;
  readonly args?: readonly string[];
  // During the engine's download.
  readonly stop?: NodeJS.Signals;
  readonly says: RegExp;
  readonly succeeds?: true;
  // Where the checkout ends up. It stays as it was otherwise.
  readonly movesTo?: string;
};

const cases = ({ plan }: Lab): readonly Case[] => {
  const { from, next, after } = plan;
  // Both the updater that people have now and the one that's coming.
  const both = [from, next].flatMap((at): readonly Case[] => {
    const named = (name: string, rest: Omit<Case, "name" | "at" | "newest">): Case => ({ name: `${at}'s updater: ${name}`, at, newest: after, ...rest });
    return [
      named("no network", { offline: true, says: /Update stopped/ }),
      named("GitHub answers with an error", { mode: "server error", says: /HTTP 500/ }),
      named("GitHub's rate limit", { mode: "rate limit", says: /unexpected response/ }),
      named("the repository can't be reached", { before: () => { git("remote", "set-url", "origin", `${nowhere}/x.git`); }, says: /couldn't fetch release tags/ }),
      named("only asking", { args: ["--check"], says: new RegExp(`${after.replaceAll(".", "\\.")} is available`), succeeds: true }),
      named("the engine isn't there", { mode: "not found", says: /HTTP 404/, movesTo: after }),
      named("a damaged engine", { mode: "damaged", says: /SHA-256/, movesTo: after }),
      named("the engine's download breaks off", { mode: "cut", says: /Update stopped/, movesTo: after }),
      named("Ctrl-C during the engine's download", { mode: "stall", stop: "SIGINT", says: /build ArcMod/, movesTo: after }),
      named("Terminal closed during the engine's download", { mode: "stall", stop: "SIGHUP", says: /build ArcMod/, movesTo: after }),
    ];
  });
  const own = (name: string, rest: Omit<Case, "name" | "at" | "newest" | "before">): Case => ({ name: `own commits, built in a temporary folder: ${name}`, at: next, newest: next, before: ownWork, ...rest });
  return [
    ...both,
    { name: "changed files, and the release isn't in the checkout yet", at: next, newest: after, before: () => { writeFileSync(join(source, "LICENSE"), "changed"); }, says: /local changes/ },
    { name: "own commits, and the release isn't in the checkout yet", at: next, newest: after, before: () => { must(["git", "-C", source, "commit", "-q", "--allow-empty", "-m", "own work"]); }, says: /has commits that aren't in/ },
    { name: "another branch", at: next, newest: after, before: () => { must(["git", "-C", source, "switch", "-qc", "work"]); }, says: /check out master first/ },
    { name: "a checkout of a release's tag, and the engine isn't there", at: next, newest: after, on: "tag", mode: "not found", says: /HTTP 404/, movesTo: after },
    own("the engine isn't there", { mode: "not found", says: /HTTP 404/ }),
    own("a damaged engine", { mode: "damaged", says: /SHA-256/ }),
    own("the engine's download breaks off", { mode: "cut", says: /Update stopped/ }),
    own("Ctrl-C", { mode: "stall", stop: "SIGINT", says: /interrupted/ }),
    own("an ordinary kill", { mode: "stall", stop: "SIGTERM", says: /interrupted/ }),
    own("Terminal closed", { mode: "stall", stop: "SIGHUP", says: /interrupted/ }),
    own("a forced kill, then again", { mode: "stall", stop: "SIGKILL", says: /temporary folder/ }),
  ];
};

export const failures = async (lab: Lab): Promise<void> => {
  const { plan, github, report } = lab;
  install(plan.from);
  const code = codeOf();
  for (const one of cases(lab)) {
    report.note(one.name);
    checkout(one.at, one.on);
    remove(join(source, "build/engines"));
    one.before?.();
    github.set(one.newest, one.mode);
    const state = sourceState(), run = update(one.name, one.offline ? nowhere : github.url, one.args);
    if (one.stop !== undefined) {
      report.check("it reached the download", await comes(() => github.downloading(), 90));
      await Bun.sleep(800);
      signalAll(run, one.stop);
    }
    const ended = await exitOf(run.child, 100);
    if (ended === "never") signalAll(run, "SIGKILL");
    await Bun.sleep(500);
    report.show(run, 2);
    const forced = one.stop === "SIGKILL";
    report.check("it ends and says why", one.says.test(run.text()) && ended !== "never" && (ended === 0) === (one.succeeds === true), `exit ${ended}`);
    report.check("the app is as it was", codeOf() === code && complete());
    if (one.movesTo === undefined) report.check("the checkout is as it was", sourceState() === state);
    else report.check(`the checkout is at ${one.movesTo}`, isAt(one.movesTo), git("status", "--porcelain"));
    if (forced) {
      // Nothing can clean up after that, so the next try has to.
      github.set(one.newest, "not found");
      const again = update("again", github.url);
      await exitOf(again.child, 100);
      report.check("the next try isn't blocked", /HTTP 404/.test(again.text()));
    }
    report.nothingLeft(leftovers());
  }
};
