// Chrome's side: opens a small window on the asking site, makes the passkey request there, and returns the answer.
import { HOST_NAME, parseToChrome, type Outcome, type PasskeyRequest } from "../protocol";
import { ceremony, type Attempt } from "./ceremony";

const SIZE = { width: 480, height: 620 };
const PAGE_LOAD_MS = 8000;
const REQUEST_MS = 5 * 60_000;

interface Active { readonly id: string; readonly cancelled: AbortController }
let host: chrome.runtime.Port | undefined;
let active: Active | undefined;

const notAllowed: Outcome = { tag: "error", name: "NotAllowedError", message: "The operation either timed out or was not allowed." };

const loaded = (tabId: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const finish = (settle: () => void): void => {
      chrome.tabs.onUpdated.removeListener(updated);
      clearTimeout(timer);
      signal.removeEventListener("abort", aborted);
      settle();
    };
    const updated = (id: number, change: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab): void => {
      if (id === tabId && change.status === "complete" && tab.url !== "about:blank") finish(resolve);
    };
    const aborted = (): void => finish(() => reject(new Error("cancelled")));
    // A slow page may still have the right origin, so try it anyway.
    const timer = setTimeout(() => finish(resolve), PAGE_LOAD_MS);
    chrome.tabs.onUpdated.addListener(updated);
    signal.addEventListener("abort", aborted);
  });

const attempt = async (tabId: number, request: PasskeyRequest): Promise<Attempt> => {
  // document IDs pin the script to the page that was checked, so a redirect can't swap it.
  const frame = await chrome.scripting.executeScript({ target: { tabId }, func: () => self.origin }).catch(() => []);
  const [page] = frame;
  if (page?.result !== request.origin) return { tag: "wrong-page" };
  const results = await chrome.scripting.executeScript({
    target: { tabId, documentIds: [page.documentId] }, func: ceremony, args: [request.kind, request.options, request.origin],
  }).catch(() => []);
  // No result: the window was closed or went elsewhere while asking.
  return results[0]?.result ?? notAllowed;
};

const run = async (request: PasskeyRequest, signal: AbortSignal): Promise<Outcome> => {
  // Any page on the exact origin works. robots.txt is small, runs none of the site's code and rarely redirects.
  const urls = [...new Set(["/robots.txt", "/.well-known/security.txt", request.path])].map((path) => new URL(path, request.origin).href);
  const { anchor } = request;
  const position = anchor === null ? {} : {
    left: Math.round(anchor.x + (anchor.width - SIZE.width) / 2), top: Math.round(anchor.y + Math.max(0, (anchor.height - SIZE.height) / 3)),
  };
  // Without a URL, Chrome doesn't report the new window's tab.
  const options = { type: "popup", focused: true, url: "about:blank", ...SIZE } as const;
  // Chrome refuses positions that are mostly off screen.
  const opened = await chrome.windows.create({ ...options, ...position }).catch(() => chrome.windows.create(options));
  const windowId = opened?.id;
  const tabId = opened?.tabs?.[0]?.id;
  if (windowId === undefined || tabId === undefined) return { tag: "unavailable", reason: "Chrome couldn't open a window" };
  const closed = new AbortController();
  const onRemoved = (id: number): void => { if (id === windowId) closed.abort(); };
  chrome.windows.onRemoved.addListener(onRemoved);
  const stop = AbortSignal.any([signal, closed.signal, AbortSignal.timeout(REQUEST_MS)]);
  const stopped = new Promise<Outcome>((resolve) => stop.addEventListener("abort", () => resolve(notAllowed), { once: true }));
  const ask = async (): Promise<Outcome> => {
    host?.postMessage({ type: "activate" });
    for (const url of urls) {
      const ready = loaded(tabId, stop);
      await Promise.all([chrome.tabs.update(tabId, { url }), ready]);
      const result = await attempt(tabId, request);
      if (result.tag !== "wrong-page") return result;
    }
    return { tag: "unavailable", reason: `Chrome couldn't open a page on ${request.origin}` };
  };
  try {
    return await Promise.race([ask().catch(() => notAllowed), stopped]);
  } finally {
    chrome.windows.onRemoved.removeListener(onRemoved);
    await chrome.windows.remove(windowId).catch(() => undefined);
  }
};

const handle = async (request: PasskeyRequest): Promise<void> => {
  const answer = (outcome: Outcome): void => host?.postMessage({ type: "result", id: request.id, outcome });
  if (active !== undefined) return answer({ tag: "unavailable", reason: "Chrome is already asking for a passkey" });
  const mine: Active = { id: request.id, cancelled: new AbortController() };
  active = mine;
  try { answer(await run(request, mine.cancelled.signal)); }
  catch (error) { answer({ tag: "unavailable", reason: String(error) }); }
  finally { active = undefined; }
};

// The open host port keeps this worker alive, so ArcMod can reach it whenever Chrome is running.
const connect = (): void => {
  if (host !== undefined) return;
  const opened = chrome.runtime.connectNative(HOST_NAME);
  host = opened;
  opened.onMessage.addListener((value: unknown) => {
    const message = parseToChrome(value);
    if (message?.type === "request") void handle(message);
    if (message?.type === "cancel" && active?.id === message.id) active.cancelled.abort();
  });
  opened.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    host = undefined;
    active?.cancelled.abort();
  });
};

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(() => { void chrome.alarms.create("reconnect", { periodInMinutes: 1 }); connect(); });
chrome.alarms.onAlarm.addListener(connect);
connect();
