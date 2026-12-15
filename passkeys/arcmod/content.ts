// Runs in the extension's world, between the page and the service worker.
import { parseFromChrome, parseToChrome } from "../protocol";
import { receive, send, TO_EXTENSION, TO_PAGE } from "./page-events";

let port: chrome.runtime.Port | undefined;
let cancelledByUser = false;

// Chrome's own rule for embedded pages needs the site's permission and shows both names. Only plain,
// same-site-all-the-way-up pages go to Chrome; others keep the browser's dialog.
const embeddedElsewhere = (): boolean => Array.from(window.location.ancestorOrigins).some((origin) => origin !== window.location.origin);
const unavailable = (id: string, reason: string): void => send(TO_PAGE, { type: "result", id, outcome: { tag: "unavailable", reason } });

const connect = (): chrome.runtime.Port => {
  if (port !== undefined) return port;
  const opened = chrome.runtime.connect({ name: "passkeys" });
  const pending = new Set<string>();
  opened.onMessage.addListener((message: unknown) => {
    const answer = parseFromChrome(message);
    if (answer === undefined) return;
    pending.delete(answer.id);
    if (answer.type === "result" && answer.outcome.tag === "error" && answer.outcome.name === "NotAllowedError") cancelledByUser = true;
    send(TO_PAGE, answer);
  });
  opened.onDisconnect.addListener(() => {
    port = undefined;
    for (const id of pending) unavailable(id, "ArcMod's passkey extension stopped");
  });
  const post = opened.postMessage.bind(opened);
  opened.postMessage = (message: unknown): void => {
    if (typeof message === "object" && message !== null && "id" in message && "type" in message && message.type === "request") pending.add(String(message.id));
    post(message);
  };
  port = opened;
  return opened;
};

receive(TO_EXTENSION, (value) => {
  // The page doesn't know its own trusted origin; the worker replaces this placeholder with the browser's answer.
  const message = parseToChrome(typeof value === "object" ? { ...value, origin: window.location.origin, path: window.location.pathname } : value);
  if (message === undefined) return;
  if (message.type === "request") {
    if (embeddedElsewhere()) return unavailable(message.id, "embedded in another site");
    if (document.visibilityState !== "visible") return unavailable(message.id, "page isn't visible");
    // After a cancel, a page can't keep opening Chrome by itself; it needs another click.
    if (cancelledByUser && !navigator.userActivation.isActive) {
      return send(TO_PAGE, { type: "result", id: message.id, outcome: { tag: "error", name: "NotAllowedError", message: "The operation either timed out or was not allowed." } });
    }
    cancelledByUser = false;
  }
  try { connect().postMessage(message); } catch { if (message.type === "request") unavailable(message.id, "ArcMod's passkey extension was reloaded"); }
});

chrome.runtime.onMessage.addListener((message: unknown) => {
  if (message === "trigger") send(TO_PAGE, { type: "trigger" });
});
