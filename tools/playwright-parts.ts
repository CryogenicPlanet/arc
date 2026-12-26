// The parts of Playwright that the arcmod command uses, taken out of the playwright-core that bun.lock pins (Apache-2.0,
// THIRD_PARTY_NOTICES.md): the script that runs in pages to read them and to check that a click would arrive, what it
// does to a page before a picture, and the names of the keys. The rest is tools/page-driver.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "./tab-proxy";

export interface PlaywrightParts {
  // Source texts. The first defines module.exports.InjectedScript and renderAriaSnapshotAsYaml.
  readonly injected: string;
  readonly prepare: string;
  // JSON.
  readonly keys: string;
  readonly commands: string;
}

const bundle = join(import.meta.dir, "../node_modules/playwright-core/lib/coreBundle.js");
export const readPlaywrightParts = (source = readFileSync(bundle, "utf8")): PlaywrightParts => {
  const missing = (what: string): Error => new Error(`playwright-core doesn't have ${what} where it was. Compare tools/playwright-parts.ts with its new version`);
  // What's assigned in the part of the bundle that was this file.
  const value = (file: string, name: RegExp): unknown => {
    const start = source.indexOf(`\n// packages/playwright-core/src/${file}.ts\n`);
    const part = start < 0 ? "" : source.slice(start + 1, source.indexOf("\n// packages/", start + 1));
    const assigned = new RegExp(`\\n +(?:${name.source}) = `).exec(part);
    const end = part.lastIndexOf("\n  }\n});");
    if (assigned === null || end < 0) throw missing(file);
    const text = part.slice(assigned.index + assigned[0].length, end).trim().replace(/;$/, "");
    // Our own dependency's code, which the Playwright server runs anyway.
    // oxlint-disable-next-line no-implied-eval -- it's a literal
    return new Function(`"use strict"; return (${text});`)();
  };
  const injected = value("generated/injectedScriptSource", /source\d*/);
  if (typeof injected !== "string" || !injected.includes("\nfunction renderAriaSnapshotAsYaml(") || !injected.includes("InjectedScript: () => InjectedScript")) throw missing("the injected script");
  const [prepare] = /\nfunction inPagePrepareForScreenshots\([\s\S]*?\n\}/.exec(source) ?? [];
  if (prepare === undefined || !prepare.includes("window.__pwCleanupScreenshot = ")) throw missing("inPagePrepareForScreenshots");
  const table = (file: string, name: RegExp, key: string): string => {
    const found = value(file, name);
    if (!isRecord(found) || found[key] === undefined) throw missing(file);
    return JSON.stringify(found);
  };
  return { injected, prepare: prepare.trim(), keys: table("server/usKeyboardLayout", /USKeyboardLayout/, "Enter"), commands: table("server/macEditingCommands", /macEditingCommands/, "Backspace") };
};
