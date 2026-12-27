// The live tests' results, one file for each engine they ran on: build/live-tests/<engine id>.json.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import inventory from "../../resources/live-checks.json";
import { excuse } from "./known";
import { exceptions, type Exception } from "./exceptions";

// pass; crash (the browser quit); report (it kept running, but Chromium wrote a crash report); stuck (the app stopped
// answering); wrong (the visible result isn't right); known (wrong, and listed in known.ts);
// untested (macOS kept the check from starting, which says nothing about the app: it doesn't fail the run, but is listed).
export type Outcome = "pass" | "crash" | "report" | "stuck" | "wrong" | "known" | "untested";
// `answers`: how long the test extension took beyond the waits in its own code, in ms, for each thing it was asked.
export type Result = { readonly group?: string; readonly name: string; readonly outcome: Outcome; readonly detail: string; readonly answers?: readonly number[] };
// `app`: ArcMod's own changes to Arc that the run was made with (ArcModAppChanges in the app).
type Summary = { readonly engine: string; readonly suite: string; readonly passes: readonly Result[]; readonly complete: boolean; readonly app: string; readonly passed: number; readonly failed: readonly Result[]; readonly known: readonly Result[]; readonly untested: readonly Result[] };

const repo = join(import.meta.dir, "../..");
const folder = join(repo, "build/live-tests");
const fileFor = (place: string, engine: string, part = ""): string => join(place, `${engine}${part}.json`);

// An answer later than this passes, but it's counted, so an engine that makes extensions slower shows up here.
const LATE = 6000;
export const extensionAnswers = (results: readonly Result[]): string | undefined => {
  const answers = results.flatMap((result) => result.answers ?? []).toSorted((a, b) => a - b);
  if (answers.length === 0) return undefined;
  const late = results.filter((result) => result.answers?.some((ms) => ms > LATE));
  return `${answers.length} extension answers: median ${answers[Math.floor(answers.length / 2)] ?? 0} ms, slowest ${answers.at(-1) ?? 0} ms, ${answers.filter((ms) => ms > LATE).length} later than ${LATE / 1000} s${late.length === 0 ? "" : ` (${late.map((result) => result.name).join("; ")})`}`;
};

// The given files and everything they import, as paths from the repository's folder.
export const withImports = (root: string, files: readonly string[]): readonly string[] => {
  const all = new Set(files); // the loop also reaches what is added during it
  for (const file of all) {
    if (!file.endsWith(".ts")) continue;
    for (const { path } of new Bun.Transpiler({ loader: "ts" }).scanImports(readFileSync(join(root, file), "utf8").replace(/^#!.*/, ""))) {
      if (path.startsWith(".")) all.add(join(dirname(file), /\.(ts|json)$/.test(path) ? path : `${path}.ts`));
    }
  }
  return [...all];
};

// The lines of bun.lock for these packages. A name that ends in "/" stands for all packages that start with it.
export const lockedPackages = (root: string, names: readonly string[]): string => {
  const wanted = names.map((name) => ({ name, start: name.endsWith("/") ? `"${name}` : `"${name}": [` }));
  const lines = readFileSync(join(root, "bun.lock"), "utf8").split("\n").filter((line) => line.includes('": [') && wanted.some(({ start }) => line.trimStart().startsWith(start)));
  const missing = wanted.find(({ start }) => !lines.some((line) => line.trimStart().startsWith(start)));
  if (missing !== undefined) throw new Error(`bun.lock doesn't have ${missing.name} where it was`);
  return lines.join("\n");
};

// Pin the checks separately from the shipped app. Adding a regression check must invalidate an older pass.
export const liveSuite = (): string => {
  const hash = new Bun.CryptoHasher("sha256");
  // The inventory, known failures and exceptions are policy applied to the
  // saved observations at release time. None changes how a check runs.
  const policy = new Set(["resources/live-checks.json", "tools/live/known.ts", "tools/live/exceptions.ts"]);
  const checks = readdirSync(import.meta.dir).filter((name) => /\.(ts|m|h|c)$/.test(name) && !name.endsWith(".test.ts")).map((name) => `tools/live/${name}`);
  // playwright.ts starts these two by their path.
  for (const file of withImports(repo, [...checks, "tools/playwright-arcmod.sh", "tools/playwright-arcmod.ts"]).toSorted()) {
    if (!policy.has(file)) hash.update(file).update(readFileSync(join(repo, file)));
  }
  // playwright-arcmod.ts starts @playwright/mcp by its path, too.
  return hash.update(lockedPackages(repo, ["@playwright/mcp", "playwright", "playwright-core"])).digest("hex");
};

// A stopped run cannot leave a previous success in place. Filtered runs have separate files.
export const beginFullRun = (engine: string, place = folder): void => rmSync(fileFor(place, engine), { force: true });

export const saveResults = (engine: string, app: string, part: string, results: readonly Result[], place = folder, suite = liveSuite()): Summary => {
  const passes = results.filter((result) => result.outcome === "pass");
  const summary: Summary = {
    complete: part === "",
    app,
    engine, suite, passes, passed: passes.length,
    failed: results.filter((result) => !["pass", "known", "untested"].includes(result.outcome)),
    known: results.filter((result) => result.outcome === "known"),
    untested: results.filter((result) => result.outcome === "untested"),
  };
  mkdirSync(place, { recursive: true });
  writeFileSync(fileFor(place, engine, part), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
};

export const missingCoverage = (results: readonly Result[], allowed: readonly Exception[] = exceptions): string | undefined => {
  const key = (group: string, name: string): string => JSON.stringify([group, name]);
  const pending = new Map<string, number>();
  for (const [group, names] of Object.entries(inventory)) {
    for (const name of names) {
      const id = key(group, name);
      pending.set(id, (pending.get(id) ?? 0) + 1);
    }
  }
  const problems: string[] = [];
  const skipped = new Set<string>();
  for (const { group, name, reason } of allowed) {
    const id = key(group, name);
    if (!reason.trim() || pending.get(id) !== 1 || skipped.has(id)) {
      problems.push(`invalid release exception for ${id}`);
      continue;
    }
    skipped.add(id);
  }
  for (const result of results) {
    if (!result || typeof result.group !== "string" || typeof result.name !== "string") {
      problems.push("unnamed result");
      continue;
    }
    const id = key(result.group, result.name);
    const left = pending.get(id);
    if (!left) {
      problems.push(`unexpected or duplicate result ${id}`);
      continue;
    }
    if (result.outcome === "untested" && !skipped.has(id)) problems.push(`untested ${id}`);
    if (result.outcome === "known" && !excuse({ ...result, outcome: "wrong" })) problems.push(`unrecognized known issue ${id}`);
    if (left === 1) pending.delete(id);
    else pending.set(id, left - 1);
  }
  for (const [id, count] of pending) {
    if (!skipped.has(id)) problems.push(`missing result ${id}${count > 1 ? ` (×${count})` : ""}`);
  }
  return problems.length ? problems.join("\n") : undefined;
};

// `failed`: tests failed with this engine and these changes to Arc. Otherwise this Mac has no full run of the two together.
type LiveTestVerdict = { readonly failed: boolean; readonly why: string };

const releaseVerdict = (engine: string, summary: Partial<Summary>): LiveTestVerdict | undefined => {
  const refuse = (why: string, failed = false): LiveTestVerdict => ({ failed, why: `engine ${engine} cannot be released: ${why}` });
  if (!engine || engine === "unknown" || summary.engine !== engine || summary.suite !== liveSuite()) return refuse("engine or live suite does not match");
  const { passes, failed, known, untested } = summary;
  if (!Array.isArray(passes) || !passes.length || summary.passed !== passes.length || passes.some((row) => row?.outcome !== "pass") ||
      !Array.isArray(known) || known.some((row) => row?.outcome !== "known") ||
      !Array.isArray(untested) || untested.some((row) => row?.outcome !== "untested") ||
      !Array.isArray(failed) || failed.some((row) => !["crash", "report", "stuck", "wrong"].includes(row?.outcome))) return refuse("incomplete live results");
  const coverage = missingCoverage([...passes, ...failed, ...known, ...untested]);
  const failures = failed.filter((row) => !excuse(row)).map((row) => `failed ${JSON.stringify([row.group, row.name])}`);
  const problems = [coverage, ...failures].filter(Boolean).join("\n");
  return problems ? refuse(problems, failures.length > 0) : undefined;
};

// Why this engine, with these changes to Arc, may not go into the everyday ArcMod, or undefined when it passed everything.
// A patch to Arc can break a tested engine: one kept the last open tab from coming back (2026-12-16).
export const liveTestVerdict = (engine: string, app: string, place = folder, dist = false): LiveTestVerdict | undefined => {
  const missing = (why: string): LiveTestVerdict => ({ failed: false, why });
  if (!existsSync(fileFor(place, engine))) return missing(`engine ${engine} hasn't been through all the live tests`);
  let summary: Partial<Summary>;
  try { summary = JSON.parse(readFileSync(fileFor(place, engine), "utf8")); }
  catch { return missing(`engine ${engine} has unreadable live results`); }
  if (summary?.complete !== true || !Array.isArray(summary.failed)) return missing(`engine ${engine} has no complete live test run`);
  if (summary.app !== app) return missing(`engine ${engine} was tested with other changes to Arc`);
  if (dist) return releaseVerdict(engine, summary);
  // Again here, for what was added to known.ts after the run.
  const failed = summary.failed.filter((result) => excuse(result) === undefined);
  return failed.length === 0 ? undefined : { failed: true, why: `engine ${engine} failed ${failed.length} live tests (${failed.slice(0, 3).map((result) => result.name).join("; ")})` };
};
