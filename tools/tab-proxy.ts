// Shows a DevTools client (Playwright) only the tabs it opened, on a connection to the browser a person is using.
//
// Without this, Playwright attaches to every open tab as soon as it connects. The browser's own connection stays on our
// side of the proxy: commands go through only if they're on the lists below and about the client's own tabs, and events
// about anything else are dropped. tools/playwright-arcmod.ts runs it.
//
// The arcmod command can also use the person's own tabs. That goes through functions here (borrow and the ones after it),
// which no DevTools message can call, so Playwright still can't. Such a tab never gets into the list of the client's
// own, which are closed in the end.
import { randomUUID } from "node:crypto";

export type Json = Readonly<Record<string, unknown>>;
export const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => typeof value === "string" ? value : "";

// What Playwright sends to a page, a frame or a worker, minus what reaches past it:
//   Browser.*, Storage.*, Network.*Cookies, Network.clearBrowserCache   the whole browser or profile
//   Debugger.*, Profiler.*, Tracing.*                                   also shows extensions' scripts, or every tab
//   Security.setIgnoreCertificateErrors                                 these tabs have real logins
//   Emulation.setLocaleOverride, Emulation.setTimezoneOverride          every tab that shares the page's process
const allowed: ReadonlySet<string> = new Set([
  "CSS.disable", "CSS.enable", "CSS.getStyleSheetText",
  "DOM.describeNode", "DOM.disable", "DOM.enable", "DOM.getBoxModel", "DOM.getContentQuads", "DOM.getFrameOwner", "DOM.resolveNode",
  "DOM.scrollIntoViewIfNeeded", "DOM.setFileInputFiles",
  "Emulation.setDefaultBackgroundColorOverride", "Emulation.setDeviceMetricsOverride", "Emulation.setEmulatedMedia",
  "Emulation.setFocusEmulationEnabled", "Emulation.setGeolocationOverride",
  "Emulation.setScriptExecutionDisabled", "Emulation.setTouchEmulationEnabled", "Emulation.setUserAgentOverride",
  "Fetch.continueRequest", "Fetch.continueWithAuth", "Fetch.disable", "Fetch.enable", "Fetch.failRequest", "Fetch.fulfillRequest",
  "HeapProfiler.collectGarbage", "IO.close", "IO.read",
  "Input.dispatchDragEvent", "Input.dispatchKeyEvent", "Input.dispatchMouseEvent", "Input.dispatchTouchEvent", "Input.insertText", "Input.setInterceptDrags",
  "Inspector.enable", "Log.enable",
  "Network.emulateNetworkConditions", "Network.emulateNetworkConditionsByRule", "Network.enable", "Network.getResponseBody",
  "Network.loadNetworkResource", "Network.setBypassServiceWorker", "Network.setCacheDisabled", "Network.setExtraHTTPHeaders",
  "Page.addScriptToEvaluateOnNewDocument", "Page.captureScreenshot", "Page.close", "Page.createIsolatedWorld", "Page.enable", "Page.getFrameTree",
  "Page.getLayoutMetrics", "Page.getNavigationHistory", "Page.handleJavaScriptDialog", "Page.navigate", "Page.navigateToHistoryEntry",
  "Page.printToPDF", "Page.reload", "Page.removeScriptToEvaluateOnNewDocument", "Page.screencastFrameAck", "Page.setBypassCSP",
  "Page.setFontFamilies", "Page.setInterceptFileChooserDialog", "Page.setLifecycleEventsEnabled", "Page.startScreencast", "Page.stopLoading", "Page.stopScreencast",
  "Runtime.addBinding", "Runtime.callFunctionOn", "Runtime.disable", "Runtime.enable", "Runtime.evaluate", "Runtime.getProperties",
  "Runtime.releaseObject", "Runtime.runIfWaitingForDebugger",
]);

// What arcmod's driver needs in a tab of the person's, and no more. None of it changes the page for longer than the
// session, except for what the client does there on purpose.
const allowedInBorrowed: ReadonlySet<string> = new Set([
  "DOM.describeNode", "DOM.getBoxModel", "DOM.getContentQuads", "DOM.getFrameOwner", "DOM.resolveNode", "DOM.scrollIntoViewIfNeeded", "DOM.setFileInputFiles",
  "Emulation.setFocusEmulationEnabled", "Input.dispatchKeyEvent", "Input.dispatchMouseEvent", "Input.insertText",
  "Network.disable", "Network.enable", "Page.captureScreenshot", "Page.createIsolatedWorld", "Page.enable", "Page.getFrameTree", "Page.getLayoutMetrics",
  "Page.getNavigationHistory", "Page.setInterceptFileChooserDialog", "Runtime.callFunctionOn", "Runtime.enable", "Runtime.evaluate", "Runtime.releaseObject",
]);
// These take the page away from the person. Each needs a permission of its own (allowOnce), so that nothing but the
// command for it can do that.
export type Leaving = "Page.navigate" | "Page.navigateToHistoryEntry" | "Page.reload" | "Page.close";
const leaving: ReadonlySet<string> = new Set<Leaving>(["Page.navigate", "Page.navigateToHistoryEntry", "Page.reload", "Page.close"]);

// Pages of extensions and of the browser itself can reach every tab, so an agent's tab may only show ordinary ones.
// about:settings and the like are other names for the browser's pages, and the Web Store may turn extensions off.
const ordinaryAddress = /^(?:$|:$|(?:https?|data|chrome-error):|blob:(?:https?:|null\/)|about:(?:blank|srcdoc)(?:[?#]|$))/i;
const webStore = /^(?:blob:)?https?:\/\/(?:[^/?#]*@)?(?:chromewebstore\.google\.com\.?|chrome\.google\.com\.?(?::\d+)?\/webstore)(?:[/:?#]|$)/i;
// As the browser reads it: "https:/\\CHROMEWEBSTORE.google.com" is the Web Store too.
export const ordinaryPage = (address: string): boolean => [address, URL.parse(address)?.href ?? address].every((form) => ordinaryAddress.test(form) && !webStore.test(form));
// Where a script runs. A blank frame inside an extension's page has an ordinary address, but the extension's origin.
const privilegedOrigin = /^(?:chrome(?!-error)[\w-]*|devtools|isolated-app|file):/i;

// A script for new pages runs before anyone can tell what page it is, also in an extension's, with the extension's
// powers. So it looks for itself first. Declarations stay in the block; outside it they'd replace the page's functions.
const onOrdinaryPages = (source: string): string =>
  `if (${ordinaryAddress}.test(location.href) && !${webStore}.test(location.href) && !${privilegedOrigin}.test(self.origin)) {\n${source}\n}`;

// The address of a link that opens another app.
const otherApp = /^(?!(?:https?|data|blob|about|javascript|file|filesystem|arc|devtools|chrome[\w-]*):)([a-z][a-z0-9+.-]*):/i;

// ArcMod shows a page's dialogs as a sheet on the person's window, whatever tab they come from, and the sheet stays
// there after Playwright answers. So these tabs answer their own dialogs, with Cancel, and say so in the console.
const answerDialogs = `(() => {
  const answer = (name, value, how) => { window[name] = () => { console.warn(name + "() was " + how + ": dialogs aren't shown, they would cover the window of the person using this browser. To answer differently, replace window." + name + " first."); return value; }; };
  answer("alert", undefined, "closed");
  answer("confirm", false, "answered Cancel");
  answer("prompt", null, "answered Cancel");
  answer("print", undefined, "ignored");
  // Picture-in-picture floats above every window, so a page could show a sign-in form over the person's own tab.
  const refuse = (owner, name) => {
    if (!owner || !(name in owner)) return;
    const Refusal = DOMException, refused = Promise.reject.bind(Promise);
    Object.defineProperty(owner, name, { configurable: false, writable: false, value() { return refused(new Refusal("Picture-in-picture was refused: it would cover the windows of the person using this browser", "NotAllowedError")); } });
  };
  refuse(window.DocumentPictureInPicture?.prototype, "requestWindow");
  refuse(window.HTMLVideoElement?.prototype, "requestPictureInPicture");
  // The script below stops such a link, but the agent doesn't see what it writes to the console.
  window.navigation?.addEventListener("navigate", (event) => {
    const [, scheme] = ${otherApp}.exec(event.destination.url) ?? [];
    if (scheme !== undefined && event.cancelable) console.warn("The link to " + scheme + ": was ignored: it opens another app, and ArcMod would ask the person using this browser about it");
  });
  // The page's own handlers run, for example to save a draft, but can't make the browser ask "Leave site?".
  window.addEventListener("beforeunload", (event) => {
    event.preventDefault = () => undefined;
    Object.defineProperty(event, "returnValue", { get: () => "", set: () => undefined });
    const handler = window.onbeforeunload;
    if (!handler) return;
    window.onbeforeunload = null;
    setTimeout(() => { window.onbeforeunload = handler; });
    handler.call(window, event);
  }, true);
  // A pop-up that the proxy opens can't take a form's contents along, so the answer comes in this tab.
  const keepHere = (form, button) => {
    const setting = (name) => (button?.getAttribute("form" + name) ?? form.getAttribute(name) ?? "").toLowerCase();
    const target = setting("target") || document.querySelector("base[target]")?.getAttribute("target")?.toLowerCase() || "_self";
    if (setting("method") !== "post" || ["_self", "_parent", "_top"].includes(target)) return;
    if ([...document.querySelectorAll("iframe, frame")].some((frame) => frame.name.toLowerCase() === target)) return;
    button?.removeAttribute("formtarget");
    form.setAttribute("target", "_self");
  };
  window.addEventListener("submit", (event) => { keepHere(event.target, event.submitter); }, true);
  const { submit } = HTMLFormElement.prototype;
  HTMLFormElement.prototype.submit = function () { keepHere(this); submit.call(this); };
})()`;

// A page can still get the browser's own functions from a pop-up, which no script of ours reaches in time. So this runs in
// a script world that the page can't touch, and closes what they open. A video that isn't in the page gives no sign that
// it left, so the proxy also calls this from outside.
const closeFloating = `(() => {
  const close = () => {
    window.documentPictureInPicture?.window?.close();
    document.exitPictureInPicture().catch(() => undefined);
  };
  window.documentPictureInPicture?.addEventListener("enter", close);
  window.addEventListener("enterpictureinpicture", close, true);
  globalThis.closeFloating = close;
  // For a link that opens another app, ArcMod asks on the person's window, whatever tab it's in. This stops the page's own
  // links and scripts. It hears nothing of a server's redirect, a new frame or tab that starts at such an address, or
  // another site's frame that moves the page.
  window.navigation?.addEventListener("navigate", (event) => { if (event.cancelable && ${otherApp}.test(event.destination.url)) event.preventDefault(); });
})()`;
// How often, once a page has tried to open a pop-up.
const sweepEvery = 500;

// Network events carry the site's cookies, also the ones that scripts in the page can't read.
export const withoutCookies = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.filter((item) => !(isRecord(item) && cookieHeader.test(text(item.name)))).map(withoutCookies);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !cookieHeader.test(key) && !/^(?:requestH|h)eadersText$/.test(key))
    .map(([key, part]) => [key, /^(?:associated|blocked|exempted)Cookies$/.test(key) ? [] : withoutCookies(part)]));
};
const nodeNumbers = (value: unknown): readonly number[] => Array.isArray(value) ? value.flatMap(nodeNumbers) : !isRecord(value) ? []
  : Object.entries(value).flatMap(([key, part]) => key === "backendNodeId" && typeof part === "number" ? [part] : nodeNumbers(part));
const cookieHeader = /^(?:set-)?cookie$/i;
const cookieless = (params: Json): Json => { const cleaned = withoutCookies(params); return isRecord(cleaned) ? cleaned : {}; };

const noWindow = "No ArcMod window is open. Ask the user to open one (File > New Window), then try again";
class Refusal extends Error { constructor(message: string, readonly code = -32000) { super(message); } }
const refusal = (method: string): Refusal => new Refusal(/cookie/i.test(method)
  ? `${method} was refused: cookies belong to the whole browser, and this connection only controls the tabs it opened`
  : `${method} was refused: this connection only controls the tabs it opened, in a browser someone is using`);
const noContext = (): Refusal => new Refusal("Cannot find context with specified id");
// How long ArcMod gets to open a pop-up itself.
const popupWait = 250;
const noTarget = (): Refusal => new Refusal("No target with given id found");

export interface Client { readonly send: (message: Json) => void }
interface Session {
  readonly client: Client;
  readonly target: string;
  readonly parent: string | undefined;
  // Script contexts of the page itself: their number, and the id that no other context ever gets. Extensions' content
  // scripts run in contexts of their own.
  readonly contexts: Map<number, string>;
  // Contexts of closeFloating, by the same number and id.
  readonly guards: Map<number, string>;
  // Requests that wait for the client's answer.
  readonly paused: Set<string>;
  // Elements and streams that the browser named to this session. Their numbers count for a whole process, which can
  // also hold one of the person's tabs.
  readonly nodes: Set<number>;
  readonly streams: Set<string>;
  // Scripts for new pages that the client added. The others are the proxy's own.
  readonly scripts: Set<string>;
  readonly isWorker: boolean;
  // In a tab of the person's.
  readonly isBorrowed: boolean;
  // While an element is being looked up by number.
  readonly lookup: { current?: Promise<unknown> | undefined };
}
// What macOS's own editing keys do. Everything else, such as copy, paste, yank or print, reaches past
// the page.
const editing = /^(?:selectAll|undo|redo|cancel|cancelOperation|complete|transpose|centerSelectionInVisibleArea|selectNextKeyView|selectPreviousKeyView|(?:move|scroll|page|delete|insert)[A-Z]\w*|delete):?$/;
interface Work { readonly resolve: (result: Json) => void; readonly reject: (error: Refusal) => void }

// What a session keeps when its connection to the browser is lost: the tabs left open, and the profile they're in.
export interface Kept { readonly tabs: readonly string[]; readonly profile: string | undefined }

// Where a tab goes. Without anything, it's an ordinary tab in the window the person used last.
export interface Place {
  // An incognito window of ArcMod's that the client gets for itself, or the one named here.
  readonly incognito?: boolean;
  // A private session of the client's own, without a window.
  readonly headless?: boolean;
  // Another profile, by the browser's ID for it, or exactly this window.
  readonly profile?: string;
  readonly window?: number;
}
// The windows an agent's tab can go to, the last used first, and the profiles in use. One Arc window with Spaces of two
// profiles is in here twice, with the same `shared`.
export interface OpenProfile { readonly id: string; readonly folder: string; readonly name: string }
export interface OpenWindow { readonly id: number; readonly shared: string; readonly profile: string; readonly isIncognito: boolean; readonly isFront: boolean; readonly size: string }
// A tab that isn't the client's own, with what its page says of itself.
export interface OtherTab { readonly id: string; readonly title: string; readonly url: string; readonly window: number | undefined }

export interface TabProxy {
  // Call first: the browser starts to report new tabs, which is how a pop-up of an agent's tab is noticed. Closes the
  // tabs that a lost connection left behind.
  readonly start: (kept?: Kept) => Promise<void>;
  readonly fromBrowser: (message: Json) => void;
  readonly fromClient: (client: Client, message: Json) => Promise<void>;
  // Where the client's next tab goes. No page and no message of the client's can say this.
  readonly placeNext: (client: Client, place: Place) => void;
  // `front`: the page in ArcMod's front window of any kind, or "" if there's none. Undefined if this ArcMod can't tell.
  readonly windows: () => Promise<{ readonly windows: readonly OpenWindow[]; readonly profiles: readonly OpenProfile[]; readonly front: string | undefined }>;
  // The loaded tabs that aren't the client's own, and how many of them show pages that no agent may use. It attaches to none.
  readonly others: (client: Client) => Promise<{ readonly tabs: readonly OtherTab[]; readonly closedOff: number }>;
  // Lets the client use one of those until it gives it back. The tab stays the person's.
  readonly borrow: (client: Client, target: string) => Promise<void>;
  readonly giveBack: (client: Client, target: string) => void;
  // The next such message about a borrowed tab goes through, and only that one.
  readonly allowOnce: (client: Client, target: string, method: Leaving) => void;
  // One of ArcMod's own actions, such as showing a Space, with Arc's IDs. No message of a client's can ask for one.
  readonly call: (action: string, given: Json) => Promise<Json>;
  // From now on, tells of what happens in ArcMod itself.
  readonly listen: (hear: (event: string, data: Json) => void) => Promise<void>;
  // Closes the client's tabs, and gives back what it borrowed.
  readonly leave: (client: Client) => Promise<void>;
  // The connection to the browser is gone.
  readonly browserGone: () => Kept;
}

// What a client may do beyond that, if anything.
export interface TabProxyOptions {
  // The real path of a file the client may put into a page, if it may.
  readonly uploadable?: (path: string) => string | undefined;
  // Whether a text parses as one whole script. Without this, a client can't add scripts to new pages: one that isn't
  // whole could close the block around it early.
  readonly isWholeScript?: (source: string) => boolean;
}
export const createTabProxy = (toBrowser: (message: Json) => boolean, { uploadable = () => undefined, isWholeScript = () => false }: TabProxyOptions = {}): TabProxy => {
  const ids = { next: 0 };
  const waiting = new Map<number, Work>();
  const tabs = new Map<string, Client>();
  const sessions = new Map<string, Session>();
  // Tabs of the person's that a client uses, and what it may do to each once. Never in `tabs`: those get closed.
  const borrowed = new Map<string, { readonly client: Client; readonly once: Set<string> }>();
  // Tabs being opened, so that a client that leaves meanwhile doesn't leave one behind.
  const opening = new Map<Promise<unknown>, Client>();
  const left = new WeakSet<Client>();
  // The first tab decides. Another profile has other logins, so tabs don't move there when the person does.
  const profile: { id?: string } = {};
  // Pop-ups that a page asked for, until it's clear whether ArcMod opens them.
  const popups = new Set<{ readonly client: Client; readonly opener: string; opened: boolean }>();
  // The page that asked for a pop-up the proxy opened.
  const openers = new Map<string, string>();
  // Goes before the names of the agent's own script worlds. Without it, a world could have the same name as someone else's.
  const worldTag = `agent-${randomUUID()}-`;
  const guardWorld = `guard-${randomUUID()}`;
  // Clients whose pages tried to open a pop-up, and what keeps closing floating windows for them.
  const sweeps = new Map<Client, ReturnType<typeof setInterval>>();
  // Clients that did something since the last pop-up. As in a browser, one click opens one pop-up.
  const acted = new WeakSet<Client>();

  const places = new Map<Client, Place>();
  const heard: { by?: (event: string, data: Json) => void } = {};
  // Where the tabs went, for the pop-ups they open.
  const placed = new Map<string, Place>();
  // A client's own private session. It has nothing of the person's, also not of their incognito windows. Its tabs have no
  // window: Chromium would draw a bare one of its own.
  const privateSessions = new Map<Client, Promise<string>>();
  // The incognito window that was opened for a client.
  const ownWindows = new Map<Client, number>();

  const ask = (method: string, params: Json = {}, sessionId?: string): Promise<Json> => new Promise((resolve, reject) => {
    const id = ids.next += 1;
    waiting.set(id, { resolve, reject });
    if (toBrowser({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })) return;
    waiting.delete(id);
    reject(new Refusal("the browser is gone"));
  });
  // The first is what an engine without the actions says, the second one in an ArcMod without them.
  const forArcMod = (method: string, params?: Json): Promise<Json> => ask(method, params).catch((error: unknown) => {
    throw error instanceof Refusal && (error.code === -32601 || error.message === "ArcMod's actions aren't available") ? new Refusal("This ArcMod can't be used that way yet. It needs a newer version") : error;
  });
  const quietly = (method: string, params?: Json, sessionId?: string): void => { ask(method, params, sessionId).catch(() => undefined); };

  // Forgets a session and the ones below it, such as a page's frames.
  const forget = (sessionId: string): void => {
    sessions.delete(sessionId);
    for (const [id, session] of sessions) if (session.parent === sessionId) forget(id);
  };
  // `stays` says that the tab is still there: with a page that can't be used, or only the connection to it ended.
  const detachedEvent = (sessionId: string, session: Session, stays?: "page" | "connection"): Json => ({
    method: "Target.detachedFromTarget", params: { sessionId, targetId: session.target, ...(stays === undefined ? {} : { stays }) }, ...(session.parent === undefined ? {} : { sessionId: session.parent }),
  });
  // Takes a page or frame away from the client: it went to a page that isn't an ordinary one.
  const takeAway = (target: string): void => {
    if (borrowed.has(target)) { letGo(target); return; }
    for (const [id, session] of sessions) {
      if (session.target !== target) continue;
      forget(id);
      if (session.parent !== undefined) quietly("Target.detachFromTarget", { sessionId: id }, session.parent);
      session.client.send(detachedEvent(id, session));
    }
    const client = tabs.get(target);
    if (client === undefined) return;
    tabs.delete(target);
    quietly("Target.closeTarget", { targetId: target });
    void endPrivate(client);
  };
  // Ends the client's use of a tab of the person's. The tab stays as it is.
  const letGo = (target: string): void => {
    borrowed.delete(target);
    for (const [id, session] of sessions) {
      if (session.target !== target || session.parent !== undefined) continue;
      forget(id);
      quietly("Target.detachFromTarget", { sessionId: id });
      session.client.send(detachedEvent(id, session, "page"));
    }
  };
  // Returns the session, unless the client has left.
  const adopt = async (client: Client, target: string): Promise<string | undefined> => {
    tabs.set(target, client);
    if (left.has(client)) { quietly("Target.closeTarget", { targetId: target }); return undefined; }
    return text((await ask("Target.attachToTarget", { targetId: target, flatten: true })).sessionId);
  };

  const startPrivate = async (): Promise<string> => {
    const { browserContextId } = await ask("Target.createBrowserContext", { disposeOnDetach: true });
    if (typeof browserContextId !== "string") throw new Refusal("the browser didn't start a private session");
    return browserContextId;
  };
  // Ends a private session without tabs, and with it its cookies and everything else it kept.
  const endPrivate = async (client: Client): Promise<void> => {
    const isUsed = [...placed].some(([target, { headless }]) => headless === true && tabs.get(target) === client) || [...opening.values()].includes(client);
    const session = privateSessions.get(client);
    if (session === undefined || isUsed) return;
    privateSessions.delete(client);
    await session.then(async (browserContextId) => await ask("Target.disposeBrowserContext", { browserContextId })).catch(() => undefined);
  };
  const tooOld = (error: unknown): never => {
    // The second is what the first engine with windows says.
    const isOld = error instanceof Refusal && (error.code === -32601 || error.message === "incognito needs a windowId");
    throw isOld ? new Refusal("This ArcMod can't open an incognito window for an agent yet. It needs a newer version. Add headless for a tab without a window, or use a window that the user opened") : error;
  };
  // The client's own incognito window, as long as a tab of the client's is in it, or else a new one.
  const createIncognito = async (client: Client, url: string): Promise<{ readonly targetId: string; readonly place: Place }> => {
    const own = ownWindows.get(client);
    if (own !== undefined && [...placed].some(([target, { window }]) => window === own && tabs.get(target) === client)) {
      const place = { incognito: true, window: own };
      return { targetId: await createTarget(client, url, place), place };
    }
    // An engine that doesn't know incognito leaves the word out, and would open an ordinary window.
    await ask("Target.getArcModWindows").catch(tooOld);
    const { targetId } = await ask("Target.createTarget", { url, background: true, newWindow: true, incognito: true }).catch(tooOld);
    if (typeof targetId !== "string") throw new Refusal("the browser didn't open a window");
    const { windowId } = await ask("Browser.getWindowForTarget", { targetId });
    if (typeof windowId !== "number") throw new Refusal("the browser didn't say which window it opened");
    ownWindows.set(client, windowId);
    return { targetId, place: { incognito: true, window: windowId } };
  };
  const createTarget = async (client: Client, url: string, place: Place): Promise<string> => {
    if (place.headless === true) {
      const session = privateSessions.get(client) ?? startPrivate();
      privateSessions.set(client, session);
      const browserContextId = await session.catch((error: unknown) => { privateSessions.delete(client); throw error; });
      const { targetId } = await ask("Target.createTarget", { url, browserContextId, hidden: true });
      if (typeof targetId !== "string") throw new Refusal("the browser didn't open a tab");
      return targetId;
    }
    if (place.window !== undefined || place.profile !== undefined) {
      const where = { ...(place.profile === undefined ? {} : { browserContextId: place.profile }), ...(place.window === undefined ? {} : { windowId: place.window }), ...(place.incognito === true ? { incognito: true } : {}) };
      const { targetId } = await ask("Target.createTarget", { url, background: true, newWindow: false, ...where });
      if (typeof targetId !== "string") throw new Refusal("the browser didn't open a tab");
      return targetId;
    }
    if (profile.id === undefined) {
      const { defaultBrowserContextId } = await ask("Target.getBrowserContexts");
      if (typeof defaultBrowserContextId !== "string") throw new Refusal("the browser didn't say which profile is in use");
      profile.id ??= defaultBrowserContextId;
    }
    // newWindow: without a window, ArcMod would come to the front with a bare Chrome one.
    const { targetId } = await ask("Target.createTarget", { url, background: true, newWindow: false, browserContextId: profile.id }).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : "";
      if (/no browser is open/i.test(reason)) throw new Refusal(noWindow);
      if (/browser context/i.test(reason)) throw new Refusal("The user switched to another ArcMod profile, with other logins. This session only opens tabs in the profile it started in. Ask the user to go back to it, then try again");
      throw error;
    });
    if (typeof targetId !== "string") throw new Refusal("the browser didn't open a tab");
    return targetId;
  };

  const openTab = async (client: Client, params: Json, place: Place, popup?: { readonly opener: string; readonly url: string }): Promise<Json> => {
    if (params.browserContextId !== undefined) throw refusal("Target.createTarget in another profile");
    const address = text(params.url) || "about:blank";
    if (!ordinaryPage(address)) throw new Refusal(`${address} was refused: an agent's tab can only open web pages`);
    const made = place.incognito === true && place.headless !== true && place.window === undefined ? await createIncognito(client, address) : { targetId: await createTarget(client, address, place), place };
    const { targetId } = made;
    placed.set(targetId, made.place);
    if (popup !== undefined) openers.set(targetId, popup.opener);
    const sessionId = await adopt(client, targetId);
    if (popup === undefined || sessionId === undefined) return { targetId };
    // Nobody says which frame asked, and an advertisement's or a sandboxed one is no reason to trust the address. So the
    // site is told that some page sent it there, and gets no cookies it reserves for its own pages (SameSite=Strict).
    await ask("Runtime.evaluate", { expression: `location.href = ${JSON.stringify(popup.url)}` }, sessionId);
    return { targetId };
  };
  const newTab = async (client: Client, params: Json, popup?: { readonly opener: string; readonly url: string }): Promise<Json> => {
    const place = popup === undefined ? places.get(client) ?? {} : placed.get(popup.opener);
    // Without its opener, it's unknown which logins it may have.
    if (place === undefined) return {};
    if (popup === undefined) places.delete(client);
    const work = openTab(client, params, place, popup);
    opening.set(work, client);
    try { return await work; } finally {
      opening.delete(work);
      void endPrivate(client);
    }
  };
  // ArcMod drops the pop-ups of a tab that isn't on screen, so the proxy opens them, in the background. If the person is
  // looking at the agent's tab, ArcMod opens the pop-up itself.
  const openPopup = async (sessionId: string, { client }: Session, url: string): Promise<void> => {
    const opener = pageOf(sessionId);
    const popup = { client, opener, opened: false };
    popups.add(popup);
    await new Promise((resolve) => { setTimeout(resolve, popupWait); });
    popups.delete(popup);
    if (popup.opened || left.has(client)) return;
    await newTab(client, { url: "about:blank" }, { opener, url });
  };
  // The page that a session belongs to: itself, or the one around a frame.
  const pageOf = (sessionId: string): string => {
    const session = sessions.get(sessionId);
    return session?.parent === undefined ? session?.target ?? "" : pageOf(session.parent);
  };
  // Takes in a new tab that an agent's page opened. The browser says which page that was, also for a link that doesn't
  // tell the new page (noopener). The address proves nothing: the person can open the same one.
  const adoptPopup = (info: Json): void => {
    const target = text(info.targetId);
    const opener = text(info.openerId);
    const client = tabs.get(opener);
    if (info.type !== "page" || tabs.has(target) || borrowed.has(target) || client === undefined) return;
    const found = [...popups].find((popup) => !popup.opened && popup.opener === opener);
    if (found !== undefined) found.opened = true;
    openers.set(target, opener);
    placed.set(target, placed.get(opener) ?? {});
    adopt(client, target).catch(() => { tabs.delete(target); });
  };

  const sweep = (client: Client): void => {
    if (sweeps.has(client) || left.has(client)) return;
    sweeps.set(client, setInterval(() => {
      for (const [sessionId, session] of sessions) {
        if (session.client !== client) continue;
        for (const uniqueContextId of session.guards.values()) quietly("Runtime.evaluate", { expression: "closeFloating()", uniqueContextId }, sessionId);
      }
    }, sweepEvery));
  };

  const forBrowser = async (client: Client, method: string, params: Json): Promise<Json> => {
    const target = text(params.targetId);
    const own = tabs.get(target) === client;
    switch (method) {
      case "Browser.getVersion": return await ask(method);
      // The real one would attach to every tab, and stop each new one until Playwright lets it run.
      case "Target.setAutoAttach": return {};
      case "Target.getTargetInfo":
        if (target !== "" && !own) throw noTarget();
        return await ask(method, target === "" ? {} : { targetId: target });
      case "Target.getTargets": {
        const { targetInfos } = await ask(method);
        return { targetInfos: (Array.isArray(targetInfos) ? targetInfos : []).filter((info: unknown) => isRecord(info) && tabs.get(text(info.targetId)) === client) };
      }
      case "Target.createTarget": return await newTab(client, params);
      case "Target.closeTarget":
        if (!own) throw noTarget();
        return await ask(method, { targetId: target });
      case "Target.detachFromTarget": {
        const session = sessions.get(text(params.sessionId));
        if (session?.client !== client || session.parent !== undefined) throw noTarget();
        return await ask(method, { sessionId: params.sessionId });
      }
      default: throw refusal(method);
    }
  };

  const forPage = async (sessionId: string, session: Session, method: string, params: Json): Promise<Json> => {
    // The person's tab stays the one on screen. Pages think they have focus anyway (setFocusEmulationEnabled).
    if (method === "Page.bringToFront") return {};
    if (method === "Target.setAutoAttach") {
      // Nothing in the person's tab waits for an agent.
      return await ask(method, { autoAttach: params.autoAttach === true, waitForDebuggerOnStart: params.waitForDebuggerOnStart === true && !session.isBorrowed, flatten: true }, sessionId);
    }
    if (method === "Target.detachFromTarget") {
      if (sessions.get(text(params.sessionId))?.parent !== sessionId) throw noTarget();
      return await ask(method, { sessionId: params.sessionId }, sessionId);
    }
    if (session.isBorrowed && leaving.has(method)) {
      if (borrowed.get(pageOf(sessionId))?.once.delete(method) !== true) throw new Refusal(`${method} was refused: this tab is the user's, and no command asked for it`);
    } else if (!(session.isBorrowed ? allowedInBorrowed : allowed).has(method)) throw refusal(method);
    if (method === "Page.navigate" || method === "Network.loadNetworkResource") {
      if (!ordinaryPage(text(params.url))) throw new Refusal(`${text(params.url)} was refused: an agent's tab can only open web pages`);
    }
    // The clipboard is the person's. Page scripts need a permission to read it; this wouldn't.
    if (params.commands !== undefined && !(Array.isArray(params.commands) && params.commands.every((command) => editing.test(text(command))))) {
      throw new Refusal("Only plain editing keys work. Copy, cut and paste were refused: the clipboard belongs to the person using this browser. Type the text instead");
    }
    // Without a context, or with one it wasn't told about, a script could run as one of the person's extensions. The ids
    // of objects are easy to guess, and name their context too: <isolate>.<context>.<number>.
    const { contextId, executionContextId, ...others } = params;
    if (contextId !== undefined && executionContextId !== undefined) throw noContext();
    const context = contextId ?? executionContextId;
    const unique = typeof context === "number" ? session.contexts.get(context) : undefined;
    if (params.uniqueContextId !== undefined || (unique === undefined && (context !== undefined || method === "Runtime.evaluate" || method === "DOM.resolveNode"))) throw noContext();
    const objects = [params, ...(Array.isArray(params.arguments) ? params.arguments : [])].flatMap((part: unknown) => isRecord(part) && part.objectId !== undefined ? [text(part.objectId)] : []);
    if (method !== "Runtime.releaseObject" && !objects.every((id) => session.contexts.has(Number(id.split(".")[1])))) throw noContext();
    // The number of an element can also name one in the person's tab, if both pages share a process.
    if (params.nodeId !== undefined || (params.backendNodeId !== undefined && (method !== "DOM.resolveNode" || typeof params.backendNodeId !== "number" || !session.nodes.has(params.backendNodeId)))) {
      throw new Refusal("No node with given id found");
    }
    while (objects.length > 0 && session.lookup.current !== undefined) await session.lookup.current;
    if (/^(?:Input\.dispatch|Runtime\.(?:evaluate|callFunctionOn)$)/.test(method)) acted.add(session.client);
    switch (method) {
      // The browser holds a command back while a page is being replaced. By then the number can be another script's.
      case "Runtime.evaluate":
      case "Runtime.callFunctionOn":
        if (unique === undefined) return await ask(method, params, sessionId);
        return await ask(method, { ...others, uniqueContextId: unique }, sessionId).catch((error: unknown) => {
          throw error instanceof Error && /uniqueContextId/.test(error.message) ? noContext() : error;
        });
      // This one only takes the number of a context, so a page that's replaced meanwhile can get the command. Then the
      // element is dropped before the client can use it.
      case "DOM.resolveNode": {
        const work = ask(method, { backendNodeId: params.backendNodeId, executionContextId: context, ...(params.objectGroup === undefined ? {} : { objectGroup: params.objectGroup }) }, sessionId).then((result) => {
          if (typeof context === "number" && session.contexts.get(context) === unique && typeof params.backendNodeId === "number" && session.nodes.has(params.backendNodeId)) return result;
          if (isRecord(result.object) && result.object.objectId !== undefined) quietly("Runtime.releaseObject", { objectId: result.object.objectId }, sessionId);
          throw noContext();
        });
        const lookup = work.catch(() => undefined).then(() => { if (session.lookup.current === lookup) session.lookup.current = undefined; });
        session.lookup.current = lookup;
        return await work;
      }
      case "DOM.describeNode":
      case "DOM.getFrameOwner": {
        const result = await ask(method, params, sessionId);
        for (const id of nodeNumbers(result)) session.nodes.add(id);
        return result;
      }
      // Without its events, nobody says when a context is gone.
      case "Runtime.disable":
        session.contexts.clear();
        break;
      case "Runtime.addBinding": return await ask(method, { name: params.name }, sessionId);
      case "Page.createIsolatedWorld": return await ask(method, { ...params, worldName: `${worldTag}${text(params.worldName)}` }, sessionId);
      case "IO.read":
      case "IO.close":
        if (!session.streams.has(text(params.handle))) throw new Refusal("Invalid stream handle");
        break;
      case "Page.printToPDF": {
        const result = await ask(method, params, sessionId);
        if (typeof result.stream === "string") session.streams.add(result.stream);
        return result;
      }
      case "Page.addScriptToEvaluateOnNewDocument": {
        const source = text(params.source);
        const checked = source === "" ? "" : onOrdinaryPages(source);
        if (!isWholeScript(source) || !isWholeScript(checked)) throw new Refusal("The script was refused: it doesn't parse");
        const added = await ask(method, { source: checked, ...(params.worldName === undefined ? {} : { worldName: `${worldTag}${text(params.worldName)}` }), runImmediately: params.runImmediately === true }, sessionId);
        session.scripts.add(text(added.identifier));
        return added;
      }
      case "Page.removeScriptToEvaluateOnNewDocument":
        if (!session.scripts.has(text(params.identifier))) throw new Refusal("Script not found");
        break;
      case "Page.reload":
        if (params.scriptToEvaluateOnLoad !== undefined) throw refusal("Page.reload with a script");
        break;
      // This one takes a picture of the window, with whatever tab the person is looking at.
      case "Page.captureScreenshot":
        if (params.fromSurface !== undefined && params.fromSurface !== true) throw refusal("A picture of the window");
        break;
      case "DOM.setFileInputFiles": return await ask(method, { ...params, files: uploads(params.files) }, sessionId);
      case "Input.dispatchDragEvent": {
        const data = isRecord(params.data) ? params.data : {};
        return await ask(method, { ...params, data: { ...data, ...(data.files === undefined ? {} : { files: uploads(data.files) }) } }, sessionId);
      }
      case "Fetch.continueRequest":
      case "Fetch.continueWithAuth":
      case "Fetch.failRequest":
      case "Fetch.fulfillRequest":
        if (!session.paused.delete(text(params.requestId))) throw new Refusal("Invalid InterceptionId.");
        if (params.binaryResponseHeaders !== undefined) throw refusal(`${method} with binaryResponseHeaders`);
        if (params.url !== undefined && !ordinaryPage(text(params.url))) throw refusal(`${method} to ${text(params.url)}`);
        return await ask(method, method === "Fetch.fulfillRequest" ? cookieless(params) : params, sessionId);
      case "Network.loadNetworkResource": {
        const result = cookieless(await ask(method, params, sessionId));
        if (isRecord(result.resource) && typeof result.resource.stream === "string") session.streams.add(result.resource.stream);
        return result;
      }
    }
    return await ask(method, params, sessionId);
  };
  const uploads = (files: unknown): readonly string[] => (Array.isArray(files) ? files : []).map((file: unknown) => {
    const path = uploadable(text(file));
    if (path === undefined) throw new Refusal(`${text(file)} was refused: only files of this session can be uploaded`);
    return path;
  });

  const attached = (params: Json, parent: string | undefined): void => {
    const given = isRecord(params.targetInfo) ? params.targetInfo : {};
    const target = text(given.targetId);
    // The browser says "other" for a page without a window, and Playwright leaves those alone.
    const isBare = parent === undefined && placed.get(target)?.headless === true;
    const info = isBare ? { ...given, type: "page" } : given;
    const sessionId = text(params.sessionId);
    const isBorrowed = parent === undefined ? borrowed.has(target) : sessions.get(parent)?.isBorrowed === true;
    const client = parent === undefined ? tabs.get(target) ?? borrowed.get(target)?.client : sessions.get(parent)?.client;
    // Service workers and shared workers belong to every tab of their site, also the person's.
    const shown = client !== undefined && ordinaryPage(text(info.url)) && (parent === undefined || info.type === "iframe" || info.type === "worker");
    if (!shown) {
      quietly("Runtime.runIfWaitingForDebugger", {}, sessionId);
      quietly("Target.detachFromTarget", { sessionId }, parent);
      return;
    }
    sessions.set(sessionId, { client, target, parent, contexts: new Map(), guards: new Map(), paused: new Set(), nodes: new Set(), streams: new Set(), scripts: new Set(), isWorker: info.type === "worker", isBorrowed, lookup: {} });
    // Without a window it has no size either, and nothing on it could be clicked.
    if (isBare) quietly("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 0, mobile: false }, sessionId);
    // The person's tab keeps its dialogs, its pop-ups and its links to other apps.
    if (info.type !== "worker" && !isBorrowed) {
      // The engine refuses it before a window comes to the front, also to a page that gets around the scripts below. A pop-up
      // runs before this is there, but it needs a click in it first. DevTools could only hold everyone's pop-ups.
      if (info.type === "page") quietly("Page.setDocumentPictureInPictureAllowed", { isAllowed: false }, sessionId);
      quietly("Page.enable", {}, sessionId);
      quietly("Page.addScriptToEvaluateOnNewDocument", { source: onOrdinaryPages(answerDialogs), runImmediately: true }, sessionId);
      quietly("Page.addScriptToEvaluateOnNewDocument", { source: onOrdinaryPages(closeFloating), worldName: guardWorld, runImmediately: true }, sessionId);
      // A page that loads ahead of time runs before these scripts are there.
      if (info.type === "page") quietly("Page.setPrerenderingAllowed", { isAllowed: false }, sessionId);
    }
    const openerId = openers.get(target);
    client.send({
      method: "Target.attachedToTarget", params: { ...params, targetInfo: { ...info, ...(openerId === undefined ? {} : { openerId }) } },
      ...(parent === undefined ? {} : { sessionId: parent }),
    });
  };

  const browserEvent = (method: string, params: Json): void => {
    const info = isRecord(params.targetInfo) ? params.targetInfo : {};
    const target = text(info.targetId);
    if (method === "Target.attachedToTarget") attached(params, undefined);
    else if (method === "ArcMod.changed") heard.by?.(text(params.name), isRecord(params.data) ? params.data : {});
    else if (method === "Target.targetCreated") {
      adoptPopup(info);
    } else if (method === "Target.targetInfoChanged") {
      adoptPopup(info);
      if (!ordinaryPage(text(info.url))) takeAway(target);
    } else if (method === "Target.targetDestroyed") {
      const closed = text(params.targetId);
      const client = tabs.get(closed);
      tabs.delete(closed);
      borrowed.delete(closed);
      openers.delete(closed);
      placed.delete(closed);
      if (client !== undefined) void endPrivate(client);
    }
    else if (method === "Target.detachedFromTarget") {
      const session = sessions.get(text(params.sessionId));
      if (session === undefined) return;
      forget(text(params.sessionId));
      if (!session.isBorrowed) { session.client.send(detachedEvent(text(params.sessionId), session)); return; }
      // Another command can borrow it again, if it's still there. Only the browser knows whether it was closed.
      borrowed.delete(session.target);
      ask("Target.getTargetInfo", { targetId: session.target }).then(() => "connection" as const, () => undefined)
        .then((stays) => { session.client.send(detachedEvent(text(params.sessionId), session, stays)); }, () => undefined);
    }
  };

  const pageEvent = (sessionId: string, session: Session, message: Json): void => {
    const method = text(message.method);
    const params = isRecord(message.params) ? message.params : {};
    if (method === "Target.attachedToTarget") { attached(params, sessionId); return; }
    if (method === "Target.detachedFromTarget") {
      if (!sessions.has(text(params.sessionId))) return;
      forget(text(params.sessionId));
    } else if (method === "Page.frameNavigated") {
      const frame = isRecord(params.frame) ? params.frame : {};
      if (frame.id === session.target) {
        if (!ordinaryPage(text(frame.url))) { takeAway(session.target); return; }
        // Maybe in another process now, where these numbers name other elements.
        session.nodes.clear();
      }
    } else if (method === "Runtime.executionContextCreated") {
      const context = isRecord(params.context) ? params.context : {};
      const name = text(context.name);
      if (name === guardWorld && typeof context.id === "number" && typeof context.uniqueId === "string") session.guards.set(context.id, context.uniqueId);
      // The page's own scripts, and the worlds this client made. Extensions and the browser add worlds of theirs.
      const isOwn = session.isWorker || name.startsWith(worldTag) || (isRecord(context.auxData) && context.auxData.isDefault === true);
      if (!isOwn || typeof context.id !== "number" || typeof context.uniqueId !== "string" || privilegedOrigin.test(text(context.origin))) return;
      session.contexts.set(context.id, context.uniqueId);
      if (name.startsWith(worldTag)) {
        session.client.send({ ...message, params: { ...params, context: { ...context, name: name.slice(worldTag.length) } } });
        return;
      }
    } else if (method === "Runtime.executionContextsCleared") {
      session.contexts.clear();
      session.guards.clear();
      session.nodes.clear();
    } else if (method === "Page.fileChooserOpened") {
      if (typeof params.backendNodeId === "number") session.nodes.add(params.backendNodeId);
    } else if (method === "Runtime.executionContextDestroyed") {
      if (typeof params.executionContextId === "number") {
        session.contexts.delete(params.executionContextId);
        session.guards.delete(params.executionContextId);
      }
    } else if (method === "Runtime.consoleAPICalled" || method === "Runtime.bindingCalled" || method === "Runtime.exceptionThrown") {
      // These can hand over objects of an extension's script.
      const context = (isRecord(params.exceptionDetails) ? params.exceptionDetails : params).executionContextId;
      if (typeof context === "number" && context !== 0 && !session.contexts.has(context)) return;
    }
    // An extension's page loads through the same door as any other. Whoever answers for it decides what it runs.
    if (method === "Fetch.requestPaused" || method === "Fetch.authRequired") {
      const request = isRecord(params.request) ? params.request : {};
      if (!ordinaryPage(text(request.url))) {
        if (method === "Fetch.authRequired") quietly("Fetch.continueWithAuth", { requestId: params.requestId, authChallengeResponse: { response: "Default" } }, sessionId);
        else if (params.resourceType === "Document") quietly("Fetch.failRequest", { requestId: params.requestId, errorReason: "BlockedByClient" }, sessionId);
        else quietly("Fetch.continueRequest", { requestId: params.requestId }, sessionId);
        return;
      }
      session.paused.add(text(params.requestId));
    }
    // What the person's page opens is the person's, and up to ArcMod.
    if (session.isBorrowed) { session.client.send(/^(?:Network|Fetch)\./.test(method) ? { ...message, params: cookieless(params) } : message); return; }
    if (method === "Page.windowOpen") sweep(session.client);
    // Without a click or a key behind it, a browser blocks a pop-up. An empty one is for the page to fill, which it can't.
    const popup = method === "Page.windowOpen" && params.userGesture === true ? text(params.url) : "";
    if (popup !== "" && popup !== "about:blank" && ordinaryPage(popup) && acted.delete(session.client)) {
      openPopup(sessionId, session, popup).catch(() => undefined);
    }
    session.client.send(/^(?:Network|Fetch)\./.test(method) ? { ...message, params: cookieless(params) } : message);
  };

  return {
    start: async (kept) => {
      if (kept?.profile !== undefined) profile.id = kept.profile;
      await ask("Target.setDiscoverTargets", { discover: true });
      for (const targetId of kept?.tabs ?? []) quietly("Target.closeTarget", { targetId });
    },
    fromBrowser: (message) => {
      if (typeof message.id === "number") {
        const work = waiting.get(message.id);
        waiting.delete(message.id);
        if (isRecord(message.error)) work?.reject(new Refusal(text(message.error.message), typeof message.error.code === "number" ? message.error.code : -32000));
        else work?.resolve(isRecord(message.result) ? message.result : {});
        return;
      }
      const sessionId = message.sessionId;
      if (typeof sessionId !== "string") { browserEvent(text(message.method), isRecord(message.params) ? message.params : {}); return; }
      const session = sessions.get(sessionId);
      if (session !== undefined) pageEvent(sessionId, session, message);
    },
    fromClient: async (client, message) => {
      const method = text(message.method);
      const params = isRecord(message.params) ? message.params : {};
      const sessionId = message.sessionId;
      const respond = (response: Json): void => { client.send({ id: message.id, ...response, ...(sessionId === undefined ? {} : { sessionId }) }); };
      try {
        if (left.has(client)) throw noTarget();
        const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
        if (sessionId !== undefined && (session?.client !== client || typeof sessionId !== "string")) throw new Refusal("Session with given id not found.", -32001);
        respond({ result: session === undefined || typeof sessionId !== "string" ? await forBrowser(client, method, params) : await forPage(sessionId, session, method, params) });
      } catch (error) {
        respond({ error: { code: error instanceof Refusal ? error.code : -32000, message: error instanceof Error ? error.message : String(error) } });
      }
    },
    leave: async (client) => {
      left.add(client);
      for (const [target, use] of borrowed) if (use.client === client) letGo(target);
      clearInterval(sweeps.get(client));
      sweeps.delete(client);
      for (const [id, session] of sessions) if (session.client === client) forget(id);
      // What's open now, then what was still being opened. Tabs leave the list when the browser says they're closed.
      const close = (): Promise<unknown> => Promise.all([...tabs].filter(([, owner]) => owner === client).map(([targetId]) => ask("Target.closeTarget", { targetId }).catch(() => undefined)));
      await close();
      const late = [...opening].filter(([, owner]) => owner === client).map(([work]) => work);
      if (late.length > 0) {
        await Promise.allSettled(late);
        await close();
      }
      places.delete(client);
      ownWindows.delete(client);
      for (const target of placed.keys()) if (tabs.get(target) === client) placed.delete(target);
      await endPrivate(client);
    },
    placeNext: (client, place) => { places.set(client, place); },
    others: async (client) => {
      const { targetInfos } = await ask("Target.getTargets");
      const pages = (Array.isArray(targetInfos) ? targetInfos : []).filter(isRecord).filter((info) => info.type === "page" && tabs.get(text(info.targetId)) !== client);
      const found = await Promise.all(pages.filter(({ url }) => ordinaryPage(text(url))).map(async ({ targetId, title, url }) => {
        const { windowId } = await ask("Browser.getWindowForTarget", { targetId }).catch((): Json => ({}));
        return { id: text(targetId), title: text(title), url: text(url), window: typeof windowId === "number" ? windowId : undefined };
      }));
      return { tabs: found, closedOff: pages.length - found.length };
    },
    borrow: async (client, target) => {
      if (left.has(client) || tabs.has(target) || borrowed.has(target)) throw noTarget();
      // Before anything is asked: a command that gives up meanwhile gives it back, and then it must not be attached.
      const use = { client, once: new Set<string>() };
      borrowed.set(target, use);
      try {
        // Pages of the browser and of extensions stay out of reach, whoever's tab they're in.
        const { targetInfo } = await ask("Target.getTargetInfo", { targetId: target });
        if (!isRecord(targetInfo) || targetInfo.type !== "page") throw noTarget();
        if (!ordinaryPage(text(targetInfo.url))) throw new Refusal("it shows a page of ArcMod's or of an extension. Only web pages can be used");
        if (borrowed.get(target) !== use) throw noTarget();
        await ask("Target.attachToTarget", { targetId: target, flatten: true });
      } catch (error) {
        if (borrowed.get(target) === use) borrowed.delete(target);
        throw error;
      }
    },
    giveBack: (client, target) => { if (borrowed.get(target)?.client === client) letGo(target); },
    allowOnce: (client, target, method) => { const use = borrowed.get(target); if (use?.client === client) use.once.add(method); },
    call: async (action, given) => {
      const { result } = await forArcMod("ArcMod.call", { name: action, arguments: given });
      if (!isRecord(result)) throw new Refusal("ArcMod's answer can't be read");
      return result;
    },
    listen: async (hear) => {
      heard.by = hear;
      await forArcMod("ArcMod.enable");
    },
    windows: async () => {
      const found = await ask("Target.getArcModWindows").catch((error: unknown) => {
        throw error instanceof Refusal && error.code === -32601 ? new Refusal("This ArcMod can't choose a window or a profile yet. It needs a newer version") : error;
      });
      const listed = (list: unknown): readonly Json[] => Array.isArray(list) ? list.filter(isRecord) : [];
      const profiles = listed(found.profiles).map((item) => ({ id: text(item.browserContextId), folder: text(item.profileFolder), name: text(item.name) || text(item.profileFolder) }));
      const windows = await Promise.all(listed(found.windows).filter((item) => typeof item.windowId === "number").map(async (item) => {
        const { bounds } = await ask("Browser.getWindowBounds", { windowId: item.windowId }).catch((): Json => ({}));
        const size = isRecord(bounds) ? `${String(bounds.width)} by ${String(bounds.height)} at ${String(bounds.left)}, ${String(bounds.top)}` : "";
        return { id: Number(item.windowId), shared: text(item.arcWindowId) || String(item.windowId), profile: text(item.browserContextId), isIncognito: item.incognito !== false, isFront: item.front === true, size };
      }));
      return { windows, profiles, front: typeof found.frontTargetId === "string" ? found.frontTargetId : undefined };
    },
    browserGone: () => {
      const kept = { tabs: [...tabs.keys()], profile: profile.id };
      for (const work of waiting.values()) work.reject(new Refusal("the browser is gone"));
      waiting.clear();
      tabs.clear();
      borrowed.clear();
      sessions.clear();
      openers.clear();
      places.clear();
      privateSessions.clear();
      ownWindows.clear();
      placed.clear();
      for (const timer of sweeps.values()) clearInterval(timer);
      sweeps.clear();
      return kept;
    },
  };
};
