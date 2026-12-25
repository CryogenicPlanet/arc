// Fails when Arc has a way in that no live check starts and nobody has said why. Runs without the app.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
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
