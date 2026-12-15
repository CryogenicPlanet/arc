// The native messaging host, started by each browser for its extension.
// Called by Chrome's extension, it listens on a Unix socket and passes requests to Chrome. Called by ArcMod's,
// it passes ArcMod's requests to that socket, opening Chrome first when it isn't running.
// It carries requests and signed answers only; private keys never leave Apple's or Chrome's storage.
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseFromChrome, parseToChrome, type Outcome, type PasskeyRequest } from "./protocol";

const CHROME_START_MS = 15_000;

/** Native messaging: a 4-byte little-endian length, then JSON. */
export const encodeNative = (message: object): Uint8Array => {
  const body = Buffer.from(JSON.stringify(message));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
};
export const nativeDecoder = (limit = 1024 * 1024) => {
  let buffered = Buffer.alloc(0);
  return (chunk: Uint8Array): readonly unknown[] => {
    buffered = Buffer.concat([buffered, chunk]);
    const messages: unknown[] = [];
    while (buffered.length >= 4) {
      const length = buffered.readUInt32LE(0);
      if (length > limit) throw new Error("native message is too long");
      if (buffered.length < 4 + length) break;
      messages.push(JSON.parse(buffered.subarray(4, 4 + length).toString()));
      buffered = buffered.subarray(4 + length);
    }
    return messages;
  };
};
/** The socket carries one JSON message per line. */
export const lineDecoder = (limit = 1024 * 1024) => {
  let buffered = Buffer.alloc(0);
  return (chunk: Uint8Array): readonly unknown[] => {
    buffered = Buffer.concat([buffered, chunk]);
    if (buffered.length > limit) throw new Error("socket message is too long");
    const end = buffered.lastIndexOf(10);
    if (end < 0) return [];
    const lines = buffered.subarray(0, end).toString().split("\n");
    buffered = buffered.subarray(end + 1);
    return lines.flatMap((line): unknown[] => { try { return [JSON.parse(line)]; } catch { return []; } });
  };
};

const output = (command: readonly string[]): string => Bun.spawnSync([...command], { stdout: "pipe", stderr: "ignore" }).stdout.toString().trim();
/** The app bundle of the browser that started this host. */
const browserApp = (): string | undefined => output(["/bin/ps", "-o", "comm=", "-p", String(process.ppid)]).match(/^(.*?\.app)\//)?.[1];
const activate = (): void => {
  const app = Bun.argv.includes("--background") ? undefined : browserApp();
  if (app !== undefined) Bun.spawn(["/usr/bin/open", app], { stdout: "ignore", stderr: "ignore" });
};
const toBrowser = (message: object): void => { process.stdout.write(encodeNative(message)); };

const readBrowser = async (handle: (message: unknown) => void): Promise<void> => {
  const decode = nativeDecoder();
  for await (const chunk of Bun.stdin.stream()) for (const message of decode(chunk)) handle(message);
};

interface Paths { readonly socket: string; readonly seen: string }
interface Peer { readonly write: (message: object) => void; readonly close: () => void }
const connect = async (path: string, onMessage: (value: unknown) => void, onClose: () => void): Promise<Peer | undefined> => {
  const decode = lineDecoder();
  try {
    const writer = socketWriter();
    const socket = await Bun.connect({ unix: path, socket: {
      data: (_, chunk) => { for (const message of decode(chunk)) onMessage(message); },
      drain: (s) => writer.flush(s), close: onClose, error: onClose,
    } });
    return { write: (message) => writer.send(socket, message), close: () => { socket.end(); } };
  } catch { return undefined; }
};
/** Bun's sockets may take only part of a write; keep the rest until it drains. */
const socketWriter = () => {
  let rest: Uint8Array = new Uint8Array();
  const flush = (socket: { write: (data: Uint8Array) => number }): void => {
    const written = Math.max(0, socket.write(rest));
    rest = rest.subarray(written);
  };
  return {
    flush,
    send: (socket: { write: (data: Uint8Array) => number }, message: object): void => {
      rest = Buffer.concat([rest, Buffer.from(`${JSON.stringify(message)}\n`)]);
      flush(socket);
    },
  };
};

const runChromeRole = async ({ socket: path, seen }: Paths): Promise<void> => {
  const existing = await connect(path, () => {}, () => {});
  if (existing !== undefined) {
    existing.close();
    console.error("another Chrome profile already runs the passkey helper");
    return;
  }
  rmSync(path, { force: true });
  type Client = { readonly id: number; readonly decode: ReturnType<typeof lineDecoder>; readonly writer: ReturnType<typeof socketWriter>; readonly open: Set<string> };
  const clients = new Map<number, (message: object) => void>();
  let next = 0;
  const server = Bun.listen<Client>({ unix: path, socket: {
    open: (socket) => {
      const client: Client = { id: next++, decode: lineDecoder(), writer: socketWriter(), open: new Set() };
      socket.data = client;
      clients.set(client.id, (message) => client.writer.send(socket, message));
    },
    data: (socket, chunk) => {
      const client = socket.data;
      for (const value of client.decode(chunk)) {
        const message = parseToChrome(value);
        if (message === undefined) continue;
        if (message.type === "status") { client.writer.send(socket, { type: "status", id: message.id, available: true }); continue; }
        // Prefix with the client so two ArcMod windows or builds can't answer or cancel each other's requests.
        if (message.type === "request") client.open.add(message.id); else client.open.delete(message.id);
        toBrowser({ ...message, id: `${client.id}:${message.id}` });
      }
    },
    drain: (socket) => socket.data.writer.flush(socket),
    close: (socket) => {
      clients.delete(socket.data.id);
      for (const id of socket.data.open) toBrowser({ type: "cancel", id: `${socket.data.id}:${id}` });
    },
  } });
  chmodSync(path, 0o600);
  writeFileSync(seen, "");
  await readBrowser((value) => {
    if (typeof value === "object" && value !== null && "type" in value && value.type === "activate") return activate();
    const message = parseFromChrome(value);
    const [, client, id] = message?.id.match(/^(\d+):(.+)$/) ?? [];
    if (message !== undefined && id !== undefined) clients.get(Number(client))?.({ ...message, id });
  });
  server.stop(true);
  rmSync(path, { force: true });
};

const runArcModRole = async ({ socket: path, seen }: Paths): Promise<void> => {
  const chromeRunning = (): boolean => output(["/usr/bin/pgrep", "-x", "Google Chrome"]) !== "";
  const pending = new Set<string>();
  const result = (id: string, outcome: Outcome): void => { if (pending.delete(id)) toBrowser({ type: "result", id, outcome }); };
  let peer: Promise<Peer | undefined> | undefined;

  const dial = (): Promise<Peer | undefined> => connect(path, (value) => {
    const message = parseFromChrome(value);
    if (message?.type !== "result" || !pending.has(message.id)) return;
    result(message.id, message.outcome);
    // Chrome came to the front for this request, so bring ArcMod back.
    if (message.outcome.tag !== "unavailable") activate();
  }, () => {
    peer = undefined;
    for (const id of pending) result(id, { tag: "error", name: "NotAllowedError", message: "Chrome closed before the passkey request finished." });
  });
  const dialOrStart = async (): Promise<Peer | undefined> => {
    const first = await dial();
    if (first !== undefined || !existsSync(seen) || chromeRunning()) return first;
    Bun.spawn(["/usr/bin/open", "-g", "-b", "com.google.Chrome"], { stdout: "ignore", stderr: "ignore" });
    const deadline = Date.now() + CHROME_START_MS;
    while (Date.now() < deadline) {
      await Bun.sleep(250);
      const peer = await dial();
      if (peer !== undefined) return peer;
    }
    // The helper was removed from Chrome; don't start Chrome for nothing next time.
    rmSync(seen, { force: true });
    return undefined;
  };

  const request = async (message: PasskeyRequest): Promise<void> => {
    pending.add(message.id);
    peer ??= dialOrStart();
    const connected = await peer;
    if (connected === undefined) { peer = undefined; result(message.id, { tag: "unavailable", reason: "the passkey helper isn't running in Chrome" }); return; }
    if (pending.has(message.id)) connected.write(message);
  };
  await readBrowser((value) => {
    const message = parseToChrome(value);
    if (message?.type === "request") void request(message);
    if (message?.type === "cancel" && pending.delete(message.id)) void peer?.then((connected) => connected?.write(message));
    if (message?.type === "status") {
      const { id } = message;
      void connect(path, () => {}, () => {}).then((probe) => {
        probe?.close();
        toBrowser({ type: "status", id, available: probe !== undefined || (existsSync(seen) && !chromeRunning()) });
      });
    }
  });
};

if (import.meta.main) {
  const flag = (name: string): string | undefined => { const i = Bun.argv.indexOf(name); return i < 0 ? undefined : Bun.argv[i + 1]; };
  const directory = flag("--dir");
  const calledBy = (id: string | undefined): boolean => id !== undefined && Bun.argv.includes(`chrome-extension://${id}/`);
  const role = calledBy(flag("--chrome")) ? "chrome" : calledBy(flag("--arcmod")) ? "arcmod" : undefined;
  if (directory === undefined || role === undefined) throw new Error("this host is started by the browsers; set it up with bun tools/passkeys.ts install");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const paths = { socket: join(directory, "chrome.sock"), seen: join(directory, "helper-installed") };
  await (role === "chrome" ? runChromeRole(paths) : runArcModRole(paths));
  process.exit(0);
}
