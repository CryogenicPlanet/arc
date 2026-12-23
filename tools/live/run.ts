#!/usr/bin/env bun
// bun tools/live/run.ts [group …] [--only <text>]   Runs the live tests on build/ArcModValidation.app.
// Make the build first: bun tools/build-mod.ts --validation --engine <ArcCore.framework or release>
// The results go to build/live-tests/<engine id>.json. tools/build-mod.ts looks there before it builds the everyday
// ArcMod with another engine, so an engine that hasn't passed can't be installed by accident.
import { flagValue } from "../build-paths";
import { groups, withSite } from "./checks";
import { appChanges, cleanUp, engineId, inPersonalDownloads, pagesWithoutWindow, waitFor } from "./harness";
import { excuse } from "./known";
import { extensionAnswers, saveResults, type Result } from "./results";
import { takeTurn } from "./turn";

const args = process.argv.slice(2);
const only = flagValue(args, "--only");
const named = args.filter((argument, index) => !argument.startsWith("--") && args[index - 1] !== "--only");
const unknown = named.filter((name) => !groups.some((group) => group.name === name));
if (unknown.length > 0) throw new Error(`no such group: ${unknown.join(", ")}. There are: ${groups.map((group) => group.name).join(", ")}`);
const flags = args.filter((argument) => argument.startsWith("--") && argument !== "--only");
if (flags.length > 0) throw new Error(`unknown option: ${flags.join(", ")}. Use: run.ts [group …] [--only <text>]`);
await takeTurn();

const results: Result[] = [];
const report = (raw: Result): void => {
  if (only !== undefined && !raw.name.includes(only)) return;
  record(raw);
};
const record = (raw: Result): void => {
  const reason = excuse(raw);
  const result: Result = reason === undefined ? raw : { ...raw, outcome: "known", detail: `${raw.detail} (${reason})` };
  results.push(result);
  console.log(`${result.outcome === "pass" ? "  ok  " : result.outcome.toUpperCase().padEnd(6)} ${result.name}${result.detail === "" ? "" : ` — ${result.detail}`}${result.answers === undefined || result.answers.length === 0 ? "" : ` (the extension took ${result.answers.join(", ")} ms)`}`);
};
const ownFiles = inPersonalDownloads();
const selected = groups.filter((group) => named.length === 0 || named.includes(group.name));
try {
  await withSite(async (site) => {
    for (const group of selected) {
      console.log(`\n## ${group.name}`);
      await group.run(site, report).catch((error: unknown) => report({ name: group.name, outcome: "wrong", detail: `stopped early: ${error instanceof Error ? error.message : String(error)}` }));
      // Whatever the group did, no page may be left on screen without a window. The engine takes a moment to fix one.
      const settled = await waitFor(async () => (await pagesWithoutWindow()).length === 0 ? true : undefined, 3);
      report({ name: `${group.name}: every page on screen belongs to a window`, outcome: settled === true ? "pass" : "wrong", detail: settled === true ? "" : `none owns ${(await pagesWithoutWindow()).join(", ")}` });
    }
  });
  const landed = [...inPersonalDownloads() ?? []].filter((name) => ownFiles?.has(name) === false);
  if (ownFiles === undefined) console.log("\n(macOS doesn't let this process look into ~/Downloads, so it can't tell whether a check left a file there)");
  if (landed.length > 0) record({ name: "nothing lands in your own Downloads folder", outcome: "wrong", detail: `new in ~/Downloads: ${landed.join(", ")}` });
} finally {
  await cleanUp();
}
const part = named.length === 0 && only === undefined ? "" : `-${[...named, only ?? ""].join("-").replaceAll(/[^a-z]+/gi, "-")}`;
const { passed, failed, known: accepted } = saveResults(engineId(), appChanges(), part, results);
const answers = extensionAnswers(results);
if (answers !== undefined) console.log(`\n${answers}`);
console.log(`\n${passed} passed, ${failed.length} failed, ${accepted.length} known problems`);
process.exit(failed.length === 0 ? 0 : 1);
