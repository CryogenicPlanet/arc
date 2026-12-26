// The door through which Playwright's MCP server reaches a tab proxy (tools/tab-proxy.ts): a WebSocket of our own.
import { timingSafeEqual } from "node:crypto";
import { Script } from "node:vm";
import type { ServerWebSocket } from "bun";
import { isRecord, type Client, type TabProxy } from "./tab-proxy";

// Only parses.
export const isWholeScript = (source: string): boolean => { try { return new Script(source) instanceof Script; } catch { return false; } };

// Where Playwright connects: this Mac only, a random port, and a secret in the path. Web pages are turned away by
// their Origin header, and by the Host header if they reach 127.0.0.1 through a name of their own.
export interface ProxyServer {
  readonly endpoint: string;
  // Playwright's errors name the endpoint.
  readonly hideSecret: (line: string) => string;
  // Closes the tabs of a proxy's clients, or of all of them, then their connections.
  readonly dropClients: (proxy?: TabProxy) => Promise<void>;
  readonly stop: () => Promise<void>;
}
export const serveTabProxy = (current: () => TabProxy | undefined): ProxyServer => {
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const expected = Buffer.from(`/${secret}`);
  interface Connection { proxy?: TabProxy; client?: Client }
  const open = new Set<ServerWebSocket<Connection>>();
  const taken = { count: 0 };
  const server = Bun.serve<Connection>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request, self) => {
      const path = Buffer.from(new URL(request.url).pathname);
      if (request.headers.has("origin") || request.headers.get("host") !== `127.0.0.1:${self.port}`) return new Response("Forbidden", { status: 403 });
      if (path.length !== expected.length || !timingSafeEqual(path, expected)) return new Response("Not found", { status: 404 });
      // Playwright is the only client. It may reconnect before its last connection is quite closed.
      for (let turn = 0; turn < 40 && taken.count > 0; turn += 1) await Bun.sleep(50);
      if (taken.count > 0) return new Response("In use", { status: 409 });
      if (!self.upgrade(request, { data: {} })) return new Response("This is a WebSocket", { status: 426 });
      taken.count += 1;
      return undefined;
    },
    websocket: {
      maxPayloadLength: 256 * 1024 * 1024,
      backpressureLimit: 256 * 1024 * 1024,
      idleTimeout: 0,
      open: (socket) => {
        const proxy = current();
        if (proxy === undefined) { socket.close(1011, "not connected to the browser"); return; }
        socket.data.proxy = proxy;
        socket.data.client = { send: (message) => { socket.send(JSON.stringify(message)); } };
        open.add(socket);
      },
      message: (socket, data) => {
        const { proxy, client } = socket.data;
        const message: unknown = JSON.parse(String(data));
        if (proxy !== undefined && client !== undefined && isRecord(message)) void proxy.fromClient(client, message);
      },
      close: (socket) => {
        const { proxy, client } = socket.data;
        open.delete(socket);
        taken.count -= 1;
        if (proxy !== undefined && client !== undefined) void proxy.leave(client);
      },
    },
  });
  const dropClients = async (only?: TabProxy): Promise<void> => {
    const going = [...open].filter((socket) => only === undefined || socket.data.proxy === only);
    await Promise.all(going.map(async ({ data: { proxy, client } }) => { if (proxy !== undefined && client !== undefined) await proxy.leave(client); }));
    for (const socket of going) socket.close(1001, "the browser is gone");
  };
  return {
    endpoint: `ws://127.0.0.1:${server.port}/${secret}`,
    hideSecret: (line) => line.replaceAll(secret, "…"),
    dropClients,
    stop: async () => {
      await dropClients();
      await server.stop(true);
    },
  };
};
