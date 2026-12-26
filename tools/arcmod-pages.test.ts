// The arcmod command's work on pages, with a stand-in for the browser behind the tab proxy.
import { describe, expect, test } from "bun:test";
import { createPages, type Pages } from "./arcmod-pages";
import { decode, type Operation } from "./arcmod-operations";
import type { Answer } from "./arcmod-text";
import { isRecord, type Client, type Json, type TabProxy } from "./tab-proxy";

interface FakeTab { readonly id: string; url: string; title: string; texts: string[]; loads: number; isLoading: boolean; readonly changes: Map<string, () => void> }
const never = new AbortController().signal;
const setUp = () => {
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
      case "shows": return tab.texts.some((text) => String(first).toLowerCase().includes(JSON.stringify(text.toLowerCase())));
      case "outline": return { json: [], baseURI: tab.url, frames: [] };
      case "render": return tab.texts.map((text, index) => `- text [ref=e${index + 1}]: ${text}`).join("\n");
      case "isReady": return !tab.isLoading;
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
        return { result: { value: said.includes("readyState") ? "complete" : said.includes("title") ? tab.title : said.includes("innerText") ? tab.texts.join("\n") : tab.loads } };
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
      client.send(tab === undefined ? { id, error: { message: "Session with given id not found" } } : { id, result: await answer(tab, String(method), params), sessionId });
    },
  } as unknown as TabProxy;
  const pages: Pages = createPages({ connect: async () => proxy, folder: "/nowhere", upload: () => "no" }, { injected: "", prepare: "", kit: "", keys: "{}", commands: "{}" });
  const run = async (name: Operation["name"], given: Json = {}, stop = never): Promise<Answer> => {
    const operation = decode(name, given);
    if (typeof operation === "string") throw new Error(operation);
    return await pages.run(operation, stop);
  };
  const only = (): FakeTab => { const [tab] = [...tabs.values()]; if (tab === undefined) throw new Error("no tab"); return tab; };
  return { tabs, pages, run, only, show, close, open, changed };
};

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
