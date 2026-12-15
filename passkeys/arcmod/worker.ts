// ArcMod's side: stamps each request with the origin the browser reports and passes it to the native host.
import { HOST_NAME, parseFromChrome, parseToChrome, passkeyOrigin } from "../protocol";

let host: chrome.runtime.Port | undefined;
// Request ID → the page waiting for it. The open host port keeps this worker alive while it isn't empty.
const pages = new Map<string, chrome.runtime.Port>();

const reply = (id: string, message: object): void => {
  const page = pages.get(id);
  pages.delete(id);
  page?.postMessage(message);
  if (pages.size === 0) { host?.disconnect(); host = undefined; }
};

const connectHost = (): chrome.runtime.Port => {
  if (host !== undefined) return host;
  const opened = chrome.runtime.connectNative(HOST_NAME);
  opened.onMessage.addListener((message: unknown) => {
    const answer = parseFromChrome(message);
    if (answer !== undefined) reply(answer.id, answer);
  });
  opened.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message ?? "the passkey host stopped";
    if (host === opened) host = undefined;
    for (const id of pages.keys()) reply(id, { type: "result", id, outcome: { tag: "unavailable", reason } });
  });
  host = opened;
  return opened;
};

chrome.runtime.onConnect.addListener((page) => {
  const { sender } = page;
  const origin = passkeyOrigin(sender?.origin);
  if (sender?.id !== chrome.runtime.id || origin === undefined) { page.disconnect(); return; }
  const path = sender.url !== undefined && URL.canParse(sender.url) && new URL(sender.url).origin === origin ? new URL(sender.url).pathname : "/";
  page.onMessage.addListener((value: unknown) => {
    const message = parseToChrome(typeof value === "object" ? { ...value, origin, path } : value);
    if (message === undefined) return;
    if (message.type === "cancel") {
      if (pages.get(message.id) !== page) return;
      host?.postMessage(message);
      pages.delete(message.id);
      return;
    }
    pages.set(message.id, page);
    connectHost().postMessage(message);
  });
  page.onDisconnect.addListener(() => {
    for (const [id, owner] of pages) {
      if (owner !== page) continue;
      host?.postMessage({ type: "cancel", id });
      pages.delete(id);
    }
  });
});

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) void chrome.tabs.sendMessage(tab.id, "trigger", { frameId: 0 }).catch(() => undefined);
});
