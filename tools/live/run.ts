#!/usr/bin/env bun
// bun tools/live/run.ts [group …] [--only <text>]   Runs the live tests on build/ArcModValidation.app.
// Make the build first: bun tools/build-mod.ts --validation --engine <ArcCore.framework or release>
// The results go to build/live-tests/<engine id>.json. tools/build-mod.ts looks there before it builds the everyday
// ArcMod with another engine, so an engine that hasn't passed can't be installed by accident.
import { checkGoogleSignIn } from "../test-google-signin";
import { flagValue } from "../build-paths";
import { groups as checkGroups, withSite } from "./checks";
import { entryGroups } from "./entries";
import { checksNotRun } from "./entry-coverage";
import { appChanges, cleanUp, engineId, inFront, inPersonalDownloads } from "./harness";
import { excuse } from "./known";
import { builtInPages } from "./known-menus";
import { beginFullRun, extensionAnswers, liveSuite, missingCoverage, saveResults, type Result } from "./results";
import { takeTurn } from "./turn";

const groups = [...entryGroups, ...checkGroups];
const args = process.argv.slice(2);
const only = flagValue(args, "--only");
const named = args.filter((argument, index) => !argument.startsWith("--") && args[index - 1] !== "--only");
const unknown = named.filter((name) => !groups.some((group) => group.name === name));
if (unknown.length > 0) throw new Error(`no such group: ${unknown.join(", ")}. There are: ${groups.map((group) => group.name).join(", ")}`);
const flags = args.filter((argument) => argument.startsWith("--") && argument !== "--only");
if (flags.length > 0) throw new Error(`unknown option: ${flags.join(", ")}. Use: run.ts [group …] [--only <text>]`);
await takeTurn();

const full = named.length === 0 && only === undefined;
const engine = engineId();
if (full) beginFullRun(engine);
const app = appChanges();
const suite = liveSuite();
const results: Result[] = [];
const report = (raw: Result, group = "suite"): void => {
  if (only !== undefined && !raw.name.includes(only)) return;
  const row = { ...raw, group };
  const reason = excuse(row);
  const result: Result = reason === undefined ? row : { ...row, outcome: "known", detail: `${row.detail} (${reason})` };
  results.push(result);
  console.log(`${result.outcome === "pass" ? "  ok  " : result.outcome.toUpperCase().padEnd(6)} ${result.name}${result.detail === "" ? "" : ` — ${result.detail}`}${result.answers === undefined || result.answers.length === 0 ? "" : ` (the extension took ${result.answers.join(", ")} ms)`}`);
};
const ownFiles = full ? inPersonalDownloads() : undefined;
console.log(`at the start: ${await inFront()}`);
const selected = groups.filter((group) => named.length === 0 || named.includes(group.name));
try {
  if (full) {
    // Includes the fake loopback login even when run.ts is called directly.
    await checkGoogleSignIn();
    report({ name: "synthetic Google login survives restart", outcome: "pass", detail: "" });
  }
  await withSite(async (site) => {
    for (const group of selected) {
      console.log(`\n## ${group.name}`);
      const answer = (result: Result): void => report(result, group.name);
      await group.run(site, answer).catch((error: unknown) => answer({ name: group.name, outcome: "wrong", detail: `stopped early: ${error instanceof Error ? error.message : String(error)}` }));
    }
  });
  if (full) {
    const after = inPersonalDownloads();
    const added = ownFiles && after ? [...after].filter((file) => !ownFiles.has(file)).length : undefined;
    report({
      name: "nothing lands in your own Downloads folder",
      outcome: added === undefined ? "untested" : added ? "wrong" : "pass",
      detail: added === undefined ? "could not list ~/Downloads before and after the run" : added ? `new files in ~/Downloads: ${added}` : "",
    });
  }
} finally {
  await cleanUp();
}
// A check that a way into Arc counts on may have been renamed or left out since.
if (full) {
  const missing = checksNotRun(new Set(results.map((result) => result.name)), new Set(builtInPages));
  report({ name: "every check that entry-coverage.ts counts on ran", outcome: missing.length === 0 ? "pass" : "wrong", detail: missing.join("; ") });
}
// Keep the observations even if the checkout changed. Distribution compares
// these starting identities with the build and suite it is about to ship.
const part = full ? "" : `-${[...named, only ?? ""].join("-").replaceAll(/[^a-z]+/gi, "-")}`;
const { passed, failed, known: accepted, untested } = saveResults(engine, app, part, results, undefined, suite);
const answers = extensionAnswers(results);
if (answers !== undefined) console.log(`\n${answers}`);
console.log(`\n${passed} passed, ${failed.length} failed, ${accepted.length} known problems, ${untested.length} not tested`);
for (const { name, detail } of untested) console.log(`  not tested: ${name} — ${detail}`);
const coverage = full ? missingCoverage(results) : undefined;
if (coverage) console.error(`Release checks incomplete: ${coverage}`);
process.exit(failed.length === 0 && coverage === undefined ? 0 : 1);
