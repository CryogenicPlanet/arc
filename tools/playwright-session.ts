// The parts of tools/playwright-arcmod.ts that decide: when to ask, what to say, and which files and tools an agent gets.
import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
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
  // Neither of these, and the person hasn't said no.
  readonly idle: () => boolean;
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
    idle: () => link.state.tag === "none" || (link.state.tag === "open" && link.state.connection.closed()),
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

// Playwright's own files (`files`) and copies of what it uploads (`uploads`). Only this user can open the folder, and it
// goes when the session does.
export interface SessionFolder { readonly root: string; readonly files: string; readonly uploads: string }
const prefix = "arcmod-playwright-";
export const createSessionFolder = (): SessionFolder => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `${prefix}${process.pid}-`)));
  const [files, uploads] = [join(root, "files"), join(root, "uploads")];
  for (const folder of [files, uploads]) mkdirSync(folder, { mode: 0o700 });
  return { root, files, uploads };
};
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

// The tools an agent gets. A page can add tools of its own to Playwright's (WebMCP), and those aren't for the agent.
const tools: ReadonlySet<unknown> = new Set<unknown>(["click", "close", "console_messages", "drag", "drop", "emulate_media", "evaluate", "file_upload", "fill_form", "find", "handle_dialog", "hover", "navigate", "navigate_back",
  "network_request", "network_requests", "press_key", "resize", "select_option", "snapshot", "tabs", "take_screenshot", "type", "wait_for"].map((name) => `browser_${name}`));
// Runs Node code outside the page. An agent has a shell for that, with rules of its own.
const codeTool = "browser_run_code_unsafe";
export const onlyKnownTools = (message: Json, withCode: boolean): Json => {
  if (!isRecord(message.result) || !Array.isArray(message.result.tools)) return message;
  return { ...message, result: { ...message.result, tools: message.result.tools.filter((tool: unknown) => isRecord(tool) && (tools.has(tool.name) || (withCode && tool.name === codeTool))) } };
};

// Where a file that Playwright writes goes: into the session's folder and nowhere else. In the project it could replace
// settings, a script or a git hook without anyone being asked.
const outputFile = (files: string, name: string): string | undefined => {
  const file = resolve(files, name);
  if (name === "" || file === files || !inside(files, file)) return undefined;
  // Follows links in the part that exists already. Some names can't be looked up at all, such as very long ones.
  const real = (path: string): string => {
    try { return realpathSync(path); } catch { return lstatSync(path, { throwIfNoEntry: false }) === undefined ? join(real(dirname(path)), basename(path)) : "/"; }
  };
  try { return inside(realpathSync(files), real(file)) ? file : undefined; } catch { return undefined; }
};
// A tool call as Playwright may get it, or why it doesn't. Files to upload are copied into the session's folder, so that
// nothing else is open to Playwright.
export const checkedCall = (message: Json, { project, folder, withCode }: { readonly project: string | undefined; readonly folder: SessionFolder; readonly withCode: boolean }): Json | string => {
  const { name, arguments: given } = isRecord(message.params) ? message.params : {};
  if (name === codeTool && !withCode) return `${codeTool} isn't available here. Use browser_evaluate for code in the page, or your shell for Node code.`;
  if (!tools.has(name) && name !== codeTool) return `There is no tool ${typeof name === "string" ? name : ""}.`;
  // _meta would tell Playwright to work in another folder.
  const { _meta: _, paths, filename, ...others } = isRecord(given) ? given : {};
  const output = typeof filename === "string" ? outputFile(folder.files, filename) : undefined;
  if (filename !== undefined && output === undefined) return `${typeof filename === "string" ? filename : "That name"} was refused: files are only saved in this session's folder, ${folder.files}. Give a name without a path, and copy the file from there.`;
  const readable = project === undefined ? [folder.files] : [project, folder.files];
  const uploads = paths === undefined ? undefined : (Array.isArray(paths) ? paths : [paths]).map((path: unknown) => {
    const file = typeof path === "string" ? path : "";
    return { file, real: fileInside(readable, resolve(project ?? folder.files, file)) };
  });
  const outside = uploads?.find(({ real }) => real === undefined);
  if (outside !== undefined) return `${outside.file} was refused: only files in this project's folder can be uploaded (${readable.join(", ")}).`;
  const copies: string[] = [];
  for (const { file, real } of uploads ?? []) {
    if (real === undefined) continue;
    const copy = join(mkdtempSync(join(folder.uploads, "upload-")), basename(file));
    try { copyFileSync(real, copy, constants.COPYFILE_FICLONE); } catch { return `${file} can't be read.`; }
    copies.push(copy);
  }
  return { ...message, params: { name, arguments: { ...others, ...(output === undefined ? {} : { filename: output }), ...(uploads === undefined ? {} : { paths: copies }) } } };
};
