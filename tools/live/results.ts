// The live tests' results, one file for each engine they ran on: build/live-tests/<engine id>.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { excuse } from "./known";

// pass; crash (the browser quit); report (it kept running, but Chromium wrote a crash report); stuck (the app stopped
// answering); wrong (the visible result isn't right); known (wrong, and listed in known.ts);
// untested (macOS kept the check from starting, which says nothing about the app: it doesn't fail the run, but is listed).
export type Outcome = "pass" | "crash" | "report" | "stuck" | "wrong" | "known" | "untested";
// `answers`: how long the test extension took beyond the waits in its own code, in ms, for each thing it was asked.
export type Result = { readonly name: string; readonly outcome: Outcome; readonly detail: string; readonly answers?: readonly number[] };
// `app`: ArcMod's own changes to Arc that the run was made with (ArcModAppChanges in the app).
type Summary = { readonly complete: boolean; readonly app: string; readonly passed: number; readonly failed: readonly Result[]; readonly known: readonly Result[]; readonly untested: readonly Result[] };

const folder = join(import.meta.dir, "../../build/live-tests");
const fileFor = (place: string, engine: string, part = ""): string => join(place, `${engine}${part}.json`);

// An answer later than this passes, but it's counted, so an engine that makes extensions slower shows up here.
const LATE = 6000;
export const extensionAnswers = (results: readonly Result[]): string | undefined => {
  const answers = results.flatMap((result) => result.answers ?? []).toSorted((a, b) => a - b);
  if (answers.length === 0) return undefined;
  const late = results.filter((result) => result.answers?.some((ms) => ms > LATE));
  return `${answers.length} extension answers: median ${answers[Math.floor(answers.length / 2)] ?? 0} ms, slowest ${answers.at(-1) ?? 0} ms, ${answers.filter((ms) => ms > LATE).length} later than ${LATE / 1000} s${late.length === 0 ? "" : ` (${late.map((result) => result.name).join("; ")})`}`;
};

export const saveResults = (engine: string, app: string, part: string, results: readonly Result[], place = folder): Summary => {
  const summary: Summary = {
    complete: part === "",
    app,
    passed: results.filter((result) => result.outcome === "pass").length,
    failed: results.filter((result) => !["pass", "known", "untested"].includes(result.outcome)),
    known: results.filter((result) => result.outcome === "known"),
    untested: results.filter((result) => result.outcome === "untested"),
  };
  mkdirSync(place, { recursive: true });
  writeFileSync(fileFor(place, engine, part), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
};

// `failed`: tests failed with this engine and these changes to Arc. Otherwise this Mac has no full run of the two together.
type LiveTestVerdict = { readonly failed: boolean; readonly why: string };
// Why this engine, with these changes to Arc, may not go into the everyday ArcMod, or undefined when it passed everything.
// A patch to Arc can break a tested engine: one kept the last open tab from coming back (2026-12-16).
export const liveTestVerdict = (engine: string, app: string, place = folder): LiveTestVerdict | undefined => {
  const missing = (why: string): LiveTestVerdict => ({ failed: false, why });
  if (!existsSync(fileFor(place, engine))) return missing(`engine ${engine} hasn't been through all the live tests`);
  const summary = JSON.parse(readFileSync(fileFor(place, engine), "utf8")) as Partial<Summary>;
  if (summary.complete !== true || summary.failed === undefined) return missing(`engine ${engine} has no complete live test run`);
  if (summary.app !== app) return missing(`engine ${engine} was tested with other changes to Arc`);
  // Again here, for what was added to known.ts after the run.
  const failed = summary.failed.filter((result) => excuse(result) === undefined);
  return failed.length === 0 ? undefined : { failed: true, why: `engine ${engine} failed ${failed.length} live tests (${failed.slice(0, 3).map((result) => result.name).join("; ")})` };
};
