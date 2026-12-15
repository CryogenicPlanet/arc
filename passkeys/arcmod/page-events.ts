// DOM events between page.ts (the page's world) and content.ts (the extension's world). The page can read and
// forge them, which gives it nothing new: it's the one asking, and content.ts and the worker decide its origin.
import type { Kind, Outcome, Rect } from "../protocol";
export const TO_EXTENSION = "arcmod-passkeys-ask";
export const TO_PAGE = "arcmod-passkeys-answer";

export type Ask =
  | { readonly type: "request"; readonly id: string; readonly kind: Kind; readonly options: string; readonly anchor: Rect }
  | { readonly type: "cancel"; readonly id: string }
  | { readonly type: "status"; readonly id: string };
export type Answer =
  | { readonly type: "result"; readonly id: string; readonly outcome: Outcome }
  | { readonly type: "status"; readonly id: string; readonly available: boolean }
  /** The toolbar button: run the passkey request the page is holding for autofill. */
  | { readonly type: "trigger" };

export const send = (name: string, message: Ask | Answer): void => {
  window.dispatchEvent(new CustomEvent(name, { detail: JSON.stringify(message) }));
};
export const receive = (name: string, handler: (message: unknown) => void): void =>
  window.addEventListener(name, (event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return;
    try { handler(JSON.parse(event.detail)); } catch { /* not one of ours */ }
  });
