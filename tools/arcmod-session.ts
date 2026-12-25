// Which agent a command comes from, and the way to the small process that holds that agent's connection to ArcMod.
//
// Each command is a process of its own, but the person only allows the connection once. So the first command starts a
// holder (tools/arcmod.ts --hold), which keeps the connection and ends with the agent. Commands reach it by a Unix
// socket in a private folder. Any program of this user could open that socket, so the holder asks macOS who is calling
// and only answers processes that the agent itself started.
import { dlopen, FFIType, ptr } from "bun:ffi";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { failed, type Answer } from "./arcmod-text";
import { isRecord, type Json } from "./tab-proxy";

export interface Process { readonly id: number; readonly parent: number; readonly started: string; readonly name: string }
export const readProcesses = async (): Promise<ReadonlyMap<number, Process>> => {
  const listing = await new Response(Bun.spawn(["/bin/ps", "-axo", "pid=,ppid=,stat=,lstart=,comm="], { stdout: "pipe", stderr: "ignore", env: { LC_ALL: "C" } }).stdout).text();
  return parseProcesses(listing);
};
// Without those that have ended but that their parent hasn't cleared away yet (Z).
export const parseProcesses = (listing: string): ReadonlyMap<number, Process> => new Map(listing.split("\n").flatMap((line) => {
  const [, id, parent, started, name] = /^\s*(\d+)\s+(\d+)\s+[^Z\s]\S*\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.+)$/.exec(line) ?? [];
  return id === undefined || parent === undefined || started === undefined || name === undefined ? [] : [[Number(id), { id: Number(id), parent: Number(parent), started: started.replaceAll(/\s+/g, " "), name: basename(name.trim()).replace(/^-/, "") }] as const];
}));
// A process and the ones above it, without launchd.
export const lineage = (processes: ReadonlyMap<number, Process>, id: number): readonly Process[] => {
  const line: Process[] = [];
  for (let next = processes.get(id); next !== undefined && next.id > 1 && !line.includes(next); next = processes.get(next.parent)) line.push(next);
  return line;
};
const agents = new Set(["claude", "codex"]);
const inBetween = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "env", "timeout", "gtimeout", "nohup", "nice", "xargs", "time", "sudo", "sandbox-exec", "script", "caffeinate"]);
// The agent that a command belongs to: the nearest Claude Code or Codex above it, or else the nearest program that isn't
// a shell or the like. In a terminal that's the program that shows the window or logs in.
export const agentOf = (processes: ReadonlyMap<number, Process>, id: number): Process | undefined => {
  const [self, ...above] = lineage(processes, id);
  // An agent that calls by itself counts for itself, not for the agent that started it.
  if (self !== undefined && agents.has(self.name)) return self;
  return above.find(({ name }) => agents.has(name)) ?? above.find(({ name }) => !inBetween.has(name));
};
// An MCP client starts its server itself. Through a shell it's a command of the agent's, which belongs to its session.
export const startedDirectly = (processes: ReadonlyMap<number, Process>, id: number): boolean => {
  const parent = processes.get(processes.get(id)?.parent ?? 0);
  return parent !== undefined && !inBetween.has(parent.name);
};

// One agent session: a process, and with Codex a conversation in it. Another process that gets the same number later
// started at another time. The test build has sessions of its own. An MCP server is a session by itself.
export interface Owner { readonly id: number; readonly started: string; readonly conversation: string; readonly testing: boolean; readonly isServer: boolean }
export const sessionKey = ({ id, started, conversation, testing, isServer }: Owner): string => `s-${createHash("sha256").update(JSON.stringify([id, started, conversation, testing, isServer])).digest("hex").slice(0, 24)}`;
// Whether a caller is the owner itself, as an MCP server is, or a command of that agent. An agent that another one
// started, or that runs in the same terminal, is somebody else.
export const belongsTo = (processes: ReadonlyMap<number, Process>, caller: number, owner: Owner): boolean => {
  const found = owner.isServer ? processes.get(caller) : agentOf(processes, caller);
  return found !== undefined && found.id === owner.id && found.started === owner.started;
};
export const isRunning = (processes: ReadonlyMap<number, Process>, owner: Owner): boolean => processes.get(owner.id)?.started === owner.started;

// The folder for the sockets, which only this user can open.
export const socketFolder = (): string => {
  const folder = join(tmpdir(), "arcmod-sessions");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const { uid, mode } = lstatSync(folder);
  if (!lstatSync(folder).isDirectory() || uid !== process.getuid?.()) throw new Error(`${folder} isn't a folder of this user`);
  if ((mode & 0o077) !== 0) chmodSync(folder, 0o700);
  return folder;
};
export const socketPath = (owner: Owner): string => join(socketFolder(), `${sessionKey(owner)}.sock`);

const { symbols: system } = dlopen("/usr/lib/libSystem.B.dylib", { getsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 } });
// The process at the other end of a Unix socket, by macOS (LOCAL_PEERPID in sys/un.h).
const peer = (socket: number): number | undefined => {
  const [id, size] = [new Int32Array(1), new Uint32Array([4])];
  return system.getsockopt(socket, 0, 2, ptr(id), ptr(size)) === 0 ? id[0] : undefined;
};

export type Handle = (name: unknown, given: unknown, stop: AbortSignal) => Promise<Answer>;
interface Caller { readonly allowed: Promise<boolean>; readonly parts: string[]; readonly decoder: TextDecoder; readonly stop: AbortController; readonly waiting: Buffer[] }
const longestRequest = 4 * 1024 * 1024;

// Listens for the agent's commands: one line with a request, and one with the answer.
export const listen = (owner: Owner, handle: Handle): { readonly stop: () => void } => {
  const path = socketPath(owner);
  rmSync(path, { force: true });
  const before = process.umask(0o077);
  type Socket = Bun.Socket<Caller>;
  // Sends what fits, and the rest when there's room.
  const flush = (socket: Socket): void => {
    const { waiting } = socket.data;
    while (waiting[0] !== undefined) {
      const sent = Math.max(0, socket.write(waiting[0]));
      if (sent < waiting[0].length) { waiting[0] = waiting[0].subarray(sent); return; }
      waiting.shift();
    }
    socket.end();
  };
  const reply = (socket: Socket, answer: Answer): void => { socket.data.waiting.push(Buffer.from(`${JSON.stringify(answer)}\n`)); flush(socket); };
  const respond = async (socket: Socket, line: string): Promise<void> => {
    if (!await socket.data.allowed) { reply(socket, failed("This connection belongs to another agent session.")); return; }
    const request = ((): unknown => { try { return JSON.parse(line); } catch { return undefined; } })();
    if (!isRecord(request)) { reply(socket, failed("The request can't be read.")); return; }
    reply(socket, await handle(request.name, request.given, socket.data.stop.signal).catch((error: unknown) => failed(`The command failed: ${error instanceof Error ? error.message : String(error)}`)));
  };
  const server = Bun.listen<Caller>({
    unix: path,
    socket: {
      open: (socket) => {
        // Asked at once: the caller could be gone later.
        const caller = "fd" in socket && typeof socket.fd === "number" ? peer(socket.fd) : undefined;
        socket.data = { allowed: caller === undefined ? Promise.resolve(false) : readProcesses().then((processes) => belongsTo(processes, caller, owner), () => false), parts: [], decoder: new TextDecoder(), stop: new AbortController(), waiting: [] };
      },
      data: (socket, chunk) => {
        const { parts, decoder } = socket.data;
        parts.push(decoder.decode(chunk, { stream: true }));
        if (parts.reduce((sum, part) => sum + part.length, 0) > longestRequest) { socket.terminate(); return; }
        if (!parts.at(-1)?.includes("\n")) return;
        void respond(socket, parts.splice(0).join("").split("\n")[0] ?? "");
      },
      drain: (socket) => { if (socket.data.waiting.length > 0) flush(socket); },
      // The command was stopped, so its next steps aren't wanted either.
      close: (socket) => { socket.data.stop.abort(); },
      error: (socket) => { socket.data.stop.abort(); },
    },
  });
  process.umask(before);
  return { stop: () => { server.stop(true); rmSync(path, { force: true }); } };
};

const readAnswer = (line: string): Answer | undefined => {
  const value = ((): unknown => { try { return JSON.parse(line); } catch { return undefined; } })();
  if (!isRecord(value) || typeof value.says !== "string") return undefined;
  const { outcome, says, page, file } = value;
  if (outcome !== "done" && outcome !== "failed" && outcome !== "not connected") return undefined;
  return { outcome, says, page: typeof page === "string" ? page : undefined, file: typeof file === "string" ? file : undefined };
};
// Sends one request. Undefined if nobody is listening.
const send = (path: string, request: Json, stop?: AbortSignal): Promise<Answer | undefined> => new Promise((resolve) => {
  const parts: Buffer[] = [];
  const state = { connected: false };
  const socket = createConnection(path);
  stop?.addEventListener("abort", () => { socket.destroy(); }, { once: true });
  socket.on("connect", () => { state.connected = true; socket.write(`${JSON.stringify(request)}\n`); });
  socket.on("data", (part: Buffer) => { parts.push(part); });
  socket.on("error", () => undefined);
  socket.on("close", () => {
    const answer = readAnswer(Buffer.concat(parts).toString("utf8"));
    resolve(state.connected ? answer ?? failed("The session ended before it answered. Read the page before you repeat a step: it may have happened.") : undefined);
  });
});

// Asks the agent's holder, and starts it if there's none yet.
export const createCaller = (owner: Owner, startHolder: () => void) => async (name: string, given: unknown, stop?: AbortSignal): Promise<Answer> => {
  const path = socketPath(owner);
  const first = await send(path, { name, given }, stop);
  if (first !== undefined) return first;
  startHolder();
  for (let turn = 0; turn < 300 && stop?.aborted !== true; turn += 1) {
    await Bun.sleep(50);
    const answer = await send(path, { name, given }, stop);
    if (answer !== undefined) return answer;
  }
  return failed("The process that holds this session's connection didn't start.");
};
