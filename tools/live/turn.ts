#!/usr/bin/env bun
// One test run at a time. All validation builds share a data folder and a debugging port, wherever they were built, so a
// second one would end the first and spoil its results, as happened on 2026-12-22. A launch refuses instead.
// `bun tools/live/turn.ts` only looks, for tools/run-mod.sh.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { acquireLease, type Lease } from "../agent-lease";
import { finalApp } from "../build-paths";

const leases = join(homedir(), ".arcmod", "live-tests");
const name = "validation";
const marker = "--arcmod-live-test=";
// Goes to every app that a test run starts, so that a later run can tell a leftover from an app someone is using.
export const marked = `${marker}${process.pid}`;

const output = (command: readonly string[]): string => Bun.spawnSync([...command], { stderr: "ignore" }).stdout.toString().trim();
const processLine = (pid: string): string => output(["ps", "-o", "command=", "-p", pid]).slice(0, 160);

// The Mac that several agents test on has a queue in front of its build lock (arc/tools/locked.sh in Arc Engine). There
// every run has to be started by the command that holds the lock.
const queue = join(homedir(), "general/queue");
const buildLock = join(homedir(), "general/arc-engine/logs/arccore-build.lock/pid");
const startedBy = (pid: string, ancestor: string): boolean => {
  if (pid === ancestor) return true;
  const parent = output(["ps", "-o", "ppid=", "-p", pid]);
  return parent !== "" && parent !== "0" && parent !== pid && startedBy(parent, ancestor);
};
const checkBuildLock = (): void => {
  if (!existsSync(queue)) return;
  const holder = existsSync(buildLock) ? readFileSync(buildLock, "utf8").trim() : "";
  if (holder !== "" && startedBy(String(process.pid), holder)) return;
  throw new Error(`this Mac is shared, and this run doesn't have the build lock (${holder === "" ? "nobody has it" : `held by ${holder}: ${processLine(holder)}`}). Start it with ~/general/inline.sh <command>`);
};

type App = { readonly pid: number; readonly path: string; readonly byTests: boolean };
const validationApps = (): readonly App[] => output(["ps", "-axo", "pid=,command="]).split("\n").flatMap((line) => {
  const found = /^\s*(\d+)\s+(\/.*?\/ArcModValidation\.app)\/Contents\/MacOS\/Arc( .*)?$/.exec(line);
  return found === null ? [] : [{ pid: Number(found[1]), path: found[2] ?? "", byTests: found[3]?.includes(` ${marker}`) === true }];
});
const holder = (): string => {
  const file = join(leases, `${name}.lock`);
  const pid = existsSync(file) ? /"pid":(\d+)/.exec(readFileSync(file, "utf8"))?.[1] : undefined;
  return pid === undefined ? "" : ` (${pid}: ${processLine(pid)})`;
};
const lease = (): Lease => {
  try {
    return acquireLease(name, leases);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("session_busy")) throw new Error(`another live test run is using the test app's data folder and port${holder()}; wait until it's done`);
    throw error;
  }
};

const gone = async (apps: readonly App[], seconds: number): Promise<boolean> => {
  if (!validationApps().some((app) => apps.some(({ pid }) => app.pid === pid))) return true;
  if (seconds <= 0) return false;
  await Bun.sleep(200);
  return await gone(apps, seconds - 0.2);
};

const turn: { lease: Lease | undefined } = { lease: undefined };
export const hasTurn = (): boolean => turn.lease !== undefined;
// Keeps the turn until this process ends, however it ends. Throws if someone else is using the test app. Only what a dead
// run left behind is ended: with the turn taken, no other run can be alive.
export const takeTurn = async (): Promise<void> => {
  checkBuildLock();
  const first = turn.lease === undefined;
  turn.lease ??= lease();
  // Later on, the app at this path is this run's own, even if a link started it.
  const others = validationApps().filter((app) => first || app.path !== finalApp("ArcModValidation"));
  const used = others.find((app) => !app.byTests);
  if (used !== undefined) {
    if (first) { turn.lease.release(); turn.lease = undefined; }
    throw new Error(`a test app is running that these tests didn't start (${used.pid}: ${used.path}). It uses the same data folder and port; quit it first`);
  }
  for (const { pid, path } of others) {
    console.log(`  (ended a test app that an earlier run left behind: ${pid}, ${path})`);
    process.kill(pid, "SIGKILL");
  }
  if (!await gone(others, 8)) throw new Error("a test app that an earlier run left behind doesn't end");
};

if (import.meta.main) {
  await takeTurn().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
