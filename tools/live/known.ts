import type { Result } from "./results";

// Results that are wrong and not fixed yet. A crash, a crash report or a stuck app can never be listed here. Every entry is
// also under "Known, and left as it is" in notes/live-test-runs.md.
const known: readonly { readonly name: RegExp; readonly reason: string }[] = [
  { name: /^(three files opened at once are all open|two links at once start ArcMod)$/, reason: "until the One Little Arc fix: incidents/2026-12-22-little-arc-hidden-pages.md" },
];
export const excuse = (result: Result): string | undefined =>
  result.outcome === "wrong" ? known.find((entry) => entry.name.test(result.name))?.reason : undefined;
