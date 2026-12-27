import type { Result } from "./results";

// Results that are wrong and not fixed yet. A crash, a crash report or a stuck app can never be listed here. Every entry is
// also under "Known, and left as it is" in notes/live-test-runs.md.
const known: readonly { readonly name: RegExp; readonly answer: RegExp; readonly reason: string }[] = [
  { name: /^Playwright: a pop-up is the agent's also while you look at its tab$/, answer: /^when the pop-up opened, Arc ?Mod[^,]* came to the front/, reason: "Arc's own code, for any new tab from the page on screen" },
  { name: /^arcmod: (closing a tab of yours whose page wants to ask first leaves the answer to you|an alert in a tab of yours waits for you, and the tab works again once you've answered)$/,
    answer: /^before you went back to your tab, Arc ?Mod[^,]* came to the front/, reason: "macOS, when Arc shows a page's question on its window" },
];
export const excuse = (result: Result): string | undefined =>
  result.outcome === "wrong" ? known.find((entry) => entry.name.test(result.name) && entry.answer.test(result.detail))?.reason : undefined;
