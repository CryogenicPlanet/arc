#!/usr/bin/env bun
// Playwright's MCP server (@playwright/mcp) in the ArcMod you already have open. Register it in place of the
// Playwright plugin:
//   claude mcp add -s user playwright -- bun /absolute/path/to/arc/tools/playwright-arcmod.ts
// Nothing starts and nothing is asked until the first browser tool. Then it connects through Chromium's own setting
// (chrome://inspect/#remote-debugging), and ArcMod asks "Allow remote debugging?" once per session. Playwright gets
// only the tabs it opens, through tools/tab-proxy.ts; they open in the background and close when the session ends.
// Settings → ArcMod → Agent browser tools turns it off. Extra arguments go to @playwright/mcp.
//
// Two processes: the one the MCP client starts only waits. The work happens in a second one of its own process group,
// which notices when the first is gone, even after kill -9, and still has the connection it needs to close the tabs.
//
// stdout belongs to the MCP connection, so nothing here prints to it.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentToolsEnabled, sessionIdentity } from "./agent-session";
import { isOpen } from "./import-arc-data";
import { createTabProxy, isRecord, serveTabProxy, type TabProxy } from "./tab-proxy";

// A fixed version: a new one may need commands the proxy refuses, and it runs next to your logins.
const playwright = "@playwright/mcp@0.0.88";
const answerWithin = 120_000;

// Lines of a stream, whole ones only.
const lines = async function* (stream: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  const parts: string[] = [];
  for await (const chunk of stream) {
    const [first = "", ...rest] = decoder.decode(chunk, { stream: true }).split("\n");
    parts.push(first);
    for (const next of rest) {
      yield parts.splice(0).join("");
      parts.push(next);
    }
  }
};

export interface Connection { readonly proxy: TabProxy; readonly closed: () => boolean; readonly close: () => void }

// Connects to the browser that has this data folder open. Throws a sentence for the agent if it can't.
// `onClose` gets the tabs that were open when an allowed connection was lost.
export const connect = async (data: string, name: string, onClose: (proxy: TabProxy, open: readonly string[]) => void, leftovers: readonly string[] = []): Promise<Connection> => {
  const portFile = join(data, "User Data/DevToolsActivePort");
  if (!isOpen(data)) throw new Error(`${name} isn't open. Ask the user to open it, then try again.`);
  const off = `${name} doesn't let agents in yet. Ask the user to open chrome://inspect/#remote-debugging in ${name} and turn on "Allow remote debugging for this browser instance", then try again.`;
  if (!existsSync(portFile)) throw new Error(off);
  const [port = "", path = ""] = readFileSync(portFile, "utf8").split("\n");
  if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[\w-]+$/.test(path)) throw new Error(off);
  // Chromium leaves the file behind when the setting is turned off or the browser quits.
  if (!await listening(Number(port))) throw new Error(off);

  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  const proxy = createTabProxy((message) => {
    if (socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  });
  const refused = `The user didn't allow the connection when ${name} asked "Allow remote debugging?". Don't try again unless they say so.`;
  const ended = Promise.withResolvers<never>();
  ended.promise.catch(() => undefined);
  const timer = setTimeout(() => { ended.reject(new Error(`Nobody answered "Allow remote debugging?" in ${name} within ${answerWithin / 60_000} minutes. Ask the user to choose Allow there, then try again.`)); socket.close(); }, answerWithin);
  const opened = new Promise<void>((resolve) => { socket.addEventListener("open", () => { resolve(); }); });
  socket.addEventListener("message", (event) => {
    const message: unknown = JSON.parse(String(event.data));
    if (isRecord(message)) proxy.fromBrowser(message);
  });
  socket.addEventListener("close", () => { ended.reject(new Error(refused)); onClose(proxy, proxy.browserGone()); });
  try {
    await Promise.race([opened.then(() => proxy.start(leftovers)), ended.promise]);
  } finally { clearTimeout(timer); }
  return { proxy, closed: () => socket.readyState !== WebSocket.OPEN, close: () => { socket.close(); } };
};
const listening = async (port: number): Promise<boolean> => {
  try {
    (await Bun.connect({ hostname: "127.0.0.1", port, socket: { data: () => undefined } })).end();
    return true;
  } catch { return false; }
};

// The MCP server: Playwright's, plus a stop before each tool call to make sure there's a browser to use.
const serve = async (identity: { readonly appName: string; readonly bundleId: string; readonly displayName: string }, extra: readonly string[]): Promise<void> => {
  const data = join(homedir(), "Library/Application Support", identity.appName);
  const parent = process.ppid;
  const state: { connection?: Connection | undefined; connecting?: Promise<void> | undefined; ending?: Promise<void> } = {};
  // Tabs of this session that a lost connection left open, to close when there's a connection again.
  const leftovers = new Set<string>();
  const server = serveTabProxy(() => state.connection?.closed() === false ? state.connection.proxy : undefined);
  const mcp = Bun.spawn(["npx", "-y", playwright, ...extra], {
    stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { ...process.env, PLAYWRIGHT_MCP_CDP_ENDPOINT: server.endpoint },
  });

  // Closes the tabs, then the connection. A browser that doesn't answer doesn't hold the session up.
  const disconnect = async (): Promise<void> => {
    await Promise.race([server.dropClients(), Bun.sleep(4000)]);
    state.connection?.close();
  };
  const end = async (): Promise<never> => {
    state.ending ??= disconnect();
    await state.ending;
    mcp.kill();
    process.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { void end(); });
  setInterval(() => { if (process.ppid !== parent) void end(); }, 300);

  // Why there's no browser for this tool call, if so.
  const problem = async (): Promise<string | undefined> => {
    if (!agentToolsEnabled(identity.bundleId)) {
      await disconnect();
      return "The user turned off agent browser tools (Settings → ArcMod → Agent browser tools).";
    }
    if (state.ending !== undefined) return "This session is ending.";
    if (state.connection?.closed() === false) return undefined;
    // Calls that come in while ArcMod is asking wait for the same answer.
    const lost = (proxy: TabProxy, open: readonly string[]): void => { for (const tab of open) leftovers.add(tab); void server.dropClients(proxy); };
    state.connecting ??= connect(data, identity.displayName, lost, [...leftovers])
      .then((connection) => { state.connection = connection; leftovers.clear(); })
      .finally(() => { state.connecting = undefined; });
    try { await state.connecting; } catch (error) { return error instanceof Error ? error.message : String(error); }
    return undefined;
  };

  const waiting = new Set<unknown>();
  const toClient = (line: string): void => { process.stdout.write(`${line}\n`); };
  const toPlaywright = (line: string): void => { void mcp.stdin.write(`${line}\n`); void mcp.stdin.flush(); };
  const callTool = async (line: string, id: unknown): Promise<void> => {
    waiting.add(id);
    const reason = await problem();
    // Cancelled meanwhile.
    if (!waiting.delete(id)) return;
    if (reason === undefined) toPlaywright(line);
    else toClient(JSON.stringify({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: reason }] } }));
  };
  const parse = (line: string): unknown => { try { return JSON.parse(line); } catch { return undefined; } };

  void (async () => {
    for await (const line of lines(mcp.stdout)) toClient(line);
    await end();
  })();
  for await (const line of lines(Bun.stdin.stream())) {
    const message = parse(line);
    if (isRecord(message) && message.method === "tools/call") void callTool(line, message.id);
    else if (isRecord(message) && message.method === "notifications/cancelled" && isRecord(message.params) && waiting.delete(message.params.requestId)) continue;
    else toPlaywright(line);
  }
  await end();
};

if (import.meta.main) {
  // --validation uses the test build (bun tools/build-mod.ts --validation) in place of the everyday ArcMod.
  const args = process.argv.slice(2);
  const extra = args.filter((argument) => argument !== "--validation" && argument !== "--serve");
  if (args.includes("--serve")) await serve(sessionIdentity(args.includes("--validation")), extra);
  else {
    const worker = Bun.spawn([process.execPath, import.meta.path, "--serve", ...args], { stdin: "inherit", stdout: "inherit", stderr: "inherit", detached: true });
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { worker.kill(signal); });
    process.exit(await worker.exited);
  }
}
