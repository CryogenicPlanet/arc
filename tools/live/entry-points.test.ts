// Fails when Arc has a way in that no live check starts and nobody has said why. Runs without the app.
import { SyntaxKind } from "@typescript/native-preview/unstable/ast";
import { createScanner } from "@typescript/native-preview/unstable/ast/scanner";
import inventory from "../../resources/live-checks.json";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { coverOf, routesNamed } from "./entry-coverage";
import { findEntryPoints, inventoryFile, inventoryText } from "./entry-points";
import { arcMenus, builtInPages } from "./known-menus";

const found = findEntryPoints();
const pages = new Set(builtInPages);
const sources = ["checks.ts", "entries.ts", "callback-checks.ts"].map((file) => readFileSync(join(import.meta.dir, file), "utf8")).join("\n");
// The names of the checks as the code writes them, with anything it fills in as a wildcard.
const names = [...sources.matchAll(/(?:watch\(|name: )(`[^`]*`|"[^"]*")/g)].map((name) => (name[1] ?? "").slice(1, -1))
  .filter((name) => name !== "" && !/^\$\{\w+\}$/.test(name))
  .map((name) => new RegExp(`^${name.split(/\$\{[^}]*\}/).map((part) => part.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`));

describe("ways into Arc", () => {
  test("resources/entry-points.json is what Arc's files say", () => {
    expect(readFileSync(inventoryFile, "utf8")).toBe(inventoryText(found));
  });
  test("each one has a live check, a reason, or a known gap", () => {
    expect(found.filter((item) => { const cover = coverOf(item, pages); return cover === undefined || [cover.check, cover.reason, cover.gap].filter((one) => one !== undefined).length !== 1; }).map((item) => item.id)).toEqual([]);
  });
  test("a way in that nobody has thought of fails", () => {
    expect(coverOf({ id: "Dock menu: somethingNew", surface: "Dock menu", route: "somethingNew", source: "" }, pages)).toBeUndefined();
    expect(coverOf({ id: "outside: a gopher: address", surface: "outside", route: "gopher:", source: "" }, pages)).toBeUndefined();
  });
  test("every check it counts on is in the live tests", () => {
    const checks = [...new Set(found.flatMap((item) => coverOf(item, pages)?.check ?? []))];
    expect(checks.filter((check) => !names.some((name) => name.test(check)))).toEqual([]);
  });
  test("every route in \"same result by every route\" is a way in we know of", () => {
    const ids = new Set(found.map((item) => item.id));
    expect(routesNamed.filter((id) => !ids.has(id))).toEqual([]);
  });
  test("the page menus are read", () => expect(Object.keys(arcMenus)).toHaveLength(6));
  // Lower this when you add checks. It must not go up. (It did once, from 276, on 2026-12-23: 13 page menu items counted as
  // pressed although they were off on the test page.)
  test("there are no more gaps than before", () => {
    expect(found.filter((item) => coverOf(item, pages)?.gap !== undefined).length).toBeLessThanOrEqual(289);
  });
});

// Catch literal names before a full run. Generated names, groups and exact
// multiplicities are checked against the saved results at distribution time.
const literalChecks = (source: string): readonly string[] => {
  const checks: string[] = [];
  const scanner = createScanner(true);
  const literal = (at: number): string | undefined => {
    scanner.setText(source, at);
    const kind = scanner.scan();
    return kind === SyntaxKind.StringLiteral || kind === SyntaxKind.NoSubstitutionTemplateLiteral ? scanner.getTokenValue() : undefined;
  };
  // watch and its wrappers, including the Settings wrapper that prefixes its steps.
  for (const call of source.matchAll(/\b(watch|watchRestarts|byName|expect|opens|step)\s*\(/g)) {
    const text = literal(call.index + call[0].length);
    if (text === undefined || scanner.scan() !== SyntaxKind.CommaToken) continue;
    const wrapper = call[1] === "step" ? source.slice(0, call.index).split("const step =").at(-1) : undefined;
    checks.push(wrapper?.includes('watch(`arcmod in Settings:') ? `arcmod in Settings: ${text}` : text);
  }
  // Direct reports and the tables passed to watch by name.
  for (const field of source.matchAll(/\bname\s*:\s*|\bconst oneWindow\s*=\s*|\[(?:true|false),\s*/g)) {
    const text = literal(field.index + field[0].length);
    if (text === undefined) continue;
    if (!field[0].startsWith("name") || /^\s*,\s*(?:opening|stays)\s*:/.test(source.slice(scanner.getTokenEnd())) ||
        /(?:restarts:\s*true,|report\s*\(\s*\{[^{}]*)\s*$/.test(source.slice(0, field.index))) checks.push(text);
  }
  for (const table of source.matchAll(/const (?:cases|opening): readonly \(readonly \[string,.*?\[\] = \[([\s\S]*?)\n  \];/g)) {
    const rows = table[1] ?? "";
    for (const row of rows.matchAll(/\[\s*(?=["'`])/g)) {
      const text = literal(table.index + table[0].indexOf(rows) + row.index + row[0].length);
      if (text !== undefined) checks.push(text);
    }
  }
  // Agent steps use the same names when either program is unavailable.
  if (source.includes("step(names[")) {
    for (const pair of source.matchAll(/const names = \[("[^\n]+")\] as const/g)) checks.push(...JSON.parse(`[${pair[1]}]`));
  }
  return checks;
};

test("every literal live check is in the release inventory", () => {
  const listed = new Set(Object.values(inventory).flat());
  const files = readdirSync(import.meta.dir).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
  const literals = files.flatMap((file) => literalChecks(readFileSync(join(import.meta.dir, file), "utf8")));
  expect([...new Set(literals)].filter((name) => !listed.has(name))).toEqual([]);
});

test("literal check discovery includes reports, wrappers, escapes and case tables", () => {
  const found = literalChecks([
    'report(await watch("the \\"Leave site?\\" choice", run));',
    "report({ outcome: 'pass', name: 'standalone', detail: '' });",
    'const step = async name => watch(`arcmod in Settings: ${name}`, run);',
    'await step("changed", run);',
    'const cases: readonly (readonly [string, string])[] = [',
    '    ["first", "/one"], ["second", "/two"],',
    '  ];',
    'report(await watch(`generated ${index}`, run));',
    'const group = { name: "label", run };',
  ].join("\n"));
  expect(found.toSorted()).toEqual(['the "Leave site?" choice', "standalone", "arcmod in Settings: changed", "first", "second"].toSorted());
});
