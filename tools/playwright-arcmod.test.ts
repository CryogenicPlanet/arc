import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createFakeBrowser } from "./playwright-fixture";
import { createTabProxy, isRecord, ordinaryPage, serveTabProxy, type Client, type Json, type TabProxy } from "./tab-proxy";

interface Asker extends Client { readonly events: Json[]; readonly ask: (method: string, params?: Json, sessionId?: string) => Promise<Json> }
const setUp = () => {
  const browser = createFakeBrowser((message) => { proxy.fromBrowser(message); });
  const proxy = createTabProxy((message) => { browser.receive(message); return true; });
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
    expect(sent("Target.createTarget")[0]?.params).toEqual({ url: "about:blank", background: true });
    expect(await agent.ask("Target.getTargets")).toMatchObject({ result: { targetInfos: [{ targetId: tab }] } });
    expect(agent.events).toHaveLength(1);
    expect(agent.events[0]).toMatchObject({ method: "Target.attachedToTarget", params: { sessionId: `session-${tab}` } });
    // The browser would attach to every tab and hold new ones.
    expect(sent("Target.setAutoAttach")).toEqual([]);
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
    const { browser, client, sent } = setUp();
    browser.targets.set("yours", { targetId: "yours", type: "page", url: "https://mail.example/", browserContextId: "incognito" });
    expect(refused(await client().ask("Target.createTarget", { url: "about:blank" }))).toContain("No ArcMod window");
    expect(sent("Target.createTarget")).toEqual([]);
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
  expect(leftovers).toEqual(["tab1"]);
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
    expect(sent("Target.createTarget").slice(1).map((message) => message.params)).toEqual([{ url: "about:blank", background: true }]);
    expect(agent.events.at(-1)).toMatchObject({ method: "Target.attachedToTarget", params: { targetInfo: { targetId: "tab2", openerId: tab } } });
    expect(sent("Page.navigate")).toMatchObject([{ sessionId: "session-tab2", params: { url: "https://example.com/dropped" } }]);
    // Dialogs are taken care of before the page loads.
    const order = browser.received.filter((message) => message.sessionId === "session-tab2").map((message) => message.method);
    expect(order).toEqual(["Page.enable", "Page.addScriptToEvaluateOnNewDocument", "Page.navigate"]);
    // Another site can tell that a page sent it there. A frame's pop-up belongs to the page around the frame.
    proxy.fromBrowser({ method: "Target.attachedToTarget", sessionId: session, params: { sessionId: "frame", targetInfo: { targetId: "frame", type: "iframe", url: "https://ads.example/" } } });
    await popUp(proxy, agent, "frame", "https://bank.example/");
    await Bun.sleep(350);
    expect(sent("Page.navigate")).toHaveLength(1);
    expect(sent("Runtime.evaluate")).toMatchObject([{ sessionId: "session-tab3", params: { expression: 'location.href = "https://bank.example/"' } }]);
    expect(agent.events.at(-1)).toMatchObject({ params: { targetInfo: { targetId: "tab3", openerId: tab } } });
    // One that's still waiting when the session ends isn't opened any more.
    await popUp(proxy, agent, session, "https://example.com/late");
    await proxy.leave(agent);
    await Bun.sleep(350);
    expect(sent("Target.createTarget")).toHaveLength(3);
    expect([...browser.targets.keys()]).toEqual(["yours"]);
  });

  test("a pop-up that ArcMod opens isn't opened twice, and is the agent's even if the browser doesn't say so", async () => {
    const { browser, proxy, client, sent } = setUp();
    const agent = client();
    const tab = await open(agent);
    await popUp(proxy, agent, `session-${tab}`, "https://example.com/opened");
    for (const [method, url] of [["Target.targetCreated", ""], ["Target.targetInfoChanged", "https://example.com/opened"]] as const) {
      const targetInfo = { targetId: "arc", type: url === "" ? "other" : "page", url, browserContextId: "default" };
      browser.targets.set("arc", targetInfo);
      proxy.fromBrowser({ method, params: { targetInfo } });
    }
    // The person's tab goes to the same address, and a new one of theirs to another.
    proxy.fromBrowser({ method: "Target.targetInfoChanged", params: { targetInfo: { targetId: "yours", type: "page", url: "https://example.com/opened" } } });
    browser.targets.set("new", { targetId: "new", type: "page", url: "https://news.example/" });
    proxy.fromBrowser({ method: "Target.targetCreated", params: { targetInfo: browser.targets.get("new") } });
    await Bun.sleep(350);
    expect(sent("Target.createTarget")).toHaveLength(1);
    expect(agent.events.at(-1)).toMatchObject({ method: "Target.attachedToTarget", params: { sessionId: "session-arc", targetInfo: { openerId: tab } } });
    await proxy.leave(agent);
    expect([...browser.targets.keys()]).toEqual(["yours", "new"]);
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
      event("Fetch.requestPaused", { responseHeaders: [{ name: "Accept", value: "*/*" }, { name: "Set-Cookie", value: "id=secret" }] }),
    ]) {
      expect(text).toContain("*/*");
      expect(text).not.toContain("secret");
    }
    await agent.ask("Fetch.fulfillRequest", { requestId: "1", responseCode: 200, responseHeaders: [{ name: "Set-Cookie", value: "id=" }, { name: "Accept", value: "*/*" }] }, session);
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
    new Function("window", "console", "HTMLFormElement", source)(window, { warn: (line: string) => { said.push(line); } }, class {});
    const answers = ["alert", "confirm", "prompt", "print"].map((name) => { const dialog = window[name]; return typeof dialog === "function" ? dialog("sure?") as unknown : "missing"; });
    expect(answers).toEqual([undefined, false, null, undefined]);
    expect(said[1]).toContain('confirm("sure?") was answered Cancel');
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
    for (const [type, url] of [["iframe", "https://ads.example/"], ["worker", "blob:x"], ["service_worker", "https://mail.example/sw.js"], ["shared_worker", "https://mail.example/shared.js"], ["iframe", "chrome-extension://abc/menu.html"]] as const) child(type, url);
    expect(agent.events.slice(1).map((event) => isRecord(event.params) && event.params.sessionId)).toEqual(["iframe https://ads.example/", "worker blob:x"]);
    const hidden = ["service_worker https://mail.example/sw.js", "shared_worker https://mail.example/shared.js", "iframe chrome-extension://abc/menu.html"];
    expect(sent("Runtime.runIfWaitingForDebugger").map((message) => message.sessionId)).toEqual(hidden);
    expect(sent("Target.detachFromTarget").map((message) => isRecord(message.params) && message.params.sessionId)).toEqual(hidden);
    expect(refused(await agent.ask("Runtime.enable", {}, "iframe chrome-extension://abc/menu.html"))).toContain("Session with given id not found");
  });

  test("scripts run only as the page, never as an extension", async () => {
    const { proxy, client } = setUp();
    const agent = client();
    const session = `session-${await open(agent)}`;
    const context = (id: number, origin: string): void => { proxy.fromBrowser({ method: "Runtime.executionContextCreated", sessionId: session, params: { context: { id, origin } } }); };
    context(1, "https://example.com");
    context(2, "chrome-extension://abc");
    proxy.fromBrowser({ method: "Runtime.consoleAPICalled", sessionId: session, params: { executionContextId: 2, args: [{ objectId: "x" }] } });
    expect(agent.events).toHaveLength(2);
    expect(await agent.ask("Runtime.evaluate", { expression: "1", contextId: 1 }, session)).toMatchObject({ result: {} });
    for (const params of [{ contextId: 2 }, {}, { uniqueContextId: "2" }]) expect(refused(await agent.ask("Runtime.evaluate", { expression: "1", ...params }, session))).toContain("Cannot find context");
    expect(refused(await agent.ask("Runtime.callFunctionOn", { functionDeclaration: "()=>1", executionContextId: 2 }, session))).toContain("Cannot find context");
    expect(await agent.ask("Runtime.callFunctionOn", { functionDeclaration: "()=>1", objectId: "9.1.1" }, session)).toMatchObject({ result: {} });
    // An object of the extension's script, by a guessed id.
    for (const params of [{ objectId: "9.2.1" }, { objectId: "9.1.1", arguments: [{ objectId: "9.2.1" }] }]) expect(refused(await agent.ask("Runtime.callFunctionOn", { functionDeclaration: "()=>1", ...params }, session))).toContain("Cannot find context");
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

describe("the MCP server", () => {
  const scratch = mkdtempSync(join(tmpdir(), "arcmod-playwright-"));
  const fixture = join(import.meta.dir, "playwright-fixture.ts");
  const npx = join(scratch, "bin/npx");
  mkdirSync(dirname(npx));
  writeFileSync(npx, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" npx\n`);
  chmodSync(npx, 0o755);
  // isOpen looks for a process called …/Contents/MacOS/Arc.
  const app = join(scratch, "Fake.app/Contents/MacOS/Arc");
  mkdirSync(dirname(app), { recursive: true });
  cpSync(process.execPath, app);
  const running: Bun.Subprocess[] = [];
  afterAll(() => { for (const child of running) child.kill("SIGKILL"); rmSync(scratch, { recursive: true, force: true }); });

  const support = (home: string): string => join(scratch, home, "Library/Application Support/ArcModValidation");
  // A home folder with a browser in it: "on", "…-off" (the setting is off) or "…-refuses" (Allow isn't chosen).
  const browser = async (home: string): Promise<void> => {
    const kind = /-(?:off|refuses)$/.exec(home)?.[0] ?? "";
    mkdirSync(join(scratch, home, "Library/Application Support"), { recursive: true });
    const data = `${support(home)}${kind}`;
    if (kind !== "") Bun.spawnSync(["ln", "-s", data, support(home)]);
    running.push(Bun.spawn([app, fixture, "browser", data], { stdout: "ignore", stderr: "inherit" }));
    while (!existsSync(join(data, "seen.json"))) await Bun.sleep(20);
  };
  const seen = (home: string): Json => { const value: unknown = JSON.parse(readFileSync(join(support(home), "seen.json"), "utf8") || "{}"); return isRecord(value) ? value : {}; };
  const session = (home: string) => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "playwright-arcmod.ts"), "--validation"], {
      stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { ...process.env, HOME: join(scratch, home), PATH: `${dirname(npx)}:${process.env.PATH ?? ""}` },
    });
    running.push(child);
    const answers = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
    const ask = async (method: string): Promise<string> => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} })}\n`);
      child.stdin.flush();
      return (await answers.read()).value ?? "";
    };
    return { child, ask };
  };
  const until = async (done: () => boolean): Promise<boolean> => {
    for (let turn = 0; turn < 100; turn += 1) { if (done()) return true; await Bun.sleep(50); }
    return false;
  };

  test("contacts the browser at the first tool call, once, and kill -9 closes only its own tabs", async () => {
    await browser("on");
    const [one, two] = [session("on"), session("on")];
    expect(await one.ask("tools/list")).toContain("tools");
    expect(await two.ask("tools/list")).toContain("tools");
    expect(seen("on")).toEqual({ connections: 0, tabs: ["yours"] });
    expect(await one.ask("tools/call")).toContain("tab1");
    expect(await one.ask("tools/call")).toContain("tab2");
    expect(seen("on")).toMatchObject({ connections: 1, tabs: ["yours", "tab1", "tab2"] });
    one.child.kill("SIGKILL");
    expect(await until(() => JSON.stringify(seen("on").tabs) === '["yours"]')).toBe(true);
    expect(await two.ask("tools/call")).toContain("tab");
    void two.child.stdin.end();
    expect(await two.child.exited).toBe(0);
    expect(seen("on")).toMatchObject({ connections: 2, tabs: ["yours"] });
  }, 20_000);

  test("says what to do when there's no browser to use", async () => {
    mkdirSync(join(scratch, "closed"));
    expect(await session("closed").ask("tools/call")).toContain("isn't open. Ask the user to open it");
    await browser("setting-off");
    expect(await session("setting-off").ask("tools/call")).toContain("chrome://inspect/#remote-debugging");
    await browser("user-refuses");
    expect(await session("user-refuses").ask("tools/call")).toContain("didn't allow the connection");
  }, 20_000);
});
