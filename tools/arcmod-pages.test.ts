// The arcmod command's work on pages, with a stand-in for the browser behind the tab proxy.
import { describe, expect, test } from "bun:test";
import { createNumbers, type Numbers } from "./arcmod-session";
import { createPages, type Pages } from "./arcmod-pages";
import { decode, type Operation } from "./arcmod-operations";
import type { Answer } from "./arcmod-text";
import { eventLine } from "./arcmod-watch";
import { isRecord, type Client, type Json, type TabProxy } from "./tab-proxy";

// With `hidesFrames`, the frames in it are there but can't be seen.
interface FakeTab { hidesFrames?: boolean; readonly id: string; url: string; title: string; texts: string[]; loads: number; isLoading: boolean; readonly changes: Map<string, () => void> }
const never = new AbortController().signal;
// A frame that no session has.
const hiddenFrame = "X1";
const setUp = ({ numbers }: { readonly numbers?: Numbers } = {}) => {
  const tabs = new Map<string, FakeTab>();
  const state: { client?: Client; next: number } = { next: 0 };
  const tell = (method: string, params: Json, tab?: FakeTab): void => { state.client?.send({ method, params, ...(tab === undefined ? {} : { sessionId: `session-${tab.id}` }) }); };
  const context = (tab: FakeTab): void => { tell("Runtime.executionContextCreated", { context: { id: tab.loads, auxData: { isDefault: true, frameId: tab.id } } }, tab); };
  const changed = (tab: FakeTab): void => { for (const [key, change] of tab.changes) { tab.changes.delete(key); change(); } };
  // The tab shows another page, as after a sign-in on another site.
  const show = (tab: FakeTab, url: string, texts: readonly string[] = [], title = ""): void => {
    Object.assign(tab, { url, title, texts: [...texts], loads: tab.loads + 1 });
    tab.changes.clear();
    tell("Runtime.executionContextsCleared", {}, tab);
    tell("Page.frameNavigated", { frame: { id: tab.id, url } }, tab);
    context(tab);
    tell("Page.loadEventFired", {}, tab);
  };
  const close = (tab: FakeTab): void => { tabs.delete(tab.id); tell("Target.detachedFromTarget", { sessionId: `session-${tab.id}` }); };
  const open = (openerId?: string): FakeTab => {
    const tab: FakeTab = { id: `T${state.next += 1}`, url: "about:blank", title: "", texts: [], loads: 1, isLoading: false, changes: new Map() };
    tabs.set(tab.id, tab);
    tell("Target.attachedToTarget", { sessionId: `session-${tab.id}`, targetInfo: { targetId: tab.id, type: "page", ...(openerId === undefined ? {} : { openerId }) } });
    return tab;
  };
  const kit = (tab: FakeTab, name: string, [first]: readonly unknown[]): unknown => {
    switch (name) {
      case "shows": { const wanted = String(JSON.parse(/^internal:text=(.*)i$/s.exec(String(first))?.[1] ?? '""')).toLowerCase(); return tab.texts.some((text) => text.toLowerCase().includes(wanted)); }
      case "outline": return { json: [], baseURI: tab.url, frames: [] };
      case "render": return tab.texts.map((text, index) => `- text [ref=e${index + 1}]: ${text}`).join("\n");
      case "isReady": return !tab.isLoading;
      case "isVisible": return tab.hidesFrames !== true;
      default: return false;
    }
  };
  const answer = (tab: FakeTab, method: string, params: Json): Json | Promise<Json> => {
    switch (method) {
      case "Page.getFrameTree": return { frameTree: { frame: { id: tab.id, url: tab.url } } };
      case "Runtime.enable": context(tab); return {};
      case "Page.navigate": show(tab, String(params.url)); return {};
      case "Page.createIsolatedWorld": return { executionContextId: 1000 + tab.loads };
      case "Runtime.evaluate": {
        const said = String(params.expression);
        if (said.includes("arcmodKit")) return { result: { objectId: "kit" } };
        if (said.includes("forever")) return Promise.withResolvers<Json>().promise;
        return { result: { value: said.includes("readyState") ? tab.isLoading ? "loading" : "complete" : said.includes("title") ? tab.title : said.includes("innerText") ? tab.texts.join("\n") : tab.loads } };
      }
      case "Runtime.callFunctionOn": {
        const name = /this\["(\w+)"\]/.exec(String(params.functionDeclaration))?.[1];
        const given = Array.isArray(params.arguments) ? params.arguments.map((one: unknown) => isRecord(one) ? one.value : undefined) : [];
        if (name === undefined) return { result: { value: 1 } };
        if (name === "forget") { tab.changes.delete(String(given[0])); return { result: {} }; }
        if (name === "nextChange") return new Promise((resolve) => { tab.changes.set(String(given[0]), () => { resolve({ result: {} }); }); });
        return { result: { value: kit(tab, name, given) } };
      }
      default: return {};
    }
  };
  const proxy = {
    placeNext: () => undefined,
    leave: async () => undefined,
    fromClient: async (client: Client, message: Json) => {
      state.client = client;
      const { id, method, sessionId } = message;
      const params = isRecord(message.params) ? message.params : {};
      if (method === "Target.createTarget") { client.send({ id, result: { targetId: open().id } }); return; }
      const closing = tabs.get(String(params.targetId));
      if (method === "Target.closeTarget" && closing !== undefined) { close(closing); client.send({ id, result: {} }); return; }
      const tab = tabs.get(String(sessionId).replace("session-", ""));
      const isElsewhere = method === "Page.createIsolatedWorld" && params.frameId === hiddenFrame;
      client.send(tab !== undefined && isElsewhere ? { id, error: { message: "No frame for given id found" }, sessionId } : tab === undefined ? { id, error: { message: "Session with given id not found" } } : { id, result: await answer(tab, String(method), params), sessionId });
    },
  } as unknown as TabProxy;
  const pages: Pages = createPages({ connect: async () => proxy, folder: "/nowhere", upload: () => "no", ...(numbers === undefined ? {} : { numbers }) }, { injected: "", prepare: "", kit: "", keys: "{}", commands: "{}" });
  const run = async (name: Operation["name"], given: Json = {}, stop = never): Promise<Answer> => {
    const operation = decode(name, given);
    if (typeof operation === "string") throw new Error(operation);
    return await pages.run(operation, stop, async (some) => { lines.push(...some); return true; });
  };
  const lines: Json[] = [];
  const happened = async (given: Json = {}): Promise<readonly string[]> => { lines.splice(0); await run("events", { since: 0, ...given }); return lines.map(eventLine); };
  // A frame gets a session of its own.
  const moveOut = (tab: FakeTab, frame: FakeTab): void => { tell("Target.attachedToTarget", { sessionId: `session-${frame.id}`, targetInfo: { targetId: frame.id, type: "iframe", parentFrameId: tab.id } }, tab); };
  // A frame of another site.
  const frameIn = async (tab: FakeTab, ...texts: readonly string[]): Promise<FakeTab> => {
    const frame: FakeTab = { id: `F${state.next += 1}`, url: "https://pay.example", title: "", texts: [...texts], loads: 1, isLoading: false, changes: new Map() };
    tabs.set(frame.id, frame);
    tell("Page.frameAttached", { frameId: frame.id, parentFrameId: tab.id }, tab);
    tell("Page.frameDetached", { frameId: frame.id, reason: "swap" }, tab);
    moveOut(tab, frame);
    await Bun.sleep(50);
    return frame;
  };
  const dropFrame = (tab: FakeTab, { id }: FakeTab): void => { tabs.delete(id); tell("Target.detachedFromTarget", { sessionId: `session-${id}`, targetId: id }, tab); };
  const only = (): FakeTab => { const [tab] = [...tabs.values()]; if (tab === undefined) throw new Error("no tab"); return tab; };
  // Changes the page without loading another one.
  const put = (tab: FakeTab, ...texts: readonly string[]): void => { tab.texts = [...texts]; changed(tab); };
  return { frameIn, moveOut, dropFrame, tabs, pages, run, only, show, close, open, put, tell, happened };
};

describe("wait", () => {
  test("goes on through a redirect to another site, and says what ended it", async () => {
    const { run, only, show, put } = setUp();
    await run("open", { url: "https://a.example" });
    put(only(), "Sign in");
    const waiting = [run("wait", { url: "a.example/home*" }), run("wait", { text: "welcome" }), run("wait", { gone: "Sign in" })];
    await Bun.sleep(150);
    show(only(), "https://accounts.example/login", ["Sign in with Accounts"]);
    await Bun.sleep(300);
    expect(await Promise.race([...waiting, Promise.resolve("waiting")])).toBe("waiting");
    show(only(), "https://a.example/home?code=1", ["Welcome, Ada"], "Home [a1]");
    const [address, text, gone] = await Promise.all(waiting);
    expect(address).toEqual({ outcome: "done", says: "t1: the address fits a.example/home*.", page: "Home (a1)\nhttps://a.example/home?code=1" });
    expect(text).toMatchObject({ outcome: "done", says: 't1: "welcome" shows.' });
    expect(gone).toMatchObject({ outcome: "done", says: 't1: "Sign in" is gone.' });
  });
  test("an address that fits is there before its page: the answer waits for that", async () => {
    const { run, only, show } = setUp();
    await run("open", { url: "https://a.example" });
    const waiting = run("wait", { url: "*home" });
    const tab = only();
    tab.isLoading = true;
    show(tab, "https://a.example/home");
    await Bun.sleep(400);
    Object.assign(tab, { isLoading: false, title: "Home" });
    expect((await waiting).page).toBe("Home\nhttps://a.example/home");
  });
  test("other commands on the tab work meanwhile", async () => {
    const { run, only, put } = setUp();
    await run("open", { url: "https://a.example" });
    const waiting = [run("wait", { text: "Saved" }), run("wait", { text: "Sent" })];
    await Bun.sleep(100);
    expect(await run("do", { steps: ["wait 1s"] })).toMatchObject({ outcome: "done" });
    put(only(), "Saved");
    expect(await waiting[0]).toMatchObject({ outcome: "done" });
    expect((await run("read")).page).toContain("Saved");
    put(only(), "Sent");
    expect(await waiting[1]).toMatchObject({ outcome: "done" });
  });
  test("when the time is up it says what the tab shows", async () => {
    const { run, only, put } = setUp();
    await run("open", { url: "https://a.example" });
    put(only(), "Wrong password", "Try again [a5]");
    expect(await run("wait", { text: "Welcome", for: "1s" })).toEqual({ outcome: "not yet", says: "t1: nothing of that in 1s. This is what it shows now. To go on, wait again.", page: "https://a.example\nWrong password\nTry again (a5)" });
  });
  test("a tab that's closed ends it, and that's only good if it was asked for", async () => {
    const { run, only, close, pages } = setUp();
    const start = async (...given: readonly Json[]) => { await run("open", { url: "https://a.example" }); const waiting = given.map((one) => run("wait", one)); await Bun.sleep(100); return waiting; };
    const byUser = await start({ text: "Never" }, { closed: true });
    close(only());
    expect(await Promise.all(byUser)).toMatchObject([{ outcome: "failed", says: expect.stringContaining("maybe by the user") }, { outcome: "done", says: "t1 is closed." }]);
    // One that's closed already.
    expect(await run("wait", { tab: "t1", closed: true })).toMatchObject({ outcome: "done" });
    expect(await run("wait", { tab: "t9", closed: true })).toMatchObject({ outcome: "failed" });
    const byAgent = await start({ text: "Never" });
    await run("close", { tabs: ["all"] });
    expect(await byAgent[0]).toMatchObject({ outcome: "failed", says: expect.stringContaining("another command of yours") });
    expect(await Promise.race([run("events", { tab: "t1" }), Bun.sleep(1000)])).toMatchObject({ outcome: "done" });
    // ArcMod quits: its tabs go first.
    const quitting = await start({ text: "Never" }, { closed: true });
    close(only());
    await Bun.sleep(800);
    pages.lost();
    for (const answer of await Promise.all(quitting)) expect(answer).toMatchObject({ outcome: "not connected", says: expect.stringContaining("ArcMod quit") });
    expect(await run("wait", { tab: "t3", closed: true })).toMatchObject({ outcome: "not connected" });
  }, 15_000);
});

describe("frames of other sites", () => {
  test("one that's removed keeps no text from being gone, and one that's back in the page's process stays", async () => {
    const { run, only, put, tell, frameIn, dropFrame } = setUp();
    await run("open", { url: "https://a.example" });
    const tab = only();
    put(tab, "Loading");
    const [removed, back] = [await frameIn(tab), await frameIn(tab, "Paid")];
    for (const frame of [removed, back]) dropFrame(tab, frame);
    // Sent before the answer to what's asked next, but after the frame's session went.
    tell("Page.frameAttached", { frameId: back.id, parentFrameId: tab.id }, tab);
    await Bun.sleep(50);
    expect(await run("wait", { gone: "Loading", for: "1s" })).toMatchObject({ outcome: "not yet" });
    // The page that has it now answers for it.
    put(tab, "Paid");
    expect(await run("wait", { gone: "Loading", for: "4s" })).toMatchObject({ outcome: "done" });
    expect(await run("do", { steps: ["wait-gone Loading"] })).toMatchObject({ outcome: "done" });
    tell("Page.frameNavigated", { frame: { id: back.id, parentId: tab.id, url: "https://a.example/paid" } }, tab);
    expect(await run("wait", { text: "Paid", for: "1s" })).toMatchObject({ outcome: "done" });
  }, 40_000);
  test("one that went to a page agents may not see keeps nothing from being gone for long", async () => {
    const { run, only, put, tell, frameIn, moveOut } = setUp();
    await run("open", { url: "https://a.example" });
    put(only(), "Done");
    const moving = await frameIn(only());
    tell("Page.frameAttached", { frameId: moving.id, parentFrameId: only().id }, only());
    // As for a password manager's frame: the proxy tells nobody where it went.
    tell("Page.frameAttached", { frameId: hiddenFrame, parentFrameId: only().id }, only());
    // However long they've been there, it counts from when they move.
    await Bun.sleep(10_500);
    moving.isLoading = true;
    moveOut(only(), moving);
    await Bun.sleep(50);
    expect(await run("wait", { gone: "Loading", for: "2s" })).toMatchObject({ outcome: "not yet" });
    moving.isLoading = false;
    tell("Page.frameDetached", { frameId: hiddenFrame, reason: "swap" }, only());
    await Bun.sleep(50);
    // It could still be on its way.
    expect(await run("wait", { gone: "Loading", for: "2s" })).toMatchObject({ outcome: "not yet" });
    expect(await run("wait", { gone: "Loading", for: "13s" })).toMatchObject({ outcome: "done" });
    expect(await run("do", { steps: ["wait-gone Loading"] })).toMatchObject({ outcome: "done" });
  }, 40_000);
  test("a text in one that's loading anew isn't gone", async () => {
    const { run, only, tell, frameIn } = setUp();
    await run("open", { url: "https://a.example" });
    const top = only();
    const frame = await frameIn(top, "Processing");
    const waiting = [run("wait", { tab: "t1", gone: "Processing", for: "4s" }), run("do", { tab: "t1", steps: ["wait-gone Processing"] })];
    await Bun.sleep(300);
    // Its next page shows the text again after 2 s, and another one at last doesn't.
    const loads = (loads: number): void => {
      Object.assign(frame, { isLoading: true, texts: [], loads });
      frame.changes.clear();
      tell("Runtime.executionContextsCleared", {}, frame);
      tell("Page.frameNavigated", { frame: { id: frame.id, parentId: top.id, url: `https://pay.example/${loads}` } }, frame);
    };
    loads(2);
    setTimeout(() => { Object.assign(frame, { isLoading: false, texts: ["Processing"] }); }, 2000);
    expect((await waiting[0])?.outcome).toBe("not yet");
    expect(await Promise.race([waiting[1], Bun.sleep(100).then(() => "waiting")])).toBe("waiting");
    frame.texts = [];
    const ended = performance.now();
    expect((await waiting[1])?.outcome).toBe("done");
    expect(performance.now() - ended).toBeLessThan(2000);
  }, 20_000);
  test("what a hidden one says doesn't show", async () => {
    const { run, only, frameIn } = setUp();
    await run("open", { url: "https://a.example" });
    const top = only();
    top.hidesFrames = true;
    await frameIn(top, "Saved");
    expect((await run("wait", { text: "Saved", for: "1s" })).outcome).toBe("not yet");
    top.hidesFrames = false;
    expect((await run("wait", { text: "Saved", for: "1s" })).outcome).toBe("done");
  });
});

test("a page's words can't act on a terminal, turn text around or make up a reference, also with letters nobody sees", async () => {
  const { run, only, show, happened } = setUp();
  await run("open", { url: "https://a.example" });
  show(only(), "https://a.example/x", ["Close [a\u200b5]"], "a\u009b2J\u202eb\u007f [a\u200b7]");
  await Bun.sleep(20);
  expect((await happened()).at(-1)).toBe('5 t1 loaded "a2Jb (a7)" "https://a.example/x"');
  expect((await run("read")).page).toContain("Close (a5)");
});
test("a title that came with the next page isn't the last one's", async () => {
  const { run, only, show, happened } = setUp();
  await run("open", { url: "https://a.example" });
  const tab = only();
  show(tab, "https://a.example/1", [], "One");
  show(tab, "https://a.example/2", [], "Two");
  await Bun.sleep(20);
  expect((await happened()).slice(-2)).toEqual(['6 t1 loaded "https://a.example/1"', '7 t1 loaded "Two" "https://a.example/2"']);
});
test("another process for the same session goes on with the names, and doesn't know the tabs from before", async () => {
  const numbers = createNumbers();
  const before = setUp({ numbers });
  await before.run("open", { url: "https://a.example" });
  before.close(before.only());
  const { run } = setUp({ numbers });
  expect((await run("open", { url: "https://a.example" })).says).toBe("Opened t2.");
  expect(await run("wait", { tab: "t1", closed: true })).toMatchObject({ outcome: "failed", says: expect.stringContaining("There is no tab t1") });
});
test("events: what happened to the tabs, in order, and who did it", async () => {
  const { run, only, show, close, open, tell, tabs, pages, happened } = setUp();
  await run("open", { url: "https://a.example" });
  const [first] = [...tabs.values()];
  if (first === undefined) throw new Error("no tab");
  tell("Page.navigatedWithinDocument", { frameId: first.id, url: "https://a.example/#two" }, first);
  tell("Runtime.consoleAPICalled", { type: "warning", args: [{ value: "confirm() was answered Cancel: dialogs aren't shown" }] }, first);
  tell("Runtime.consoleAPICalled", { type: "warning", args: [{ value: "deprecated" }] }, first);
  await Bun.sleep(20);
  const popup = open(first.id);
  await Bun.sleep(20);
  show(popup, "https://b.example", [], "B");
  await Bun.sleep(20);
  close(popup);
  await Bun.sleep(20);
  await run("close", { tabs: ["t1"] });
  expect(await happened()).toEqual(["1 t1 opened", '2 t1 address "https://a.example"', '3 t1 loaded "https://a.example"', '4 t1 address "https://a.example/#two"', String.raw`5 t1 dialog "confirm() was answered Cancel: dialogs aren't shown"`,
    "6 t2 opened by t1", '7 t2 address "https://b.example"', '8 t2 loaded "B" "https://b.example"', "9 t2 closed, not by you", "10 t1 closed by you"]);
  expect(await happened({ tab: "t2", since: 7 })).toEqual(['8 t2 loaded "B" "https://b.example"', "9 t2 closed, not by you"]);
  expect((await run("events", { tab: "t3", since: 0 })).outcome).toBe("failed");
  await run("open", { url: "https://a.example" });
  expect(only().id).toBe("T3");
  pages.lost();
  expect((await happened({ since: 13 }))).toEqual(["14 t3 gone: ArcMod quit or the connection to it broke off"]);
});

describe("a tab that goes", () => {
  test("ArcMod that quits closes its tabs before the connection breaks off, and isn't taken for the user", async () => {
    const { pages, run, only, close } = setUp();
    await run("open", { url: "https://a.example" });
    for (const work of [() => run("do", { steps: ["wait Never"] }), () => run("script", { code: "forever" })]) {
      const waiting = work();
      await Bun.sleep(150);
      close(only());
      await Bun.sleep(1000);
      pages.lost();
      expect(await waiting).toMatchObject({ outcome: "not connected", says: expect.stringContaining("ArcMod quit") });
      await run("open", { url: "https://a.example" });
    }
  });
  test("one that only closed doesn't sound like that", async () => {
    const { run, only, close } = setUp();
    await run("open", { url: "https://a.example" });
    const waiting = run("do", { steps: ["wait Never"] });
    await Bun.sleep(150);
    close(only());
    const closed = performance.now();
    expect(await waiting).toMatchObject({ outcome: "failed", says: expect.stringMatching(/step 1 of 1.*maybe by the user/) });
    expect(performance.now() - closed).toBeLessThan(2900);
  });
});
