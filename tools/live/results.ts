// The live tests' results, one file for each engine they ran on: build/live-tests/<engine id>.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { excuse } from "./known";

// pass; crash (the browser quit); report (it kept running, but Chromium wrote a crash report); stuck (the app stopped
// answering); wrong (the visible result isn't right); known (wrong, and listed in known.ts).
export type Outcome = "pass" | "crash" | "report" | "stuck" | "wrong" | "known";
export type Result = { readonly name: string; readonly outcome: Outcome; readonly detail: string };
// `app`: ArcMod's own changes to Arc that the run was made with (ArcModAppChanges in the app).
type Summary = { readonly complete: boolean; readonly app: string; readonly passed: number; readonly failed: readonly Result[]; readonly known: readonly Result[] };

const folder = join(import.meta.dir, "../../build/live-tests");
const fileFor = (engine: string, part = ""): string => join(folder, `${engine}${part}.json`);

export const saveResults = (engine: string, app: string, part: string, results: readonly Result[]): Summary => {
  const summary: Summary = {
    complete: part === "",
    app,
    passed: results.filter((result) => result.outcome === "pass").length,
    failed: results.filter((result) => result.outcome !== "pass" && result.outcome !== "known"),
    known: results.filter((result) => result.outcome === "known"),
  };
  mkdirSync(folder, { recursive: true });
  writeFileSync(fileFor(engine, part), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
};

// Why this engine, with these changes to Arc, may not go into the everyday ArcMod, or undefined when it passed everything.
// A patch to Arc can break a tested engine: one kept the last open tab from coming back (2026-12-16).
export const liveTestVerdict = (engine: string, app: string): string | undefined => {
  if (!existsSync(fileFor(engine))) return `engine ${engine} hasn't been through all the live tests`;
  const summary = JSON.parse(readFileSync(fileFor(engine), "utf8")) as Partial<Summary>;
  if (summary.complete !== true || summary.failed === undefined) return `engine ${engine} has no complete live test run`;
  if (summary.app !== app) return `engine ${engine} was tested with other changes to Arc`;
  // Again here, for what was added to known.ts after the run.
  const failed = summary.failed.filter((result) => excuse(result) === undefined);
  return failed.length === 0 ? undefined : `engine ${engine} failed ${failed.length} live tests (${failed.slice(0, 3).map((result) => result.name).join("; ")})`;
};
