#!/usr/bin/env bun
// Stand-ins for tools/playwright-arcmod.test.ts, so it needs neither a browser nor Playwright.
//   browser <data folder>   answers DevTools commands like a browser with one tab open, the person's
//   (nothing)               answers MCP like Playwright's server. A tool call opens a tab, except "where", which tells
//                           where and how the server runs, and "hang", which never answers
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { isRecord, type Json } from "./tab-proxy";

// The person's tab, and whatever the test opens.
export const createFakeBrowser = (send: (message: Json) => void) => {
  const targets = new Map<string, Json>([["yours", { targetId: "yours", type: "page", url: "https://mail.example/", browserContextId: "default" }]]);
  const received: Json[] = [];
  const counter = { next: 0 };
  // The profile the person used last.
  const profile = { id: "default" };
  const answer = (method: string, params: Json): Json => {
    const id = String(params.targetId ?? "");
    switch (method) {
      case "Target.createTarget": {
        if (params.browserContextId !== undefined && params.browserContextId !== profile.id) throw new Error(`Failed to find browser context with id ${String(params.browserContextId)}`);
        if (params.newWindow === false && ![...targets.values()].some((target) => target.browserContextId === profile.id)) throw new Error("Failed to open new tab - no browser is open");
        const targetId = `tab${counter.next += 1}`;
        targets.set(targetId, { targetId, type: "page", url: params.url, browserContextId: profile.id });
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
      case "Target.getTargets": return { targetInfos: [...targets.values()] };
      case "Target.getBrowserContexts": return { browserContextIds: ["incognito"], defaultBrowserContextId: profile.id };
      case "Target.getTargetInfo": return { targetInfo: targets.get(id) ?? { targetId: "browser", type: "browser" } };
      default: return {};
    }
  };
  return {
    targets,
    profile,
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
      open: (socket) => { state.send = (message) => { socket.send(JSON.stringify(message)); }; },
      message: (_, text) => { const message: unknown = JSON.parse(String(text)); if (isRecord(message)) browser.receive(message); save(); },
    },
  });
  const folder = join(data, "User Data");
  mkdirSync(folder, { recursive: true });
  symlinkSync(`${hostname()}-${process.pid}`, join(folder, "SingletonLock"));
  if (!data.endsWith("-off")) writeFileSync(join(folder, "DevToolsActivePort"), `${server.port}\n/devtools/browser/fake`);
  save();
};

const runPlaywright = async (): Promise<void> => {
  const reply = (id: unknown, result: Json): void => { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`); };
  for await (const line of console) {
    // A server that's killed can leave an empty line.
    if (line === "") continue;
    const message: unknown = JSON.parse(line);
    if (!isRecord(message)) continue;
    if (message.method !== "tools/call") { reply(message.id, { tools: [{ name: "browser_snapshot" }, { name: "browser_run_code_unsafe" }] }); continue; }
    const params = isRecord(message.params) ? message.params : {};
    if (params.name === "hang") continue;
    if (params.name === "where") {
      reply(message.id, { content: [{ type: "text", text: JSON.stringify({ cwd: process.cwd(), output: process.env.PLAYWRIGHT_MCP_OUTPUT_DIR, leaked: process.env.LEAKED, arguments: params.arguments }) }] });
      continue;
    }
    const socket = new WebSocket(process.env.PLAYWRIGHT_MCP_CDP_ENDPOINT ?? "");
    socket.onopen = () => { socket.send(JSON.stringify({ id: 1, method: "Target.createTarget", params: { url: "about:blank" } })); };
    socket.onmessage = (event) => {
      const answer: unknown = JSON.parse(String(event.data));
      if (isRecord(answer) && answer.id === 1) reply(message.id, { content: [{ type: "text", text: JSON.stringify(answer.result) }] });
    };
  }
};

if (import.meta.main) {
  const [kind, data] = process.argv.slice(2);
  if (kind === "browser" && data !== undefined) runBrowser(data);
  else await runPlaywright();
}
