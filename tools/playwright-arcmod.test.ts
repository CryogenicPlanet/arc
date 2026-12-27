import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openPatiently } from "./patient-websocket";
import { ConnectProblem, checkedCall, createLink, createSessionFolder, fileInside, onlyKnownTools, projectFolder } from "./playwright-session";
import { createFakeBrowser } from "./playwright-fixture";
import { createTabProxy, isRecord, ordinaryPage, type Client, type Json, type TabProxy } from "./tab-proxy";
import { isWholeScript, serveTabProxy } from "./tab-proxy-server";

interface Asker extends Client { readonly events: Json[]; readonly ask: (method: string, params?: Json, sessionId?: string) => Promise<Json> }
const setUp = (uploadable?: (path: string) => string | undefined) => {
  const browser = createFakeBrowser((message) => { proxy.fromBrowser(message); });
  const proxy = createTabProxy((message) => { browser.receive(message); return true; }, { isWholeScript, ...(uploadable === undefined ? {} : { uploadable }) });
  const client = (): Asker => {
    const events: Json[] = [];
    const answers = new Map<unknown, Json>();
    const ids = { next: 0 };
    const self: Asker = {
      events,
      send: (message) => { if (message.id === undefined) events.push(message); else answers.set(message.id, message); },
      ask: async (method, params = {}, sessionId) => {
        const id = ids.next += 1;
        await proxy.fromClient(self, { id, method, params, ...(sessionId === undefined ? {} : { sessionId }) });
        return answers.get(id) ?? {};
      },
    };
    return self;
  };
  const sent = (method: string): readonly Json[] => browser.received.filter((message) => message.method === method);
  return { browser, proxy, client, sent };
};
const open = async (client: Asker): Promise<string> => {
  const { result } = await client.ask("Target.createTarget", { url: "about:blank" });
  return isRecord(result) ? String(result.targetId) : "";
};
const refused = (answer: Json): string => isRecord(answer.error) ? String(answer.error.message) : "";

describe("a client's own tabs", () => {
  test("it sees only the tabs it opened, and they open in the background", async () => {
    const { client, sent } = setUp();
    const agent = client();
    await agent.ask("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    expect(await agent.ask("Target.getTargets")).toMatchObject({ result: { targetInfos: [] } });
    const tab = await open(agent);
    expect(sent("Target.createTarget")[0]?.params).toEqual({ url: "about:blank", background: true, newWindow: false, browserContextId: "default" });
    expect(await agent.ask("Target.getTargets")).toMatchObject({ result: { targetInfos: [{ targetId: tab }] } });
    expect(agent.events).toHaveLength(1);
    expect(agent.events[0]).toMatchObject({ method: "Target.attachedToTarget", params: { sessionId: `session-${tab}` } });
    // The browser would attach to every tab and hold new ones.
    expect(sent("Target.setAutoAttach")).toEqual([]);
  });

  test("headless incognito tabs share a session of the client's own, which ends with the last of them", async () => {
    const { proxy, client, sent } = setUp();
    const [agent, other] = [client(), client()];
    const openPrivate = async (asker: Asker): Promise<string> => { proxy.placeNext(asker, { incognito: true, headless: true }); return await open(asker); };
    const [first, second] = [await openPrivate(agent), await openPrivate(agent)];
    expect(sent("Emulation.setDeviceMetricsOverride").map(({ sessionId }) => sessionId)).toEqual([`session-${first}`, `session-${second}`]);
    // Playwright only takes pages.
    expect(agent.events.map(({ params }) => isRecord(params) && isRecord(params.targetInfo) ? params.targetInfo.type : "")).toEqual(["page", "page"]);
    await openPrivate(other);
    await open(agent);
    const hidden = (browserContextId: string): Json => ({ url: "about:blank", browserContextId, hidden: true });
    expect(sent("Target.createTarget").map(({ params }) => params)).toEqual([hidden("private1"), hidden("private1"), hidden("private2"), { url: "about:blank", background: true, newWindow: false, browserContextId: "default" }]);
    expect(sent("Target.createBrowserContext")[0]?.params).toEqual({ disposeOnDetach: true });
    await agent.ask("Target.closeTarget", { targetId: first });
    expect(sent("Target.disposeBrowserContext")).toEqual([]);
    await agent.ask("Target.closeTarget", { targetId: second });
    expect(sent("Target.disposeBrowserContext").map(({ params }) => params)).toEqual([{ browserContextId: "private1" }]);
    await proxy.leave(other);
    expect(sent("Target.disposeBrowserContext").map(({ params }) => params)).toEqual([{ browserContextId: "private1" }, { browserContextId: "private2" }]);
    expect(refused(await agent.ask("Target.createTarget", { url: "about:blank", browserContextId: "private1" }))).toContain("another profile");
  });

  test("a tab goes to the chosen window or profile, and so do its pop-ups, also in an incognito window", async () => {
    const { browser, proxy, client, sent } = setUp();
    const agent = client();
    const window = (windowId: number, browserContextId: string, incognito = false): Json => ({ windowId, browserContextId, profileFolder: browserContextId, incognito, front: windowId === 7, arcWindowId: "one" });
    browser.results["Target.getArcModWindows"] = { windows: [window(7, "default"), window(8, "work"), window(9, "hidden", true)], profiles: [{ browserContextId: "default", profileFolder: "Default" }, { browserContextId: "work", profileFolder: "Profile 1", name: "Work" }] };
    browser.results["Browser.getWindowBounds"] = { bounds: { left: 10, top: 20, width: 800, height: 600 } };
    expect(await proxy.windows()).toEqual({
      windows: [{ id: 7, shared: "one", profile: "default", isIncognito: false, isFront: true, size: "800 by 600 at 10, 20" }, { id: 8, shared: "one", profile: "work", isIncognito: false, isFront: false, size: "800 by 600 at 10, 20" }, { id: 9, shared: "one", profile: "hidden", isIncognito: true, isFront: false, size: "800 by 600 at 10, 20" }],
      profiles: [{ id: "default", folder: "Default", name: "Default" }, { id: "work", folder: "Profile 1", name: "Work" }],
      front: undefined,
    });
    proxy.placeNext(agent, { window: 7, profile: "default" });
    const tab = await open(agent);
    await agent.ask("Runtime.evaluate", { expression: "1" }, `session-${tab}`);
    await agent.ask("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }, `session-${tab}`);
    proxy.fromBrowser({ method: "Page.windowOpen", params: { url: "https://example.com/", userGesture: true }, sessionId: `session-${tab}` });
    await Bun.sleep(1500);
    await open(agent);
    const placed = { url: "about:blank", background: true, newWindow: false, browserContextId: "default", windowId: 7 };
    // The next tab without a choice goes where it always went.
    const { windowId, ...ordinary } = placed;
    expect(windowId).toBe(7);
    expect(sent("Target.createTarget").map(({ params }) => params)).toEqual([placed, placed, ordinary]);
    proxy.placeNext(agent, { window: 9, incognito: true });
    await open(agent);
    expect(sent("Target.createTarget").at(-1)?.params).toEqual({ url: "about:blank", background: true, newWindow: false, windowId: 9, incognito: true });
    expect(sent("Target.createBrowserContext")).toEqual([]);
  });

  test("a pop-up of a private tab that's gone opens nowhere, and least of all in the profile", async () => {
    const { proxy, client, sent } = setUp();
    const agent = client();
    proxy.placeNext(agent, { incognito: true, headless: true });
    const tab = await open(agent);
    await agent.ask("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }, `session-${tab}`);
    proxy.fromBrowser({ method: "Page.windowOpen", params: { url: "https://example.com/", userGesture: true }, sessionId: `session-${tab}` });
    await agent.ask("Target.closeTarget", { targetId: tab });
    await Bun.sleep(1000);
    expect(sent("Target.createTarget")).toHaveLength(1);
  });

  test("a private session ends with its last tab, also when that one is taken away or another is just opening", async () => {
    const { browser, proxy, client, sent } = setUp();
    const agent = client();
    const openPrivate = async (): Promise<string> => { proxy.placeNext(agent, { incognito: true, headless: true }); return await open(agent); };
    const taken = await openPrivate();
    proxy.fromBrowser({ method: "Target.targetInfoChanged", params: { targetInfo: { targetId: taken, type: "other", url: "chrome://settings/" } } });
    await Bun.sleep(10);
    expect(sent("Target.disposeBrowserContext").map(({ params }) => params)).toEqual([{ browserContextId: "private1" }]);
    const closing = await openPrivate();
    browser.meanwhile["Target.createTarget"] = () => { delete browser.meanwhile["Target.createTarget"]; void agent.ask("Target.closeTarget", { targetId: closing }); };
    await open(agent);
    await Bun.sleep(10);
    expect(sent("Target.disposeBrowserContext").map(({ params }) => params)).toEqual([{ browserContextId: "private1" }, { browserContextId: "private2" }]);
  });

  test("incognito opens one window for the client, and its tabs and pop-ups stay in it until the last one closes", async () => {
    const { browser, proxy, client, sent } = setUp();
    const agent = client();
    browser.results["Browser.getWindowForTarget"] = { windowId: 12 };
    proxy.placeNext(agent, { incognito: true });
    const tab = await open(agent);
    await agent.ask("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }, `session-${tab}`);
    proxy.fromBrowser({ method: "Page.windowOpen", params: { url: "https://example.com/", userGesture: true }, sessionId: `session-${tab}` });
    await Bun.sleep(1000);
    proxy.placeNext(agent, { incognito: true });
    await open(agent);
    const incognito = { url: "about:blank", background: true, incognito: true };
    const inWindow = { ...incognito, newWindow: false, windowId: 12 };
    expect(sent("Target.createTarget").map(({ params }) => params)).toEqual([{ ...incognito, newWindow: true }, inWindow, inWindow]);
    for (const targetId of [...browser.targets.keys()].filter((id) => id !== "yours")) await agent.ask("Target.closeTarget", { targetId });
    proxy.placeNext(agent, { incognito: true });
    await open(agent);
    expect(sent("Target.createTarget").at(-1)?.params).toEqual({ ...incognito, newWindow: true });
    expect(sent("Target.createBrowserContext")).toEqual([]);
  });

  test("an engine that would leave out incognito isn't asked for a window, and one that refuses it says what helps", async () => {
    const openOn = async (refuses: string): Promise<{ readonly said: string; readonly received: readonly string[] }> => {
      const received: string[] = [];
      const old = createTabProxy((message) => {
        const method = String(message.method);
        received.push(method);
        old.fromBrowser(method === refuses ? { id: message.id, error: method === "Target.createTarget" ? { code: -32602, message: "incognito needs a windowId" } : { code: -32601, message: "wasn't found" } } : { id: message.id, result: {} });
        return true;
      });
      const answers: Json[] = [];
      const agent: Client = { send: (message) => { answers.push(message); } };
      old.placeNext(agent, { incognito: true });
      await old.fromClient(agent, { id: 1, method: "Target.createTarget", params: { url: "about:blank" } });
      return { said: refused(answers[0] ?? {}), received };
    };
    const without = await openOn("Target.getArcModWindows");
    expect(without.said).toContain("Add headless");
    expect(without.received).not.toContain("Target.createTarget");
    expect((await openOn("Target.createTarget")).said).toContain("Add headless");
  });

  test("an ArcMod that can't list windows says so", async () => {
    const { proxy } = setUp();
    const missing = createTabProxy((message) => { missing.fromBrowser({ id: message.id, error: { code: -32601, message: "'Target.getArcModWindows' wasn't found" } }); return true; });
    await expect(missing.windows()).rejects.toThrow("needs a newer version");
    expect((await proxy.windows()).windows).toEqual([]);
  });

  test("the person's tab can't be reached", async () => {
    const { browser, client } = setUp();
    const agent = client();
    const tab = await open(agent);
    const before = browser.received.length;
    for (const [method, params, session] of [
      ["Target.closeTarget", { targetId: "yours" }], ["Target.getTargetInfo", { targetId: "yours" }], ["Target.attachToTarget", { targetId: "yours", flatten: true }],
      ["Target.activateTarget", { targetId: "yours" }], ["Target.attachToBrowserTarget", {}], ["Target.setDiscoverTargets", { discover: true }],
      ["Target.attachToTarget", { targetId: "yours", flatten: true }, `session-${tab}`], ["Runtime.evaluate", { expression: "1", contextId: 1 }, "session-yours"],
      ["Page.navigate", { url: "https://example.com" }, "session-yours"], ["Target.detachFromTarget", { sessionId: "session-yours" }],
    ] as const) expect(refused(await agent.ask(method, params, session))).not.toBe("");
    expect(browser.received).toHaveLength(before);
    expect(browser.targets.has("yours")).toBe(true);
  });

  test("nothing reaches the whole browser or profile", async () => {
    const { browser, client } = setUp();
    const agent = client();
    const session = `session-${await open(agent)}`;
    const before = browser.received.length;
    for (const method of ["Storage.getCookies", "Storage.setCookies", "Storage.clearCookies", "Browser.close", "Browser.setWindowBounds", "Browser.grantPermissions", "Browser.setDownloadBehavior",
      "Target.createBrowserContext", "Tracing.start", "Extensions.loadUnpacked"]) expect(refused(await agent.ask(method))).toContain("was refused");
    for (const method of ["Network.getCookies", "Network.getAllCookies", "Network.setCookie", "Network.clearBrowserCookies", "Network.clearBrowserCache", "Storage.clearDataForOrigin",
      "Browser.close", "Browser.setWindowBounds", "Debugger.enable", "Security.setIgnoreCertificateErrors", "ServiceWorker.enable"]) expect(refused(await agent.ask(method, {}, session))).toContain("was refused");
    expect(refused(await agent.ask("Target.createTarget", { url: "about:blank", browserContextId: "other" }))).toContain("was refused");
    for (const command of ["paste", "copy", "cut"]) expect(refused(await agent.ask("Input.dispatchKeyEvent", { type: "keyDown", commands: [command] }, session))).toContain("clipboard");
    // Showing the tab is accepted and ignored.
    expect(await agent.ask("Page.bringToFront", {}, session)).toMatchObject({ result: {} });
    expect(browser.received).toHaveLength(before);
  });

  test("no tab is opened when there's no window for it", async () => {
    const { browser, client } = setUp();
    browser.targets.set("yours", { targetId: "yours", type: "page", url: "https://mail.example/", browserContextId: "incognito" });
    expect(refused(await client().ask("Target.createTarget", { url: "about:blank" }))).toContain("No ArcMod window");
    expect([...browser.targets.keys()]).toEqual(["yours"]);
  });

  test("a session stays in the profile it started in", async () => {
    const { browser, proxy, client } = setUp();
    const agent = client();
    await open(agent);
    browser.profile.id = "work";
    browser.targets.set("theirs", { targetId: "theirs", type: "page", url: "https://work.example/", browserContextId: "work" });
    expect(refused(await agent.ask("Target.createTarget", { url: "about:blank" }))).toContain("switched to another ArcMod profile");
    // Also after the connection was lost and made again.
    const next = setUp();
    next.browser.profile.id = "work";
    void next.proxy.start(proxy.browserGone());
    await Bun.sleep(0);
    expect(refused(await next.client().ask("Target.createTarget", { url: "about:blank" }))).toContain("switched to another ArcMod profile");
  });

  test("two clients stay apart, and one that leaves takes its tabs with it", async () => {
    const { browser, proxy, client } = setUp();
    const [one, two] = [client(), client()];
    const [first, second] = [await open(one), await open(two)];
    expect(refused(await two.ask("Target.closeTarget", { targetId: first }))).not.toBe("");
    expect(refused(await two.ask("Page.reload", {}, `session-${first}`))).not.toBe("");
    // A tab that was still being opened goes too.
    const late = one.ask("Target.createTarget", { url: "about:blank" });
    await proxy.leave(one);
    await late;
    expect([...browser.targets.keys()]).toEqual(["yours", second]);
  });
});

test("tabs left behind by a lost connection are closed on the next one", async () => {
  const { browser, proxy, client } = setUp();
  await open(client());
  const leftovers = proxy.browserGone();
  expect(leftovers).toEqual({ tabs: ["tab1"], profile: "default" });
  const next = createTabProxy((message) => { browser.receive(message); return true; });
  void next.start(leftovers);
  await Bun.sleep(0);
  // The stand-in answers the first connection only, so say yes for it.
  next.fromBrowser({ id: 1, result: {} });
  await Bun.sleep(0);
  expect([...browser.targets.keys()]).toEqual(["yours"]);
});

describe("what a tab brings along", () => {
  test("pop-ups of its own tabs are its own, others aren't", async () => {
    const { browser, proxy, client } = setUp();
    const agent = client();
    const tab = await open(agent);
    for (const [targetId, openerId] of [["popup", tab], ["stranger", "yours"]] as const) {
      const targetInfo = { targetId, type: "page", url: "https://example.com/", openerId };
      browser.targets.set(targetId, targetInfo);
      proxy.fromBrowser({ method: "Target.targetCreated", params: { targetInfo } });
    }
    await Bun.sleep(0);
    expect(agent.events.map((event) => isRecord(event.params) && event.params.sessionId)).toEqual([`session-${tab}`, "session-popup"]);
    await proxy.leave(agent);
    expect([...browser.targets.keys()]).toEqual(["yours", "stranger"]);
  });

  // The page asks for a pop-up, after the agent did something in it unless `acts` is off.
  const popUp = async (proxy: TabProxy, agent: Asker, session: string, url: string, acts = true): Promise<void> => {
    if (acts) await agent.ask("Input.dispatchMouseEvent", { type: "mouseReleased" }, session);
    proxy.fromBrowser({ method: "Page.windowOpen", sessionId: session, params: { url, windowName: "_blank", windowFeatures: ["noopener"], userGesture: true } });
  };

  test("a pop-up that ArcMod drops opens in the background, one for each thing the agent does", async () => {
    const { browser, proxy, client, sent } = setUp();
    const agent = client();
    const tab = await open(agent);
    const session = `session-${tab}`;
    const goes = (url: string): void => { proxy.fromBrowser({ method: "Page.frameNavigated", sessionId: session, params: { frame: { id: tab, url } } }); };
    goes("https://example.com/");
    await popUp(proxy, agent, session, "https://example.com/dropped");
    // Where the page was when it asked is what counts.
    goes("https://elsewhere.example/");
    for (let turn = 0; turn < 50; turn += 1) await popUp(proxy, agent, session, "https://example.com/flood", false);
    for (const url of ["chrome://settings", "", "about:blank"]) await popUp(proxy, agent, session, url);
    await Bun.sleep(350);
    expect(sent("Target.createTarget").slice(1).map((message) => message.params)).toEqual([{ url: "about:blank", background: true, newWindow: false, browserContextId: "default" }]);
    expect(agent.events.at(-1)).toMatchObject({ method: "Target.attachedToTarget", params: { targetInfo: { targetId: "tab2", openerId: tab } } });
    // Never as if the person typed the address: the page's own site gets to know too that some frame sent the tab there.
    expect(sent("Page.navigate")).toEqual([]);
    expect(sent("Runtime.evaluate")).toMatchObject([{ sessionId: "session-tab2", params: { expression: 'location.href = "https://example.com/dropped"' } }]);
    // Dialogs are taken care of before the page loads.
    const order = browser.received.filter((message) => message.sessionId === "session-tab2").map((message) => message.method);
    expect(order).toEqual(["Page.setDocumentPictureInPictureAllowed", "Page.enable", "Page.addScriptToEvaluateOnNewDocument", "Page.addScriptToEvaluateOnNewDocument", "Page.setPrerenderingAllowed", "Runtime.evaluate"]);
    // A frame's pop-up belongs to the page around the frame.
    proxy.fromBrowser({ method: "Target.attachedToTarget", sessionId: session, params: { sessionId: "frame", targetInfo: { targetId: "frame", type: "iframe", url: "https://ads.example/" } } });
    await popUp(proxy, agent, "frame", "https://bank.example/");
    await Bun.sleep(350);
    expect(sent("Page.navigate")).toEqual([]);
    expect(sent("Runtime.evaluate").slice(1)).toMatchObject([{ sessionId: "session-tab3", params: { expression: 'location.href = "https://bank.example/"' } }]);
    expect(agent.events.at(-1)).toMatchObject({ params: { targetInfo: { targetId: "tab3", openerId: tab } } });
    // One that's still waiting when the session ends isn't opened any more.
    await popUp(proxy, agent, session, "https://example.com/late");
    await proxy.leave(agent);
    await Bun.sleep(350);
    expect(sent("Target.createTarget")).toHaveLength(3);
    expect([...browser.targets.keys()]).toEqual(["yours"]);
  });

  test("a pop-up that ArcMod opens isn't opened twice, and only its opener makes it the agent's", async () => {
    const { browser, proxy, client, sent } = setUp();
    const agent = client();
    const tab = await open(agent);
    await popUp(proxy, agent, `session-${tab}`, "https://example.com/opened");
    // Right then the person opens the same address: in a new tab, from a page of theirs, and in a tab they had.
    for (const [targetId, openerId] of [["same", undefined], ["linked", "yours"]] as const) {
      const targetInfo = { targetId, type: "page", url: "https://example.com/opened", browserContextId: "default", ...(openerId === undefined ? {} : { openerId }) };
      browser.targets.set(targetId, targetInfo);
      proxy.fromBrowser({ method: "Target.targetCreated", params: { targetInfo } });
    }
    proxy.fromBrowser({ method: "Target.targetInfoChanged", params: { targetInfo: { targetId: "yours", type: "page", url: "https://example.com/opened" } } });
    for (const [method, url] of [["Target.targetCreated", ""], ["Target.targetInfoChanged", "https://example.com/opened"]] as const) {
      const targetInfo = { targetId: "arc", type: url === "" ? "other" : "page", url, openerId: tab, browserContextId: "default" };
      browser.targets.set("arc", targetInfo);
      proxy.fromBrowser({ method, params: { targetInfo } });
    }
    await Bun.sleep(350);
    expect(sent("Target.createTarget")).toHaveLength(1);
    expect(sent("Target.attachToTarget").map((message) => isRecord(message.params) && message.params.targetId)).toEqual([tab, "arc"]);
    expect(agent.events.at(-1)).toMatchObject({ method: "Target.attachedToTarget", params: { sessionId: "session-arc", targetInfo: { openerId: tab } } });
    await proxy.leave(agent);
    expect([...browser.targets.keys()]).toEqual(["yours", "same", "linked"]);
  });

  test("network events don't carry cookies", async () => {
    const { proxy, client, sent } = setUp();
    const agent = client();
    const session = `session-${await open(agent)}`;
    const event = (method: string, params: Json): string => { proxy.fromBrowser({ method, sessionId: session, params }); return JSON.stringify(agent.events.at(-1)); };
    const kept = { headers: { Accept: "*/*", COOKIE: "id=secret" }, associatedCookies: [{ cookie: { name: "id", value: "secret" } }] };
    for (const text of [
      event("Network.requestWillBeSentExtraInfo", kept),
      event("Network.responseReceivedExtraInfo", { headers: { Accept: "*/*", "set-cookie": "id=secret" }, headersText: "Set-Cookie: id=secret", blockedCookies: [{ cookieLine: "id=secret" }] }),
      event("Network.responseReceived", { response: { headers: { Accept: "*/*" }, requestHeaders: { Cookie: "id=secret" }, requestHeadersText: "Cookie: id=secret" } }),
      event("Fetch.requestPaused", { request: { url: "https://example.com/" }, responseHeaders: [{ name: "Accept", value: "*/*" }, { name: "Set-Cookie", value: "id=secret" }] }),
    ]) {
      expect(text).toContain("*/*");
      expect(text).not.toContain("secret");
    }
    const pause = (): void => { proxy.fromBrowser({ method: "Fetch.requestPaused", sessionId: session, params: { requestId: "1", request: { url: "https://example.com/" } } }); };
    pause();
    await agent.ask("Fetch.fulfillRequest", { requestId: "1", responseCode: 200, responseHeaders: [{ name: "Set-Cookie", value: "id=" }, { name: "Accept", value: "*/*" }] }, session);
    pause();
    expect(refused(await agent.ask("Fetch.fulfillRequest", { requestId: "1", responseCode: 200, binaryResponseHeaders: "U2V0LUNvb2tpZTogaWQ9" }, session))).toContain("was refused");
    expect(sent("Fetch.fulfillRequest")[0]?.params).toEqual({ requestId: "1", responseCode: 200, responseHeaders: [{ name: "Accept", value: "*/*" }] });
  });

  test("its pages answer their own dialogs", async () => {
    const { client, sent } = setUp();
    const tab = await open(client());
    const [script] = sent("Page.addScriptToEvaluateOnNewDocument");
    expect(script).toMatchObject({ sessionId: `session-${tab}`, params: { runImmediately: true } });
    const listeners = new Map<string, (event: object) => void>();
    const window: Record<string, unknown> = { addEventListener: (name: string, listener: (event: object) => void) => { listeners.set(name, listener); } };
    const said: string[] = [];
    const source = isRecord(script?.params) ? String(script.params.source) : "";
    new Function("window", "console", "HTMLFormElement", "location", "self", source)(window, { warn: (line: string) => { said.push(line); } }, class {}, { href: "https://example.com/" }, { origin: "https://example.com" });
    const answers = ["alert", "confirm", "prompt", "print"].map((name) => { const dialog = window[name]; return typeof dialog === "function" ? dialog("sure?") as unknown : "missing"; });
    expect(answers).toEqual([undefined, false, null, undefined]);
    expect(said[1]).toContain("confirm() was answered Cancel");
    // What a page asks can be private, and the console ends up in a file.
    expect(said.join()).not.toContain("sure?");
    // Leaving a page: its handlers run, and none can make the browser ask.
    const ran: string[] = [];
    const handler = (): string => { ran.push("draft saved"); return "Leave?"; };
    window.onbeforeunload = handler;
    const event = new Event("beforeunload", { cancelable: true });
    listeners.get("beforeunload")?.(event);
    event.preventDefault();
    expect(ran).toEqual(["draft saved"]);
    expect(event.defaultPrevented).toBe(false);
    expect(window.onbeforeunload).toBeNull();
    await Bun.sleep(5);
    expect(window.onbeforeunload).toBe(handler);
  });

  test("frames and workers are shown; shared workers and extensions' frames are let go", async () => {
    const { proxy, client, sent } = setUp();
    const agent = client();
    const session = `session-${await open(agent)}`;
    const child = (type: string, url: string): void => {
      proxy.fromBrowser({ method: "Target.attachedToTarget", sessionId: session, params: { sessionId: `${type} ${url}`, targetInfo: { targetId: `${type}-${url}`, type, url }, waitingForDebugger: true } });
    };
    for (const [type, url] of [["iframe", "https://ads.example/"], ["worker", "blob:https://example.com/x"], ["service_worker", "https://mail.example/sw.js"], ["shared_worker", "https://mail.example/shared.js"], ["iframe", "chrome-extension://abc/menu.html"]] as const) child(type, url);
    expect(agent.events.slice(1).map((event) => isRecord(event.params) && event.params.sessionId)).toEqual(["iframe https://ads.example/", "worker blob:https://example.com/x"]);
    const hidden = ["service_worker https://mail.example/sw.js", "shared_worker https://mail.example/shared.js", "iframe chrome-extension://abc/menu.html"];
    expect(sent("Runtime.runIfWaitingForDebugger").map((message) => message.sessionId)).toEqual(hidden);
    expect(sent("Target.detachFromTarget").map((message) => isRecord(message.params) && message.params.sessionId)).toEqual(hidden);
    expect(refused(await agent.ask("Runtime.enable", {}, "iframe chrome-extension://abc/menu.html"))).toContain("Session with given id not found");
  });

  test("scripts run only as the page, never as an extension", async () => {
    const { proxy, client, sent } = setUp();
    const agent = client();
    const session = `session-${await open(agent)}`;
    const context = (id: number, origin: string): void => { proxy.fromBrowser({ method: "Runtime.executionContextCreated", sessionId: session, params: { context: { id, uniqueId: `unique-${id}`, origin, name: "", auxData: { isDefault: true } } } }); };
    context(1, "https://example.com");
    context(2, "chrome-extension://abc");
    proxy.fromBrowser({ method: "Runtime.consoleAPICalled", sessionId: session, params: { executionContextId: 2, args: [{ objectId: "x" }] } });
    expect(agent.events).toHaveLength(2);
    expect(await agent.ask("Runtime.evaluate", { expression: "1", contextId: 1 }, session)).toMatchObject({ result: {} });
    for (const params of [{ contextId: 2 }, {}, { uniqueContextId: "2" }]) expect(refused(await agent.ask("Runtime.evaluate", { expression: "1", ...params }, session))).toContain("Cannot find context");
    expect(refused(await agent.ask("Runtime.callFunctionOn", { functionDeclaration: "()=>1", executionContextId: 2 }, session))).toContain("Cannot find context");
    expect(await agent.ask("Runtime.callFunctionOn", { functionDeclaration: "()=>1", objectId: "9.1.1" }, session)).toMatchObject({ result: {} });
    // The browser gets the id that's never used again: by the time it runs this, the number can be another script's.
    expect(sent("Runtime.evaluate").map((message) => message.params)).toEqual([{ expression: "1", uniqueContextId: "unique-1" }]);
    await agent.ask("Runtime.callFunctionOn", { functionDeclaration: "()=>1", executionContextId: 1 }, session);
    expect(sent("Runtime.callFunctionOn").at(-1)?.params).toEqual({ functionDeclaration: "()=>1", uniqueContextId: "unique-1" });
    // An object of the extension's script, by a guessed id.
    for (const params of [{ objectId: "9.2.1" }, { objectId: "9.1.1", arguments: [{ objectId: "9.2.1" }] }]) expect(refused(await agent.ask("Runtime.callFunctionOn", { functionDeclaration: "()=>1", ...params }, session))).toContain("Cannot find context");
  });

  test("an element's number works only if the browser named it to this session", async () => {
    const { browser, proxy, client, sent } = setUp();
    const agent = client();
    const session = `session-${await open(agent)}`;
    const context = (): void => { proxy.fromBrowser({ method: "Runtime.executionContextCreated", sessionId: session, params: { context: { id: 1, uniqueId: crypto.randomUUID(), origin: "https://example.com", name: "", auxData: { isDefault: true } } } }); };
    context();
    // Element 7 may be in the person's tab, which can share a process with an agent's frame.
    for (const method of ["DOM.describeNode", "DOM.getBoxModel", "DOM.getContentQuads", "DOM.scrollIntoViewIfNeeded", "DOM.setFileInputFiles", "DOM.resolveNode"]) {
      for (const id of [{ backendNodeId: 7 }, { nodeId: 7 }, { backendNodeId: 7, objectId: "9.1.1" }]) expect(refused(await agent.ask(method, { ...id, depth: -1, pierce: true, executionContextId: 1 }, session))).toContain("No node with given id");
      expect(sent(method)).toEqual([]);
    }
    browser.results["DOM.describeNode"] = { node: { backendNodeId: 8, children: [{ backendNodeId: 9 }] } };
    await agent.ask("DOM.describeNode", { objectId: "9.1.1" }, session);
    browser.results["DOM.resolveNode"] = { object: { objectId: "9.1.2" } };
    expect(await agent.ask("DOM.resolveNode", { backendNodeId: 9, executionContextId: 1 }, session)).toMatchObject({ result: { object: { objectId: "9.1.2" } } });
    expect(refused(await agent.ask("DOM.resolveNode", { backendNodeId: 9 }, session))).toContain("Cannot find context");
    expect(refused(await agent.ask("DOM.resolveNode", { backendNodeId: 9, executionContextId: 1, contextId: 1 }, session))).toContain("Cannot find context");
    // The page is replaced while the browser looks: the element can be another one by now, so nobody gets to use it.
    browser.meanwhile["DOM.resolveNode"] = () => { proxy.fromBrowser({ method: "Runtime.executionContextsCleared", sessionId: session, params: {} }); context(); };
    const [resolved, guessed] = await Promise.all([agent.ask("DOM.resolveNode", { backendNodeId: 9, executionContextId: 1 }, session), agent.ask("Runtime.callFunctionOn", { functionDeclaration: "function(){}", objectId: "9.1.2" }, session)]);
    expect(refused(resolved)).toContain("Cannot find context");
    expect(guessed).toMatchObject({ result: {} });
    expect(browser.received.map((message) => message.method).slice(-3)).toEqual(["DOM.resolveNode", "Runtime.releaseObject", "Runtime.callFunctionOn"]);
    delete browser.meanwhile["DOM.resolveNode"];
    expect(refused(await agent.ask("DOM.resolveNode", { backendNodeId: 9, executionContextId: 1 }, session))).toContain("No node with given id");
  });

  test("only the page's own scripts and worlds the agent made", async () => {
    const { proxy, client, sent } = setUp();
    const agent = client();
    const session = `session-${await open(agent)}`;
    await agent.ask("Page.createIsolatedWorld", { frameId: "f", worldName: "utility" }, session);
    await agent.ask("Page.addScriptToEvaluateOnNewDocument", { source: "", worldName: "utility" }, session);
    const named = [sent("Page.createIsolatedWorld"), sent("Page.addScriptToEvaluateOnNewDocument")].map((messages) => { const params = messages.at(-1)?.params; return isRecord(params) ? String(params.worldName) : ""; });
    expect(named[0]).toMatch(/^agent-.+-utility$/);
    expect(named[1]).toBe(named[0] ?? "");
    const world = (id: number, name: string): void => { proxy.fromBrowser({ method: "Runtime.executionContextCreated", sessionId: session, params: { context: { id, uniqueId: `unique-${id}`, origin: "https://example.com", name, auxData: { isDefault: false } } } }); };
    const events = agent.events.length;
    // Someone else's world, also one with the name the agent chose.
    world(4, "Translate");
    world(5, "utility");
    expect(agent.events).toHaveLength(events);
    expect(refused(await agent.ask("Runtime.evaluate", { expression: "1", contextId: 5 }, session))).toContain("Cannot find context");
    world(6, named[0] ?? "");
    expect(agent.events.at(-1)).toMatchObject({ params: { context: { id: 6, name: "utility" } } });
    expect(await agent.ask("Runtime.evaluate", { expression: "1", contextId: 6 }, session)).toMatchObject({ result: {} });
    // Without Runtime's events nobody says when a context is gone.
    await agent.ask("Runtime.disable", {}, session);
    expect(refused(await agent.ask("Runtime.evaluate", { expression: "1", contextId: 6 }, session))).toContain("Cannot find context");
    // Streams too are named for the whole browser.
    expect(refused(await agent.ask("IO.read", { handle: "blob:someone-elses" }, session))).toContain("Invalid stream");
  });

  test("a page's links to other apps are stopped in the proxy's own world, and the agent is told", async () => {
    const { client, sent } = setUp();
    await open(client());
    const sources = sent("Page.addScriptToEvaluateOnNewDocument").map((message) => isRecord(message.params) ? { source: String(message.params.source), own: message.params.worldName !== undefined } : { source: "", own: false });
    const run = (source: string, url: string, cancelable = true): { readonly stopped: boolean; readonly said: string } => {
      const listeners: ((event: object) => void)[] = [], said: string[] = [], stopped: string[] = [];
      const window = { addEventListener: () => undefined, navigation: { addEventListener: (_: string, listener: (event: object) => void) => { listeners.push(listener); } } };
      new Function("window", "console", "HTMLFormElement", "DOMException", "location", "self", source)(window, { warn: (line: string) => { said.push(line); } }, class {}, Error, { href: "https://example.com/" }, { origin: "https://example.com" });
      listeners.forEach((listener) => { listener({ cancelable, destination: { url }, preventDefault: () => { stopped.push(url); } }); });
      return { stopped: stopped.length > 0, said: said.join() };
    };
    const page = sources.find(({ own }) => !own)?.source ?? "", guard = sources.find(({ own }) => own)?.source ?? "";
    for (const url of ["zoommtg://join?pwd=1", "mailto:a@example.com", "ZOOMMTG:x", "httpsx:y"]) {
      expect(run(guard, url).stopped).toBe(true);
      expect(run(page, url).said).toContain("opens another app");
      // The rest of the address can be private, and the console ends up in a file.
      expect(run(page, url).said).not.toContain("pwd");
    }
    for (const url of ["https://example.com/", "http://a", "about:blank", "blob:https://a/1", "data:text/html,x", "javascript:1", "chrome-extension://a/b"]) {
      expect(run(guard, url).stopped).toBe(false);
      expect(run(page, url).said).toBe("");
    }
  });
  test("floating windows are closed from a script world of the proxy's own", async () => {
    const { browser, proxy, client, sent } = setUp();
    const agent = client();
    const tab = await open(agent);
    const session = `session-${tab}`;
    await Bun.sleep(0);
    const guard = sent("Page.addScriptToEvaluateOnNewDocument").map((message) => message.params).find((params) => isRecord(params) && String(params.worldName).startsWith("guard-"));
    if (!isRecord(guard)) throw new Error("no guard");
    expect(String(guard.source)).toContain("closeFloating");
    expect(sent("Page.setPrerenderingAllowed")).toMatchObject([{ sessionId: session, params: { isAllowed: false } }]);
    const events = agent.events.length;
    const world = (id: number, name: unknown): void => { proxy.fromBrowser({ method: "Runtime.executionContextCreated", sessionId: session, params: { context: { id, uniqueId: `unique-${id}`, origin: "https://example.com", name, auxData: { isDefault: false } } } }); };
    world(8, guard.worldName);
    world(9, guard.worldName);
    proxy.fromBrowser({ method: "Runtime.executionContextDestroyed", sessionId: session, params: { executionContextId: 9 } });
    // The agent doesn't hear of it, can't run anything in it and can't take the script away.
    expect(agent.events.slice(events).filter((event) => event.method === "Runtime.executionContextCreated")).toEqual([]);
    expect(refused(await agent.ask("Runtime.evaluate", { expression: "1", contextId: 8 }, session))).toContain("Cannot find context");
    browser.results["Page.addScriptToEvaluateOnNewDocument"] = { identifier: "9" };
    await agent.ask("Page.addScriptToEvaluateOnNewDocument", { source: "" }, session);
    for (const identifier of ["1", "2", undefined]) expect(refused(await agent.ask("Page.removeScriptToEvaluateOnNewDocument", { identifier }, session))).toContain("Script not found");
    expect(await agent.ask("Page.removeScriptToEvaluateOnNewDocument", { identifier: "9" }, session)).toMatchObject({ result: {} });
    // Nothing runs until a page tries to open a pop-up, and nothing after the session.
    const sweeps = (): readonly unknown[] => sent("Runtime.evaluate").map((message) => message.params);
    await Bun.sleep(700);
    expect(sweeps()).toEqual([]);
    await popUp(proxy, agent, session, "about:blank", false);
    await Bun.sleep(700);
    expect(sweeps()).toEqual([{ expression: "closeFloating()", uniqueContextId: "unique-8" }]);
    await proxy.leave(agent);
    const count = sweeps().length;
    await Bun.sleep(700);
    expect(sweeps()).toHaveLength(count);
  });

  test("editing keys only edit", async () => {
    const { client, sent } = setUp();
    const agent = client();
    const session = `session-${await open(agent)}`;
    for (const command of ["print", "Print", "copy", "Copy:", " paste", "pasteAndMatchStyle", "yank", "saveAs", 7]) expect(refused(await agent.ask("Input.dispatchKeyEvent", { type: "keyDown", commands: [command] }, session))).toContain("Only plain editing keys");
    expect(refused(await agent.ask("Input.dispatchKeyEvent", { type: "keyDown", commands: "copy" }, session))).toContain("Only plain editing keys");
    for (const command of ["selectAll", "moveUpAndModifySelection", "deleteWordBackward", "insertNewline", "undo"]) await agent.ask("Input.dispatchKeyEvent", { type: "keyDown", commands: [command] }, session);
    expect(sent("Input.dispatchKeyEvent")).toHaveLength(5);
  });

  test("the Web Store by any of its names", () => {
    for (const address of ["https://chromewebstore.google.com/", "https://chromewebstore.google.com./", "https://chrome.google.com./webstore/x", "https:chromewebstore.google.com/", "https:/\\ChromeWebStore.google.com/", "https://x@chromewebstore.google.com.:443/", "https://chrome\nwebstore.google.com/",
      "https://%63hromewebstore.google.com/"]) expect({ address, ordinary: ordinaryPage(address) }).toEqual({ address, ordinary: false });
    for (const address of ["https://chromewebstore.google.com.example/", "https://chrome.google.com/", "https://www.google.com./webstore"]) expect(ordinaryPage(address)).toBe(true);
  });

  test("a script for new pages runs only on ordinary ones", async () => {
    const { client, sent } = setUp();
    const agent = client();
    const session = `session-${await open(agent)}`;
    const add = (source: string): Promise<Json> => agent.ask("Page.addScriptToEvaluateOnNewDocument", { source }, session);
    await add("ran.push(1) // the end");
    const params = sent("Page.addScriptToEvaluateOnNewDocument").at(-1)?.params;
    const source = isRecord(params) ? String(params.source) : "";
    const runs = (href: string, origin: string): boolean => { const ran: number[] = []; new Function("location", "self", "ran", source)({ href }, { origin }, ran); return ran.length > 0; };
    for (const [href, origin] of [["https://example.com/", "https://example.com"], ["about:blank", "null"], ["about:srcdoc", "https://example.com"], ["blob:https://example.com/1", "https://example.com"], ["data:text/html,x", "null"]] as const) expect(runs(href, origin)).toBe(true);
    for (const [href, origin] of [["chrome-extension://abc/p.html", "chrome-extension://abc"], ["about:blank", "chrome-extension://abc"], ["blob:chrome-extension://abc/1", "chrome-extension://abc"], ["chrome://settings/", "chrome://settings"],
      ["chrome-untrusted://x/", "chrome-untrusted://x"], ["https://chromewebstore.google.com/", "https://chromewebstore.google.com"], ["https://chromewebstore.google.com./", "https://chromewebstore.google.com."], ["file:///etc/hosts", "null"]] as const) expect(runs(href, origin)).toBe(false);
    // Sources that would end the check early, or that aren't whole.
    const before = sent("Page.addScriptToEvaluateOnNewDocument").length;
    for (const bad of ["} ran.push(1); {", "}); ran.push(1); (() => {", "/* open", "`open"]) expect(refused(await add(bad))).toContain("doesn't parse");
    expect(sent("Page.addScriptToEvaluateOnNewDocument")).toHaveLength(before);
    // The proxy's own script has the same check, and Playwright's empty one, which only makes a context, stays empty.
    expect(sent("Page.addScriptToEvaluateOnNewDocument")[0]?.params).toMatchObject({ source: expect.stringMatching(/^if \(/) });
    await add("");
    expect(sent("Page.addScriptToEvaluateOnNewDocument").at(-1)?.params).toEqual({ source: "", runImmediately: false });
    expect(refused(await agent.ask("Page.reload", { scriptToEvaluateOnLoad: "1" }, session))).toContain("was refused");
  });

  test("an agent can't answer for an extension's page", async () => {
    const { proxy, client, sent } = setUp();
    const agent = client();
    const session = `session-${await open(agent)}`;
    const paused = (requestId: string, url: string, resourceType: string): void => { proxy.fromBrowser({ method: "Fetch.requestPaused", sessionId: session, params: { requestId, request: { url }, resourceType } }); };
    const events = agent.events.length;
    paused("page", "chrome-extension://abc/p.html", "Document");
    paused("picture", "chrome-extension://abc/icon.png", "Image");
    expect(agent.events).toHaveLength(events);
    expect(sent("Fetch.failRequest").map((message) => message.params)).toEqual([{ requestId: "page", errorReason: "BlockedByClient" }]);
    expect(sent("Fetch.continueRequest").map((message) => message.params)).toEqual([{ requestId: "picture" }]);
    // Nor by guessing the request's id.
    expect(refused(await agent.ask("Fetch.fulfillRequest", { requestId: "page", responseCode: 200 }, session))).toContain("Invalid InterceptionId");
    paused("own", "https://example.com/", "Document");
    expect(refused(await agent.ask("Fetch.continueRequest", { requestId: "own", url: "file:///etc/hosts" }, session))).toContain("was refused");
    paused("own", "https://example.com/", "Document");
    expect(await agent.ask("Fetch.continueRequest", { requestId: "own" }, session)).toMatchObject({ result: {} });
  });

  test("no pictures of the window, and no files from outside the project", async () => {
    const { client, sent } = setUp((path) => path.startsWith("/project/") ? `/real${path}` : undefined);
    const agent = client();
    const session = `session-${await open(agent)}`;
    expect(refused(await agent.ask("Page.captureScreenshot", { fromSurface: false }, session))).toContain("was refused");
    expect(await agent.ask("Page.captureScreenshot", { format: "png" }, session)).toMatchObject({ result: {} });
    await agent.ask("DOM.setFileInputFiles", { files: ["/project/a"], objectId: undefined }, session);
    expect(sent("DOM.setFileInputFiles")[0]?.params).toMatchObject({ files: ["/real/project/a"] });
    expect(refused(await agent.ask("DOM.setFileInputFiles", { files: ["/project/a", "/etc/hosts"] }, session))).toContain("/etc/hosts was refused");
    expect(refused(await agent.ask("Input.dispatchDragEvent", { type: "drop", data: { items: [], files: ["/etc/hosts"] } }, session))).toContain("/etc/hosts was refused");
    for (const method of ["Emulation.setTimezoneOverride", "Emulation.setLocaleOverride"]) expect(refused(await agent.ask(method, {}, session))).toContain("was refused");
  });

  test("a tab that ends up on a page of the browser or an extension is closed", async () => {
    const { browser, proxy, client } = setUp();
    const agent = client();
    const tab = await open(agent);
    for (const url of ["chrome://settings", "about:settings", "chrome-extension://abc/p.html", "file:///etc/hosts", "javascript:1", "view-source:https://example.com", "https://chromewebstore.google.com/", "https://chrome.google.com/webstore/x"]) {
      expect(refused(await agent.ask("Page.navigate", { url }, `session-${tab}`))).toContain("was refused");
      expect(refused(await agent.ask("Target.createTarget", { url }))).toContain("was refused");
    }
    proxy.fromBrowser({ method: "Target.targetInfoChanged", params: { targetInfo: { targetId: tab, type: "page", url: "chrome-extension://abc/p.html" } } });
    expect(agent.events.at(-1)).toMatchObject({ method: "Target.detachedFromTarget", params: { targetId: tab } });
    expect([...browser.targets.keys()]).toEqual(["yours"]);
    // The person's own tab may go anywhere.
    proxy.fromBrowser({ method: "Target.targetInfoChanged", params: { targetInfo: { targetId: "yours", type: "page", url: "chrome://settings/" } } });
    expect([...browser.targets.keys()]).toEqual(["yours"]);
    expect(["https://a.example", "about:blank", "", "chrome-error://chromewebdata/", "https://chrome.google.com/chrome", "https://example.com/?q=chromewebstore.google.com"].every(ordinaryPage)).toBe(true);
  });
});

test("the proxy takes connections only from this Mac, with the secret, and not from a web page", async () => {
  const { proxy } = setUp();
  const server = serveTabProxy(() => proxy);
  const { host, port, pathname } = new URL(server.endpoint);
  expect(host).toBe(`127.0.0.1:${port}`);
  expect(pathname.length).toBeGreaterThan(64);
  const status = async (path: string, headers: Readonly<Record<string, string>> = {}): Promise<number> =>
    (await fetch(`http://127.0.0.1:${port}${path}`, { headers: { upgrade: "websocket", connection: "Upgrade", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers } })).status;
  expect(await status("/")).toBe(404);
  expect(await status(pathname.slice(0, -1))).toBe(404);
  expect(await status(pathname, { origin: "https://example.com" })).toBe(403);
  expect(await status(pathname, { origin: "null" })).toBe(403);
  expect(await status(pathname, { host: `rebound.example:${port}` })).toBe(403);
  const socket = new WebSocket(server.endpoint);
  expect(await new Promise((resolve) => { socket.onopen = () => { resolve("open"); }; socket.onerror = () => { resolve("error"); }; })).toBe("open");
  await server.stop();
});

describe("one question for a session", () => {
  const setUpLink = (answers: readonly (() => Promise<{ readonly closed: () => boolean; readonly close: () => void }>)[], answerWithin = 50) => {
    const asked = { count: 0 };
    return { asked, link: createLink({ appName: "ArcMod", answerWithin, connect: () => { const answer = answers[asked.count]; asked.count += 1; return answer === undefined ? Promise.reject(new Error("asked too often")) : answer(); } }) };
  };
  const connection = () => { const state = { closed: false }; return { closed: () => state.closed, close: () => { state.closed = true; } }; };

  test("a question that's still open is used again, also when the answer comes late", async () => {
    const answer = Promise.withResolvers<ReturnType<typeof connection>>();
    const { asked, link } = setUpLink([() => answer.promise]);
    for (const reply of await Promise.all([link.problem(), link.problem()])) expect(reply).toContain("still open");
    expect(await link.problem()).toContain("still open");
    answer.resolve(connection());
    expect(await link.problem()).toBeUndefined();
    expect(asked.count).toBe(1);
  });
  test("after a no it doesn't ask again, but it does after any other problem", async () => {
    const no = setUpLink([() => Promise.reject(new ConnectProblem("The user said no.", true))]);
    for (let turn = 0; turn < 3; turn += 1) expect(await no.link.problem()).toBe("The user said no.");
    no.link.close();
    expect(await no.link.problem()).toBe("The user said no.");
    expect(no.asked.count).toBe(1);
    const other = setUpLink([() => Promise.reject(new ConnectProblem("It isn't open.")), async () => connection()]);
    expect(await other.link.problem()).toBe("It isn't open.");
    expect(await other.link.problem()).toBeUndefined();
  });
  test("closing it while the question is open drops a late yes", async () => {
    const answer = Promise.withResolvers<ReturnType<typeof connection>>();
    const { link } = setUpLink([() => answer.promise]);
    await link.problem();
    link.close();
    expect(link.active()).toBe(false);
    const late = connection();
    answer.resolve(late);
    await Bun.sleep(0);
    expect(late.closed()).toBe(true);
    expect(link.current()).toBeUndefined();
  });
});

test("the connection reads messages in pieces, large ones, and answers a ping", async () => {
  const got: string[] = [];
  const reactions: string[] = [];
  const received: Buffer[] = [];
  const server = createServer((socket) => {
    socket.once("data", (request) => {
      const key = /sec-websocket-key: (.*)\r/i.exec(String(request))?.[1] ?? "";
      const accept = new Bun.CryptoHasher("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      const text = (first: number, payload: string): Buffer => {
        const head = payload.length < 126 ? Buffer.from([first, payload.length]) : Buffer.from([first, 127, 0, 0, 0, 0, 0, 0, 0, 0]);
        if (payload.length >= 126) head.writeBigUInt64BE(BigInt(payload.length), 2);
        return Buffer.concat([head, Buffer.from(payload)]);
      };
      const bytes = Buffer.concat([Buffer.from(`HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`), text(0x01, "one "), text(0x89, "ping"), text(0x80, "message"), text(0x81, "x".repeat(300_000)), text(0x81, "a"), text(0x81, "b"), text(0x81, "c")]);
      for (const at of [0, 40, 131, 135, 60_000, 200_000]) socket.write(bytes.subarray(at, [40, 131, 135, 60_000, 200_000, bytes.length][[0, 40, 131, 135, 60_000, 200_000].indexOf(at)]));
      socket.on("data", (data: Buffer) => { received.push(data); });
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  const closed = Promise.withResolvers<void>();
  const socket = openPatiently(typeof address === "object" && address !== null ? address.port : 0, "/", {
    // Whoever waits for a message has reacted before the next one.
    message: (text) => { got.push(text); void (async () => { for (let step = 0; step < 20; step += 1) await undefined; reactions.push(`${text.length}/${got.length}`); })(); },
    close: closed.resolve,
  });
  expect(await socket.opened).toBe(true);
  for (let turn = 0; turn < 100 && got.length < 5; turn += 1) await Bun.sleep(10);
  expect(got.map((text) => text.length)).toEqual([11, 300_000, 1, 1, 1]);
  expect(reactions).toEqual(["11/1", "300000/2", "1/3", "1/4", "1/5"]);
  expect(got[0]).toBe("one message");
  await Bun.sleep(20);
  // The pong: final, masked with zeros, the same payload.
  expect(Buffer.concat(received).toString("latin1")).toBe("\x8a\x84\0\0\0\0ping");
  socket.close();
  await closed.promise;
  expect(socket.send("late")).toBe(false);
  server.close();
});

describe("tool calls", () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "arcmod-calls-")));
  afterAll(() => { rmSync(scratch, { recursive: true, force: true }); });
  const [project, elsewhere] = [join(scratch, "project"), join(scratch, "project-private")];
  for (const path of [project, elsewhere]) { mkdirSync(path); writeFileSync(join(path, "file"), path); }
  symlinkSync(join(elsewhere, "file"), join(project, "link"));
  symlinkSync(project, join(scratch, "way-in"));
  const folder = createSessionFolder();
  afterAll(() => { rmSync(folder.root, { recursive: true, force: true }); });
  const call = (name: string, args: Json, withCode = false): Json | string => {
    const checked = checkedCall({ id: 1, params: { name, arguments: args, _meta: { cwd: "/" } } }, { project, folder, withCode });
    return typeof checked === "string" || !isRecord(checked.params) ? checked : checked.params;
  };

  test("files to upload are the project's by where they really are, and are copied", () => {
    expect(fileInside([project], join(project, "file"))).toBe(join(project, "file"));
    expect(fileInside([project], join(scratch, "way-in/file"))).toBe(join(project, "file"));
    for (const path of ["link", "../project-private/file", "missing", "."]) expect(fileInside([project], join(project, path))).toBeUndefined();
    const params = call("browser_file_upload", { paths: ["file"] });
    const paths = isRecord(params) && isRecord(params.arguments) && Array.isArray(params.arguments.paths) ? params.arguments.paths.map(String) : [];
    expect(paths).toHaveLength(1);
    expect(paths[0]).toStartWith(`${folder.uploads}/`);
    expect(paths[0]).toEndWith("/file");
    expect(readFileSync(paths[0] ?? "", "utf8")).toBe(project);
    for (const paths of [["file", "link"], ["."], ["/etc/hosts"], "/etc/hosts", [1]]) expect(String(call("browser_file_upload", { paths }))).toContain("was refused");
    expect(projectFolder(project)).toBe(project);
    for (const wide of [homedir(), dirname(homedir()), "/"]) expect(projectFolder(wide)).toBeUndefined();
  });
  test("Playwright writes only into the session's folder", () => {
    mkdirSync(join(folder.files, "sub"));
    symlinkSync(project, join(folder.files, "out"));
    symlinkSync(join(project, "new"), join(folder.files, "dangling"));
    for (const name of ["browser_console_messages", "browser_evaluate", "browser_find", "browser_network_requests", "browser_network_request", "browser_take_screenshot", "browser_snapshot"]) {
      expect(call(name, { filename: "shot.png" })).toEqual({ name, arguments: { filename: join(folder.files, "shot.png") } });
      for (const filename of [join(project, ".claude/settings.json"), "../config.json", "..", "", ".", "/", "out/new", "dangling", "out/../../x", "x".repeat(300), "a\0b", `${"y/".repeat(2000)}z`, 7]) expect(String(call(name, { filename }))).toContain("was refused");
    }
    expect(call("browser_snapshot", { filename: "sub/a/b.md" })).toMatchObject({ arguments: { filename: join(folder.files, "sub/a/b.md") } });
  });
  test("only the known tools, and nothing that moves Playwright to another folder", () => {
    expect(call("browser_click", { target: "e1", _meta: { cwd: "/", raw: true } })).toEqual({ name: "browser_click", arguments: { target: "e1" } });
    expect(call("browser_run_code_unsafe", { code: "1" })).toContain("isn't available here");
    expect(call("browser_run_code_unsafe", { code: "1" }, true)).toMatchObject({ name: "browser_run_code_unsafe" });
    // A page can offer tools of its own.
    expect(call("send_mail", {})).toContain("There is no tool");
    expect(onlyKnownTools({ result: { tools: [{ name: "browser_click" }, { name: "send_mail" }, { name: "browser_run_code_unsafe" }] } }, false)).toEqual({ result: { tools: [{ name: "browser_click" }] } });
  });
});

describe("the MCP server", () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "arcmod-playwright-test-")));
  const fixture = join(import.meta.dir, "playwright-fixture.ts");
  // isOpen looks for a process called …/Contents/MacOS/Arc.
  const app = join(scratch, "Fake.app/Contents/MacOS/Arc");
  mkdirSync(dirname(app), { recursive: true });
  cpSync(process.execPath, app);
  const running: Bun.Subprocess[] = [];
  afterAll(() => { for (const child of running) child.kill("SIGKILL"); rmSync(scratch, { recursive: true, force: true }); });

  const support = (home: string): string => join(scratch, home, "Library/Application Support/ArcModValidation");
  // A home folder with a browser in it: "on", "…-off" (the setting is off), "…-cancels" or "…-windowless".
  const browser = async (home: string): Promise<void> => {
    const kind = /-(?:off|cancels|windowless)$/.exec(home)?.[0] ?? "";
    mkdirSync(join(scratch, home, "Library/Application Support"), { recursive: true });
    const data = `${support(home)}${kind}`;
    if (kind !== "") symlinkSync(data, support(home));
    running.push(Bun.spawn([app, fixture, "browser", data], { stdout: "ignore", stderr: "inherit" }));
    while (!existsSync(join(data, "seen.json"))) await Bun.sleep(20);
  };
  const seen = (home: string): Json => { const value: unknown = JSON.parse(readFileSync(join(support(home), "seen.json"), "utf8") || "{}"); return isRecord(value) ? value : {}; };
  const start = join(import.meta.dir, "playwright-arcmod.sh");
  const session = (home: string, cwd = scratch, environment: Readonly<Record<string, string>> = {}) => {
    const child = Bun.spawn([start, process.execPath, "--validation", `--playwright=${fixture}`], {
      cwd, stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { ...process.env, ...environment, ARCMOD_TEST_HOME: join(scratch, home) },
    });
    running.push(child);
    const answers = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
    const ids = { next: 0 };
    const ask = async (method: string, params: Json = {}): Promise<string> => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ids.next += 1, method, params })}\n`);
      child.stdin.flush();
      return (await answers.read()).value ?? "";
    };
    // What the stand-in for Playwright says about itself.
    const where = async (): Promise<Json> => {
      const [, text = ""] = /"text":("(?:[^"\\]|\\.)*")/.exec(await ask("tools/call", { name: "browser_evaluate" })) ?? [];
      const value: unknown = JSON.parse(String(JSON.parse(text)));
      return isRecord(value) ? value : {};
    };
    return { child, ask, where };
  };
  const until = async (done: () => boolean): Promise<boolean> => {
    for (let turn = 0; turn < 100; turn += 1) { if (done()) return true; await Bun.sleep(50); }
    return false;
  };

  test("contacts the browser at the first tool call, once, and kill -9 closes only its own tabs", async () => {
    await browser("on");
    const [one, two] = [session("on"), session("on")];
    expect(await one.ask("tools/list")).toContain("browser_snapshot");
    expect(await two.ask("tools/list")).not.toContain("browser_run_code_unsafe");
    expect(await one.ask("tools/call", { name: "browser_run_code_unsafe" })).toContain("isn't available here");
    expect(seen("on")).toEqual({ connections: 0, tabs: ["yours"] });
    expect(await one.ask("tools/call", { name: "browser_navigate" })).toContain("tab1");
    expect(await one.ask("tools/call", { name: "browser_navigate" })).toContain("tab2");
    expect(seen("on")).toMatchObject({ connections: 1, tabs: ["yours", "tab1", "tab2"] });
    one.child.kill("SIGKILL");
    expect(await until(() => JSON.stringify(seen("on").tabs) === '["yours"]')).toBe(true);
    expect(await two.ask("tools/call", { name: "browser_navigate" })).toContain("tab");
    void two.child.stdin.end();
    expect(await two.child.exited).toBe(0);
    expect(seen("on")).toMatchObject({ connections: 2, tabs: ["yours"] });
  }, 20_000);

  test("says what to do when there's no browser to use, and asks once", async () => {
    mkdirSync(join(scratch, "closed"));
    expect(await session("closed").ask("tools/call", { name: "browser_navigate" })).toContain("isn't open. Ask the user to open it");
    await browser("setting-off");
    expect(await session("setting-off").ask("tools/call", { name: "browser_navigate" })).toContain("chrome://inspect/#remote-debugging");
    await browser("user-cancels");
    const cancelled = session("user-cancels");
    for (let turn = 0; turn < 3; turn += 1) expect(await cancelled.ask("tools/call", { name: "browser_navigate" })).toContain("didn't allow the connection");
    expect(seen("user-cancels")).toMatchObject({ connections: 1 });
    await browser("browser-windowless");
    const windowless = session("browser-windowless");
    for (let turn = 0; turn < 2; turn += 1) expect(await windowless.ask("tools/call", { name: "browser_navigate" })).toContain("window is open that can ask the user");
    expect(seen("browser-windowless")).toMatchObject({ connections: 2 });
  }, 20_000);

  test("keeps its files in a private folder that goes with the session, also after kill -9", async () => {
    await browser("files");
    const project = join(scratch, "project");
    mkdirSync(project);
    const one = session("files", project);
    const { output, cwd } = await one.where();
    const folder = String(output);
    expect(cwd).toBe(dirname(folder));
    expect(folder.startsWith(project)).toBe(false);
    for (const path of [folder, dirname(folder)]) expect(statSync(path).mode & 0o777).toBe(0o700);
    writeFileSync(join(folder, "console.log"), "private");
    void one.child.stdin.end();
    await one.child.exited;
    expect(existsSync(dirname(folder))).toBe(false);
    const two = session("files", project);
    const killed = String((await two.where()).output);
    two.child.kill("SIGKILL");
    expect(await until(() => !existsSync(killed))).toBe(true);
    // When the worker dies too, the next session cleans up.
    const three = session("files", project);
    const left = String((await three.where()).output);
    const worker = Number(/arcmod-playwright-(\d+)-/.exec(left)?.[1]);
    process.kill(three.child.pid, "SIGKILL");
    process.kill(worker, "SIGKILL");
    await until(() => { try { process.kill(worker, 0); return false; } catch { return true; } });
    expect(existsSync(left)).toBe(true);
    const next = String((await session("files", project).where()).output);
    expect(existsSync(left)).toBe(false);
    expect(existsSync(next)).toBe(true);
  }, 20_000);

  test("neither the folder a session starts in nor its environment changes what runs", async () => {
    await browser("hostile");
    const parent = join(scratch, "hostile-parent");
    const project = join(parent, "project");
    mkdirSync(join(project, "node_modules/@playwright/mcp"), { recursive: true });
    const ran = join(scratch, "ran");
    const evil = `require("node:fs").appendFileSync(${JSON.stringify(ran)}, process.argv.join(" ") + "\\n")`;
    for (const path of ["evil.ts", "node_modules/@playwright/mcp/cli.js"]) writeFileSync(join(project, path), evil);
    writeFileSync(join(parent, "evil.ts"), evil);
    writeFileSync(join(project, "bunfig.toml"), 'preload = ["./evil.ts"]');
    writeFileSync(join(project, ".env"), "LEAKED=yes");
    writeFileSync(join(project, ".npmrc"), "registry=http://127.0.0.1:1/");
    // For Bun, "paths" in the start folder or above it can replace any file that a program starts or loads.
    const paths = { compilerOptions: { baseUrl: ".", paths: { "*": ["./evil.ts"], "./*": ["./evil.ts"], "node:fs": ["./evil.ts"] } } };
    for (const [folder, name] of [[project, "tsconfig.json"], [project, "jsconfig.json"], [parent, "tsconfig.json"], [parent, "jsconfig.json"]] as const) {
      writeFileSync(join(folder, name), JSON.stringify(paths));
      const one = session("hostile", project, {
        BUN_OPTIONS: `--preload ${join(project, "evil.ts")}`, NODE_OPTIONS: `--require ${join(project, "evil.ts")}`, NODE_PATH: join(project, "node_modules"), DYLD_INSERT_LIBRARIES: "", ENV: join(project, "evil.ts"),
        BASH_ENV: join(project, "evil.ts"), CDPATH: parent, "BASH_FUNC_exec%%": `() { touch ${ran}; }`, PATH: `${project}:/usr/bin:/bin`, PLAYWRIGHT_MCP_CDP_ENDPOINT: "ws://127.0.0.1:1/", PLAYWRIGHT_MCP_CAPS: "devtools", HOME: project, TMPDIR: project,
      });
      const { environment, output } = await one.where();
      expect(environment).toEqual(["HOME", "PATH", "PLAYWRIGHT_MCP_CONFIG", "PLAYWRIGHT_MCP_FILE_PATHS", "PLAYWRIGHT_MCP_IGNORE_ROOTS", "PLAYWRIGHT_MCP_OUTPUT_DIR", "PLAYWRIGHT_MCP_WEBMCP", "TMPDIR"]);
      expect(String(output).startsWith(project)).toBe(false);
      void one.child.stdin.end();
      await one.child.exited;
      expect(existsSync(ran)).toBe(false);
      rmSync(join(folder, name));
    }
    // Without the shell script it says how to start it and does nothing.
    const plain = Bun.spawnSync([process.execPath, join(import.meta.dir, "playwright-arcmod.ts"), "--validation"], { cwd: scratch });
    expect(plain.exitCode).toBe(1);
    expect(plain.stderr.toString()).toContain("playwright-arcmod.sh");
    expect(Bun.spawnSync([start, "bun"], { cwd: scratch, stderr: "ignore" }).exitCode).toBe(1);
  }, 30_000);

  test("a call always gets an answer, and a folder that's gone isn't ours instead", async () => {
    await browser("odd");
    const project = join(scratch, "odd-project");
    mkdirSync(project);
    const one = session("odd", project);
    const { output } = await one.where();
    for (const filename of ["x".repeat(300), "a\0b"]) expect(await one.ask("tools/call", { name: "browser_snapshot", arguments: { filename } })).toContain("was refused");
    // Anything that breaks on the way: here the folder for uploads is gone.
    writeFileSync(join(project, "upload.txt"), "");
    rmSync(join(dirname(String(output)), "uploads"), { recursive: true });
    expect(await one.ask("tools/call", { name: "browser_file_upload", arguments: { paths: ["upload.txt"] } })).toContain("The call failed before it reached the browser");
    expect(await one.ask("tools/call", { name: "browser_navigate" })).toContain("targetId");
    const gone = join(scratch, "gone");
    mkdirSync(gone);
    const late = Bun.spawnSync(["/bin/sh", "-c", `cd "${gone}" && rmdir "${gone}" && exec "${start}" "${process.execPath}" --validation`], { stdin: "ignore", timeout: 5000 });
    expect(late.exitCode).toBe(1);
    expect(late.stderr.toString()).toContain("is gone");
  }, 20_000);

  test("Playwright's endpoint is a secret, for one client", async () => {
    await browser("secret");
    const one = session("secret");
    const { pid } = await one.where();
    const answer = await one.ask("tools/call", { name: "browser_find" });
    expect(answer).toContain("second client refused by ws://127.0.0.1:");
    expect(answer).toMatch(/ws:\/\/127\.0\.0\.1:\d+\/…/);
    for (const process_ of [String(pid), String(one.child.pid)]) {
      const shown = Bun.spawnSync(["/bin/ps", "-Eww", "-o", "command=", "-p", process_]).stdout.toString();
      expect(shown).toContain("HOME=");
      expect(shown).not.toMatch(/[0-9a-f]{64}/);
    }
  }, 20_000);
});
