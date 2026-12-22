// The parts of tools/playwright-arcmod.ts that decide: when to ask, what to say, and which files and tools an agent gets.
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { isRecord, type Json } from "./tab-proxy";

// Why there's no connection, as a sentence for the agent. `declined`: the person said no.
export class ConnectProblem extends Error { constructor(message: string, readonly declined = false) { super(message); } }

export interface Closable { readonly closed: () => boolean; readonly close: () => void }
export interface Link<Connection extends Closable> {
  // Makes sure there's a connection. Returns why not, if so.
  readonly problem: () => Promise<string | undefined>;
  readonly current: () => Connection | undefined;
  // Connected, or waiting for the person's answer.
  readonly active: () => boolean;
  readonly close: () => void;
}

// One connection for a session, and one question to the person for it. A question nobody has answered yet stays, and
// later calls wait for the same one. After a no, only the person can start over, by reconnecting the server.
export const createLink = <Connection extends Closable>(options: {
  readonly connect: (stop: AbortSignal) => Promise<Connection>;
  readonly appName: string;
  readonly answerWithin: number;
}): Link<Connection> => {
  type State =
    | { readonly tag: "none" }
    | { readonly tag: "asking"; readonly attempt: Promise<string | undefined>; readonly stop: AbortController }
    | { readonly tag: "open"; readonly connection: Connection }
    | { readonly tag: "declined"; readonly message: string };
  const link: { state: State } = { state: { tag: "none" } };

  const ask = (): Promise<string | undefined> => {
    const stop = new AbortController();
    const settle = (next: State): void => { if (link.state.tag === "asking" && link.state.stop === stop) link.state = next; };
    const attempt = options.connect(stop.signal).then((connection) => {
      if (stop.signal.aborted) { connection.close(); return "The connection was ended."; }
      settle({ tag: "open", connection });
      return undefined;
    }, (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      settle(error instanceof ConnectProblem && error.declined ? { tag: "declined", message } : { tag: "none" });
      return message;
    });
    link.state = { tag: "asking", attempt, stop };
    return attempt;
  };

  return {
    problem: async () => {
      const { state } = link;
      if (state.tag === "declined") return state.message;
      if (state.tag === "open" && !state.connection.closed()) return undefined;
      const { promise, resolve: done } = Promise.withResolvers<string>();
      const timer = setTimeout(() => { done(`Nobody has answered "Allow remote debugging?" in ${options.appName} yet. The question is still open there. Ask the user to choose Allow, then try again.`); }, options.answerWithin);
      try { return await Promise.race([state.tag === "asking" ? state.attempt : ask(), promise]); } finally { clearTimeout(timer); }
    },
    current: () => link.state.tag === "open" && !link.state.connection.closed() ? link.state.connection : undefined,
    active: () => link.state.tag === "open" || link.state.tag === "asking",
    close: () => {
      const { state } = link;
      if (state.tag === "declined") return;
      link.state = { tag: "none" };
      if (state.tag === "asking") state.stop.abort();
      if (state.tag === "open") state.connection.close();
    },
  };
};

const inside = (folder: string, path: string): boolean => { const way = relative(folder, path); return way !== ".." && !way.startsWith("../") && !way.startsWith("/"); };
// The real path of a file, if it's in one of these folders once links are followed. Not a folder: links in it could lead
// anywhere.
export const fileInside = (folders: readonly string[], file: string): string | undefined => {
  try {
    const path = realpathSync(file);
    return statSync(path).isFile() && folders.some((folder) => inside(realpathSync(folder), path)) ? path : undefined;
  } catch { return undefined; }
};
// The folder a session was started in, unless that would mean the whole home folder.
export const projectFolder = (folder: string): string | undefined => {
  try {
    const path = realpathSync(folder);
    return inside(path, realpathSync(homedir())) ? undefined : path;
  } catch { return undefined; }
};

// Where Playwright writes what it saw. Only this user can open it, and it goes when the session does.
const prefix = "arcmod-playwright-";
export const createSessionFolder = (): string => realpathSync(mkdtempSync(join(tmpdir(), `${prefix}${process.pid}-`)));
const isRunning = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (error) { return error instanceof Error && "code" in error && error.code === "EPERM"; }
};
// The folders of sessions that were killed.
export const removeOldSessionFolders = (): void => {
  for (const name of readdirSync(tmpdir())) {
    const pid = new RegExp(`^${prefix}(\\d+)-`).exec(name)?.[1];
    if (pid !== undefined && !isRunning(Number(pid))) rmSync(join(tmpdir(), name), { recursive: true, force: true });
  }
};

// browser_run_code_unsafe runs Node code outside the page. An agent has a shell for that, with rules of its own.
export const hiddenTool = "browser_run_code_unsafe";
export const withoutHiddenTool = (message: Json): Json => {
  if (!isRecord(message.result) || !Array.isArray(message.result.tools)) return message;
  return { ...message, result: { ...message.result, tools: message.result.tools.filter((tool: unknown) => !isRecord(tool) || tool.name !== hiddenTool) } };
};
// A tool call as Playwright may get it, or why it doesn't. `folders`: the project's, if any, then the session's.
export const checkedCall = (message: Json, folders: readonly string[]): Json | string => {
  const params = isRecord(message.params) ? message.params : {};
  const { paths, ...others } = isRecord(params.arguments) ? params.arguments : {};
  if (paths === undefined) return message;
  const checked = (Array.isArray(paths) ? paths : [paths]).map((path: unknown) => {
    const file = typeof path === "string" ? path : "";
    return { file, real: fileInside(folders, resolve(folders[0] ?? "/", file)) };
  });
  const outside = checked.find(({ real }) => real === undefined);
  if (outside !== undefined) return `${outside.file} was refused: only files in this project's folder can be uploaded (${folders.join(", ")}).`;
  return { ...message, params: { ...params, arguments: { ...others, paths: checked.map(({ real }) => real) } } };
};
