import type { Result } from "./results";

// Results that are wrong and not fixed yet. A crash, a crash report or a stuck app can never be listed here. Every entry is
// also under "Known and not fixed yet" in notes/sev2-reviews.md.
const known: readonly { readonly name: RegExp; readonly reason: string }[] = [];
export const excuse = (result: Result): string | undefined =>
  result.outcome === "wrong" ? known.find((entry) => entry.name.test(result.name))?.reason : undefined;
