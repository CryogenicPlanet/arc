#!/usr/bin/env bun
// Stand-ins for tools/playwright-arcmod.test.ts, so it needs neither a browser nor Playwright.
//   browser <data folder>   answers DevTools commands like a browser with one tab open, the person's
//   (nothing)               answers MCP like Playwright's server. A tool call opens a tab, except browser_evaluate, which
//                           tells where and how the server runs, and browser_find, which connects a second time
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { isRecord, type Json } from "./tab-proxy";

// The person's tab, and whatever the test opens.
export const createFakeBrowser = (send: (message: Json) => void) => {
  const targets = new Map<string, Json>([["yours", { targetId: "yours", type: "page", url: "https://mail.example/", browserContextId: "default" }]]);
  const received: Json[] = [];
  const counter = { next: 0 };
  const privateSessions = new Set<string>();
  // The profile the person used last.
  const profile = { id: "default" };
  // What a test wants a command to answer, and what happens before that.
  const results: Record<string, Json> = {};
  const meanwhile: Record<string, () => void> = {};
  // ArcMod's own actions, in a window with a tab that's loaded and one that isn't.
  const arcMod = (action: string, given: Json): Json => {
    const text = { type: "string", description: "Which." };
    switch (action) {
      case "actions.list": return { actions: [{ name: "lamp.light", help: "Lights a lamp.", arguments: { type: "object", properties: { color: text, tab: text }, required: ["tab"] } }], events: [{ name: "tab.shown", help: "" }] };
      case "window.list": return { windows: [{ window: "WINDOW", incognito: false, spaces: [{ space: "SPACE", name: "Work" }], space: "SPACE", tab: "MAIL", targetId: "yours" }] };
      case "tab.list": return { window: "WINDOW", tabs: [{ tab: "MAIL", title: "Mail", url: "https://mail.example/", loaded: true, targetId: "yours" }, { tab: "LATER", title: "Later", url: "https://later.example/", loaded: false }] };
      case "tab.show":
        send({ method: "ArcMod.changed", params: { name: "tab.shown", data: { window: "WINDOW", incognito: false, tab: "MAIL", targetId: given.tab, title: "Mail", url: "https://mail.example/" } } });
        return { window: "WINDOW", tab: "MAIL", targetId: given.tab };
      case "tab.load": return { targetId: "loaded" };
      case "lamp.light": throw new Error(`Got ${JSON.stringify(given)}.`);
      default: return {};
    }
  };
  const answer = (method: string, params: Json): Json => {
    meanwhile[method]?.();
    const result = results[method];
    if (result !== undefined) return result;
    const id = String(params.targetId ?? "");
    switch (method) {
      case "Target.createTarget": {
        const isPrivate = privateSessions.has(String(params.browserContextId));
        if (params.browserContextId !== undefined && params.browserContextId !== profile.id && !isPrivate) throw new Error(`Failed to find browser context with id ${String(params.browserContextId)}`);
        if (params.newWindow === false && ![...targets.values()].some((target) => target.browserContextId === profile.id)) throw new Error("Failed to open new tab - no browser is open");
        const targetId = `tab${counter.next += 1}`;
        targets.set(targetId, { targetId, type: params.hidden === true ? "other" : "page", url: params.url, browserContextId: isPrivate ? params.browserContextId : profile.id });
        send({ method: "Target.targetCreated", params: { targetInfo: targets.get(targetId) } });
        return { targetId };
      }
      case "Target.attachToTarget":
        send({ method: "Target.attachedToTarget", params: { sessionId: `session-${id}`, targetInfo: targets.get(id), waitingForDebugger: false } });
        return { sessionId: `session-${id}` };
      case "Target.closeTarget":
        targets.delete(id);
        send({ method: "Target.detachedFromTarget", params: { sessionId: `session-${id}`, targetId: id } });
        send({ method: "Target.targetDestroyed", params: { targetId: id } });
        return { success: true };
      case "Target.createBrowserContext": {
        const browserContextId = `private${privateSessions.size + 1}`;
        privateSessions.add(browserContextId);
        return { browserContextId };
      }
      case "ArcMod.call": return { result: arcMod(String(params.name), isRecord(params.arguments) ? params.arguments : {}) };
      case "Target.getTargets": return { targetInfos: [...targets.values()] };
      case "Target.getBrowserContexts": return { browserContextIds: ["incognito"], defaultBrowserContextId: profile.id };
      case "Target.getTargetInfo": return { targetInfo: targets.get(id) ?? { targetId: "browser", type: "browser" } };
      default: return {};
    }
  };
  return {
    targets,
    profile,
    results,
    meanwhile,
    received,
    receive: (message: Json): void => {
      received.push(message);
      const reply = ((): Json => {
        try { return { result: answer(String(message.method), isRecord(message.params) ? message.params : {}) }; } catch (error) { return { error: { code: -32000, message: error instanceof Error ? error.message : "" } }; }
      })();
      send({ id: message.id, ...reply, ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }) });
    },
  };
};

const runBrowser = (data: string): void => {
  const state: { send?: (message: Json) => void } = {};
  const browser = createFakeBrowser((message) => state.send?.(message));
  const connections = { count: 0 };
  // What the test looks at.
  const save = (): void => { writeFileSync(join(data, "seen.json"), JSON.stringify({ connections: connections.count, tabs: [...browser.targets.keys()] })); };
  // How the person answers: at once, after a second with Cancel, or, without a window to ask in, no at once.
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: async (request, self) => {
      if (!request.headers.has("upgrade")) return new Response("");
      connections.count += 1;
      save();
      if (data.endsWith("-cancels")) await Bun.sleep(1000);
      if (/-(?:cancels|windowless)$/.test(data)) return new Response("", { status: 403 });
      return self.upgrade(request) ? undefined : new Response("", { status: 404 });
    },
    websocket: {
      // Everything a command causes goes to whoever sent it.
      message: (socket, text) => { state.send = (message) => { socket.send(JSON.stringify(message)); }; const message: unknown = JSON.parse(String(text)); if (isRecord(message)) browser.receive(message); save(); },
    },
  });
  const folder = join(data, "User Data");
  mkdirSync(folder, { recursive: true });
  symlinkSync(`${hostname()}-${process.pid}`, join(folder, "SingletonLock"));
  if (!data.endsWith("-off")) writeFileSync(join(folder, "DevToolsActivePort"), `${server.port}\n/devtools/browser/fake`);
  save();
};

const endpoint = (): string => {
  const config: unknown = JSON.parse(configuration.text ??= readFileSync(process.env.PLAYWRIGHT_MCP_CONFIG ?? "", "utf8"));
  return isRecord(config) && isRecord(config.browser) ? String(config.browser.cdpEndpoint) : "";
};
const configuration: { text?: string } = {};
const connection: { socket?: WebSocket } = {};
const runPlaywright = async (): Promise<void> => {
  const reply = (id: unknown, result: Json): void => { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`); };
  for await (const line of console) {
    // A server that's killed can leave an empty line.
    if (line === "") continue;
    const message: unknown = JSON.parse(line);
    if (!isRecord(message)) continue;
    if (message.method !== "tools/call") { reply(message.id, { tools: [{ name: "browser_snapshot" }, { name: "browser_run_code_unsafe" }] }); continue; }
    const params = isRecord(message.params) ? message.params : {};
    const say = (text: string): void => { reply(message.id, { content: [{ type: "text", text }] }); };
    if (params.name === "browser_evaluate") {
      say(JSON.stringify({ cwd: process.cwd(), pid: process.pid, output: process.env.PLAYWRIGHT_MCP_OUTPUT_DIR, environment: Object.keys(process.env).sort(), arguments: params.arguments }));
      continue;
    }
    // Like Playwright, one connection for all calls.
    const socket = connection.socket ??= new WebSocket(endpoint());
    if (socket.readyState === WebSocket.CONNECTING) await new Promise((resolve) => { socket.onopen = resolve; });
    if (params.name === "browser_find") {
      // An error that names the endpoint, and what a second client gets while the first is still there.
      const second = new WebSocket(endpoint());
      second.onopen = () => { say(`second client connected to ${endpoint()}`); };
      second.onclose = () => { say(`second client refused by ${endpoint()}`); };
      continue;
    }
    socket.onmessage = (event) => {
      const answer: unknown = JSON.parse(String(event.data));
      if (isRecord(answer) && answer.id === message.id) say(JSON.stringify(answer.result));
    };
    socket.send(JSON.stringify({ id: message.id, method: "Target.createTarget", params: { url: "about:blank" } }));
  }
};

if (import.meta.main) {
  const [kind, data] = process.argv.slice(2);
  if (kind === "browser" && data !== undefined) runBrowser(data);
  else await runPlaywright();
}
