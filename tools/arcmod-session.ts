// Which agent a command comes from, and the way to the small process that holds that agent's connection to ArcMod.
//
// Each command is a process of its own, but the person only allows the connection once. So the first command starts a
// holder (tools/arcmod.ts --hold), which keeps the connection and ends with the agent. Commands reach it by a Unix
// socket in a private folder. Any program of this user could open that socket, so the holder asks macOS who is calling
// and only answers processes that the agent itself started.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { failed, type Answer } from "./arcmod-text";
import type { Send } from "./arcmod-watch";
import { isRecord, type Json } from "./tab-proxy";

export interface Process { readonly id: number; readonly parent: number; readonly started: string; readonly name: string }
export const readProcesses = (): Promise<ReadonlyMap<number, Process>> => new Promise((resolve, reject) => {
  const parts: Buffer[] = [];
  const child = spawn("/bin/ps", ["-axo", "pid=,ppid=,stat=,lstart=,comm="], { stdio: ["ignore", "pipe", "ignore"], env: { LC_ALL: "C" } });
  child.stdout?.on("data", (part: Buffer) => { parts.push(part); });
  child.on("error", reject);
  child.on("close", () => { resolve(parseProcesses(Buffer.concat(parts).toString("utf8"))); });
});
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
// started at another time. `app` is the bundle id of the ArcMod it uses: the test build has sessions of its own. An MCP server is a session by itself.
export interface Owner { readonly id: number; readonly started: string; readonly conversation: string; readonly app: string; readonly isServer: boolean }
export const sessionKey = ({ id, started, conversation, app, isServer }: Owner): string => `s-${createHash("sha256").update(JSON.stringify([id, started, conversation, app, isServer])).digest("hex").slice(0, 24)}`;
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
  const found = lstatSync(folder);
  if (!found.isDirectory() || found.uid !== process.getuid?.()) throw new Error(`${folder} isn't a folder of this user`);
  if ((found.mode & 0o077) !== 0) chmodSync(folder, 0o700);
  return folder;
};
export const socketPath = (owner: Owner): string => join(socketFolder(), `${sessionKey(owner)}.sock`);

// The names of a session's tabs and the numbers of its events. After an update or a crash another process holds the
// session's connection. It has to go on from the last number, or a name that the agent remembers would mean another tab.
export interface Numbers { readonly last: (what: "events" | "tabs" | "theirs") => number; readonly next: (what: "events" | "tabs" | "theirs") => number }
export const createNumbers = (path?: string): Numbers => {
  const read = (): Json => {
    if (path === undefined || !existsSync(path)) return {};
    const found: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isRecord(found)) throw new Error(`${path} can't be read`);
    return found;
  };
  const numbers = new Map(Object.entries(read()).map(([what, number]): readonly [string, number] => {
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 0) throw new Error(`${path ?? ""} can't be read`);
    return [what, number];
  }));
  const last = (what: string): number => numbers.get(what) ?? 0;
  return {
    last,
    next: (what) => {
      const number = last(what) + 1;
      numbers.set(what, number);
      if (path !== undefined) {
        // On a full disk the numbers still count up as long as this process lives.
        try { writeFileSync(`${path}.new`, JSON.stringify(Object.fromEntries(numbers)), { mode: 0o600 }); renameSync(`${path}.new`, path); } catch { /* see above */ }
      }
      return number;
    },
  };
};

export type Handle = (request: Json, stop: AbortSignal, send: Send) => Promise<Answer>;
const longestRequest = 4 * 1024 * 1024;

// Listens for the agent's commands: one line with a request, and one with the answer. For events there are lines before it.
export const listen = (owner: Owner, { newPeers, isOutdated }: { readonly newPeers: (socket: string) => readonly number[]; readonly isOutdated: (version: unknown) => boolean }, handle: Handle): { readonly stop: () => void } => {
  const path = socketPath(owner);
  rmSync(path, { force: true });
  // macOS names the callers, but not which connection is whose. When several come at once, all have to be the agent's.
  const batch: { callers: number[]; taken: number } = { callers: [], taken: 0 };
  const isAllowed = (): Promise<boolean> => {
    batch.callers.push(...newPeers(path));
    batch.taken += 1;
    const callers = [...batch.callers];
    if (batch.taken >= batch.callers.length) { batch.callers = []; batch.taken = 0; }
    if (callers.length === 0) return Promise.resolve(false);
    return readProcesses().then((processes) => callers.every((caller) => belongsTo(processes, caller, owner)), () => false);
  };
  const open = new Set<Socket>();
  const reply = (socket: Socket, answer: Answer): void => { socket.end(`${JSON.stringify(answer)}\n`); };
  const respond = async (socket: Socket, allowed: Promise<boolean>, line: string, stop: AbortSignal): Promise<void> => {
    if (!await allowed) { reply(socket, failed("This connection belongs to another agent session.")); return; }
    const request = ((): unknown => { try { return JSON.parse(line); } catch { return undefined; } })();
    if (!isRecord(request)) { reply(socket, failed("The request can't be read.")); return; }
    if (isOutdated(request.version)) { socket.end(`${JSON.stringify({ outdated: true })}\n`); return; }
    const send = async (events: readonly Json[]): Promise<boolean> => {
      if (!stop.aborted && !socket.write(`${JSON.stringify({ events })}\n`)) {
        const room = Promise.withResolvers<void>();
        socket.once("drain", () => { room.resolve(); });
        stop.addEventListener("abort", () => { room.resolve(); }, { once: true });
        await room.promise;
      }
      return !stop.aborted;
    };
    reply(socket, await handle(request, stop, send).catch((error: unknown) => failed(`The command failed: ${error instanceof Error ? error.message : String(error)}`)));
  };
  // The caller waits for the answer with its own end still open, so an end from there means that it's gone.
  const server = createServer((socket) => {
    // Asked at once: the caller could be gone later.
    const allowed = isAllowed();
    const parts: Buffer[] = [];
    const state = { size: 0, answering: false };
    const stop = new AbortController();
    open.add(socket);
    socket.on("data", (part: Buffer) => {
      if (state.answering) return;
      parts.push(part);
      state.size += part.length;
      if (state.size > longestRequest) { socket.destroy(); return; }
      if (!part.includes(10)) return;
      state.answering = true;
      void respond(socket, allowed, Buffer.concat(parts).toString("utf8").split("\n")[0] ?? "", stop.signal);
    });
    // The command was stopped, so its next steps aren't wanted either.
    socket.on("end", () => { stop.abort(); });
    socket.on("close", () => { open.delete(socket); stop.abort(); });
    socket.on("error", () => { stop.abort(); });
  });
  const before = process.umask(0o077);
  server.listen(path, () => {
    process.umask(before);
    // The first time it finds the socket that listens (tools/arcmod-native/system.c).
    newPeers(path);
  });
  return { stop: () => { server.close(); for (const socket of open) socket.destroy(); rmSync(path, { force: true }); } };
};

const readAnswer = (line: string): Answer | undefined => {
  const value = ((): unknown => { try { return JSON.parse(line); } catch { return undefined; } })();
  if (!isRecord(value) || typeof value.says !== "string") return undefined;
  const { outcome, says, page, file } = value;
  if (outcome !== "done" && outcome !== "failed" && outcome !== "not connected" && outcome !== "not yet") return undefined;
  return { outcome, says, page: typeof page === "string" ? page : undefined, file: typeof file === "string" ? file : undefined };
};
// Sends one request, and passes on the events that come before its answer. "nobody" if none is listening, "outdated" if
// that holder makes room for a new one, and "lost" if it ended without an answer.
const send = (path: string, request: Json, stop?: AbortSignal, onEvents?: (events: readonly Json[]) => void): Promise<Answer | "nobody" | "outdated" | "lost"> => new Promise((resolve) => {
  const parts: Buffer[] = [];
  const state = { connected: false };
  const socket = createConnection(path);
  stop?.addEventListener("abort", () => { socket.destroy(); }, { once: true });
  socket.on("connect", () => { state.connected = true; socket.write(`${JSON.stringify(request)}\n`); });
  socket.on("data", (part: Buffer) => {
    parts.push(part);
    if (onEvents === undefined || !part.includes(10)) return;
    const received = Buffer.concat(parts.splice(0));
    const end = received.lastIndexOf(10) + 1;
    const others = received.subarray(0, end).toString("utf8").split("\n").filter((line) => {
      const value = ((): unknown => { try { return JSON.parse(line); } catch { return undefined; } })();
      if (!isRecord(value) || !Array.isArray(value.events)) return line !== "";
      onEvents(value.events.filter(isRecord));
      return false;
    });
    parts.push(Buffer.from(others.map((line) => `${line}\n`).join("")), received.subarray(end));
  });
  socket.on("error", () => undefined);
  socket.on("close", () => {
    const line = Buffer.concat(parts).toString("utf8");
    resolve(!state.connected ? "nobody" : line === '{"outdated":true}\n' ? "outdated" : readAnswer(line) ?? "lost");
  });
});

// Asks the agent's holder, and starts it if there's none yet.
export const createCaller = (owner: Owner, version: string, startHolder: () => void) => async (name: string, given: unknown, stop?: AbortSignal, onEvents?: (events: readonly Json[]) => void): Promise<Answer> => {
  const path = socketPath(owner);
  const holder = { leaves: false };
  for (let turn = 0; turn <= 300 && stop?.aborted !== true; turn += 1) {
    const answer = await send(path, { name, given, version }, stop, onEvents);
    if (typeof answer !== "string") return answer;
    // One that makes room does nothing more.
    if (answer === "lost" && !holder.leaves) return failed("The session ended before it answered. Read the page before you repeat a step: it may have happened.");
    if (answer === "outdated") holder.leaves = true;
    // Once a second: one that starts while another is still ending leaves again.
    if (turn % 20 === 0) startHolder();
    await new Promise((resolve) => { setTimeout(resolve, 50); });
  }
  return failed("The process that holds this session's connection didn't start.");
};
