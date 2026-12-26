#!/usr/bin/env bun
// Playwright's MCP server (@playwright/mcp) in the ArcMod you already have open. Register it in place of the
// Playwright plugin:
//   claude mcp add -s user playwright -- /absolute/path/to/arc/tools/playwright-arcmod.sh /absolute/path/to/bun
// The shell script matters: it leaves the folder a session starts in, where files could make Bun run other code.
// Nothing starts and nothing is asked until the first browser tool. Then it connects through Chromium's own setting
// (chrome://inspect/#remote-debugging), and ArcMod asks "Allow remote debugging?" once per session. Playwright gets
// only the tabs it opens, through tools/tab-proxy.ts; they open in the background and close when the session ends.
// Settings → ArcMod → Agent browser tools turns it off.
//
// Two processes: the one the MCP client starts only waits. The work happens in a second one of its own process group,
// which notices when the first is gone, even after kill -9, and still has the connection it needs to close the tabs.
//
// stdout belongs to the MCP connection, so nothing here prints to it.
import { closeSync, existsSync, openSync, readFileSync, readlinkSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { agentToolsEnabled, sessionIdentity } from "./agent-session";
import { isOpen } from "./import-arc-data";
import { openPatiently, type PatientSocket } from "./patient-websocket";
import { ConnectProblem, checkedCall, createLink, createSessionFolder, fileInside, onlyKnownTools, projectFolder, removeOldSessionFolders, type Link } from "./playwright-session";
import { createTabProxy, isRecord, serveTabProxy, type Kept, type TabProxy } from "./tab-proxy";

const repo = join(import.meta.dir, "..");
// The version in bun.lock, by its own path: a project's node_modules or .npmrc can't put another one in its place.
const playwright = join(repo, "node_modules/@playwright/mcp/cli.js");
// Keeps Bun from reading bunfig.toml, .env and tsconfig.json in the folder it starts in.
export const isolated = ["--config=/dev/null", "--no-env-file", `--tsconfig-override=${join(repo, "tsconfig.json")}`];
const answerWithin = 120_000;
// Without a window to ask in, ArcMod says no at once. Nobody chooses Cancel that fast.
const tooFastForAPerson = 500;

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

// What a lost connection leaves, and the run of the browser it was in. Another run doesn't have these tabs, and its
// profiles have other ids.
interface Left extends Kept { readonly browser: string }
const runningBrowser = (data: string): string => { try { return readlinkSync(join(data, "User Data/SingletonLock")); } catch { return ""; } };

// Connects to the browser that has this data folder open. Throws a sentence for the agent if it can't. The person may
// take their time to answer; `stop` ends the wait. `onClose` gets what an allowed connection leaves behind.
export const connect = async ({ data, name, onClose, kept, stop, uploadable, askAgain = "they can reconnect the playwright server with /mcp" }: {
  readonly data: string;
  readonly name: string;
  // What the person can do after a Cancel.
  readonly askAgain?: string;
  readonly onClose?: (proxy: TabProxy, left: Left) => void;
  readonly kept?: Left | undefined;
  readonly stop?: AbortSignal;
  readonly uploadable?: (path: string) => string | undefined;
}): Promise<Connection> => {
  const portFile = join(data, "User Data/DevToolsActivePort");
  const notOpen = `${name} isn't open. Ask the user to open it, then try again.`;
  const off = `${name} doesn't let agents in yet. Ask the user to open chrome://inspect/#remote-debugging in ${name} and turn on "Allow remote debugging for this browser instance", then try again.`;
  if (!isOpen(data)) throw new ConnectProblem(notOpen);
  if (!existsSync(portFile)) throw new ConnectProblem(off);
  const [port = "", path = ""] = readFileSync(portFile, "utf8").split("\n");
  if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[\w-]+$/.test(path)) throw new ConnectProblem(off);
  // Chromium leaves the file behind when the setting is turned off or the browser quits.
  if (!await listening(Number(port))) throw new ConnectProblem(off);

  const browser = runningBrowser(data);
  const asked = performance.now();
  // The browser may speak before this function goes on, so the proxy exists first.
  const socket: { current?: PatientSocket } = {};
  const proxy = createTabProxy((message) => socket.current?.send(JSON.stringify(message)) ?? false, uploadable);
  const connection = openPatiently(Number(port), path, {
    message: (line) => {
      const message: unknown = JSON.parse(line);
      if (isRecord(message)) proxy.fromBrowser(message);
    },
    close: () => { onClose?.(proxy, { ...proxy.browserGone(), browser }); },
  });
  socket.current = connection;
  stop?.addEventListener("abort", connection.close);
  const allowed = await connection.opened;
  stop?.removeEventListener("abort", connection.close);
  if (stop?.aborted === true) throw new ConnectProblem("The connection was ended.");
  if (!allowed) {
    // The engine looks for a window to ask in, but not among incognito ones.
    if (performance.now() - asked < tooFastForAPerson) throw new ConnectProblem(`No ${name} window is open that can ask the user "Allow remote debugging?". Ask them to click a tab in an ordinary window, not an incognito one, or to open one (File > New Window), then try again. This goes for incognito tabs too.`);
    if (!isOpen(data)) throw new ConnectProblem(notOpen);
    if (!await listening(Number(port))) throw new ConnectProblem(off);
    throw new ConnectProblem(`The user didn't allow the connection when ${name} asked "Allow remote debugging?". This session won't ask again. If they change their mind, ${askAgain}.`, true);
  }
  await proxy.start(kept?.browser === browser ? kept : undefined);
  return { proxy, closed: () => !connection.isOpen(), close: connection.close };
};
const listening = async (port: number): Promise<boolean> => {
  try {
    (await Bun.connect({ hostname: "127.0.0.1", port, socket: { data: () => undefined } })).end();
    return true;
  } catch { return false; }
};

export const turnedOff = "The user turned off agent browser tools (Settings → ArcMod → Agent browser tools).";
// A session's connection, made when it's first needed. `onLost` says that it's gone, and `onTurnedOff` that the person
// turned the agent tools off, also in the middle of a call or while ArcMod is asking.
export const holdConnection = ({ identity, answerWithin, uploadable, askAgain, onLost, onTurnedOff }: {
  readonly identity: { readonly appName: string; readonly bundleId: string; readonly displayName: string };
  readonly answerWithin: number;
  readonly uploadable: (path: string) => string | undefined;
  readonly askAgain?: string;
  readonly onLost: (proxy: TabProxy) => void;
  readonly onTurnedOff: () => void;
}): Link<Connection> => {
  const state: { kept?: Left | undefined } = {};
  const link = createLink({
    appName: identity.displayName,
    answerWithin,
    connect: async (stop) => {
      const connection = await connect({
        data: join(homedir(), "Library/Application Support", identity.appName), name: identity.displayName, kept: state.kept, stop, uploadable, ...(askAgain === undefined ? {} : { askAgain }),
        // What an earlier connection left is still there if this one was never allowed.
        onClose: (proxy, left) => {
          const before = state.kept?.browser === left.browser ? state.kept : undefined;
          state.kept = { ...left, tabs: [...new Set([...before?.tabs ?? [], ...left.tabs])], profile: left.profile ?? before?.profile };
          onLost(proxy);
        },
      });
      if (state.kept !== undefined) state.kept = { ...state.kept, tabs: [] };
      return connection;
    },
  });
  setInterval(() => { if (link.active() && !agentToolsEnabled(identity.bundleId)) onTurnedOff(); }, 500);
  return link;
};

// The MCP server: Playwright's, plus a stop before each tool call to make sure there's a browser to use.
const serve = async ({ identity, cli, withCode, projectPath }: {
  readonly identity: { readonly appName: string; readonly bundleId: string; readonly displayName: string };
  readonly cli: string;
  readonly withCode: boolean;
  readonly projectPath: string;
}): Promise<void> => {
  const parent = process.ppid;
  removeOldSessionFolders();
  const folder = createSessionFolder();
  const project = projectFolder(projectPath);
  const state: { ending?: Promise<void> } = {};
  const link = holdConnection({
    identity, answerWithin, uploadable: (path) => fileInside([folder.uploads], path),
    onLost: (proxy) => { void server.dropClients(proxy); },
    onTurnedOff: () => { void turnOff(); },
  });
  const server = serveTabProxy(() => link.current()?.proxy);
  // The endpoint has the secret in it, and any program can read another's environment and arguments. So it goes through
  // a file that has no name any more.
  const configFile = join(folder.root, "config.json");
  // Playwright gives a click 5 s. On a busy Mac a tab in the background can need more.
  writeFileSync(configFile, JSON.stringify({ browser: { cdpEndpoint: server.endpoint }, timeouts: { action: 15_000 } }), { mode: 0o600 });
  const config = openSync(configFile, "r");
  unlinkSync(configFile);
  const mcp = Bun.spawn([process.execPath, ...isolated, cli], {
    cwd: folder.root, stdio: ["pipe", "pipe", "pipe", config],
    env: { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: tmpdir(), PLAYWRIGHT_MCP_CONFIG: "/dev/fd/3", PLAYWRIGHT_MCP_OUTPUT_DIR: folder.files, PLAYWRIGHT_MCP_FILE_PATHS: "absolute", PLAYWRIGHT_MCP_IGNORE_ROOTS: "true",
      PLAYWRIGHT_MCP_WEBMCP: "false" },
  });
  closeSync(config);
  void (async () => { for await (const line of lines(mcp.stderr)) process.stderr.write(`${server.hideSecret(line)}\n`); })();

  // Closes the tabs, then the connection. A browser that doesn't answer doesn't hold the session up.
  const disconnect = async (): Promise<void> => {
    await Promise.race([server.dropClients(), Bun.sleep(4000)]);
    link.close();
  };
  const end = async (): Promise<never> => {
    state.ending ??= disconnect();
    await state.ending;
    mcp.kill();
    await Promise.race([mcp.exited, Bun.sleep(2000)]);
    rmSync(folder.root, { recursive: true, force: true });
    process.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { void end(); });
  setInterval(() => { if (process.ppid !== parent) void end(); }, 300);

  const toClient = (message: unknown): void => { process.stdout.write(`${JSON.stringify(message)}\n`); };
  const explain = (id: unknown, reason: string): void => { toClient({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: reason }] } }); };
  const toPlaywright = (message: unknown): void => { void mcp.stdin.write(`${JSON.stringify(message)}\n`); void mcp.stdin.flush(); };

  // Tool calls that aren't answered yet, and the ones Playwright's answer to isn't wanted any more.
  const calls = new Set<unknown>();
  const unwanted = new Set<unknown>();
  const off: { ending?: Promise<void> | undefined } = {};
  const turnOff = (): Promise<void> => {
    for (const id of calls) { unwanted.add(id); explain(id, turnedOff); }
    calls.clear();
    return off.ending ??= disconnect().finally(() => { off.ending = undefined; });
  };

  const handleTool = async (message: Readonly<Record<string, unknown>>): Promise<void> => {
    const { id } = message;
    calls.add(id);
    const checked = checkedCall(message, { project, folder, withCode });
    const problem = async (): Promise<string | undefined> => {
      if (typeof checked === "string") return checked;
      if (!agentToolsEnabled(identity.bundleId)) { await turnOff(); return turnedOff; }
      return state.ending === undefined ? await link.problem() : "This session is ending.";
    };
    const reason = await problem();
    // Cancelled or answered meanwhile. Playwright never saw it, so there's no answer to drop.
    if (!calls.has(id)) { unwanted.delete(id); return; }
    if (reason === undefined) { toPlaywright(checked); return; }
    calls.delete(id);
    explain(id, reason);
  };
  // Whatever goes wrong, the agent gets an answer.
  const callTool = (message: Readonly<Record<string, unknown>>): Promise<void> => handleTool(message).catch((error: unknown) => {
    unwanted.delete(message.id);
    if (calls.delete(message.id)) explain(message.id, `The call failed before it reached the browser: ${error instanceof Error ? error.message : String(error)}`);
  });
  const parse = (line: string): unknown => { try { return JSON.parse(line); } catch { return undefined; } };

  void (async () => {
    for await (const line of lines(mcp.stdout)) {
      const message = parse(server.hideSecret(line));
      if (!isRecord(message)) continue;
      // Requests from Playwright have ids of their own.
      if (message.method === undefined) {
        calls.delete(message.id);
        if (unwanted.delete(message.id)) continue;
      }
      toClient(onlyKnownTools(message, withCode));
    }
    await end();
  })();
  for await (const line of lines(Bun.stdin.stream())) {
    const message = parse(line);
    if (!isRecord(message)) continue;
    if (message.method === "tools/call") { void callTool(message); continue; }
    if (message.method === "notifications/cancelled" && isRecord(message.params)) calls.delete(message.params.requestId);
    toPlaywright(message);
  }
  await end();
};

if (import.meta.main) {
  // For tests: --validation uses the test build (bun tools/build-mod.ts --validation) in place of the everyday ArcMod.
  // Only then, --with-code offers every tool, and --playwright=<file> stands in for Playwright.
  const args = process.argv.slice(2);
  const testing = args.includes("--validation");
  const option = (name: string): string | undefined => args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
  const projectPath = option("project");
  if (projectPath === undefined || process.cwd() !== repo || isolated.some((flag) => !process.execArgv.includes(flag))) {
    process.stderr.write(`Start this with ${join(import.meta.dir, "playwright-arcmod.sh")}, so that files in the current folder can't change what runs.\n`);
    process.exit(1);
  }
  if (args.includes("--serve")) {
    const standIn = testing ? option("playwright") : undefined;
    if (standIn === undefined && !existsSync(playwright)) {
      process.stderr.write(`Playwright isn't installed. Run bun install in ${repo}.\n`);
      process.exit(1);
    }
    await serve({ identity: sessionIdentity(testing), cli: standIn ?? playwright, withCode: testing && args.includes("--with-code"), projectPath });
  } else {
    const worker = Bun.spawn([process.execPath, ...isolated, import.meta.path, "--serve", ...args], { stdin: "inherit", stdout: "inherit", stderr: "inherit", detached: true });
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { worker.kill(signal); });
    const code = await worker.exited;
    removeOldSessionFolders();
    process.exit(code);
  }
}
