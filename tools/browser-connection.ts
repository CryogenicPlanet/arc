// An agent session's connection to the ArcMod a person has open: made when it's first needed, with one question to the
// person, and through the tab proxy (tools/tab-proxy.ts). For the arcmod command and for Playwright's MCP server.
import { existsSync, readFileSync } from "node:fs";
import { connect as openSocket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { openPatiently, type PatientSocket } from "./patient-websocket";
import { ConnectProblem, createLink, type Link } from "./playwright-session";
import { isOpen, runningBrowser } from "./running-browser";
import { createTabProxy, isRecord, type Kept, type TabProxy, type TabProxyOptions } from "./tab-proxy";

// Without a window to ask in, ArcMod says no at once. Nobody chooses Cancel that fast.
const tooFastForAPerson = 500;

export interface Connection { readonly proxy: TabProxy; readonly closed: () => boolean; readonly close: () => void }

// What a lost connection leaves, and the run of the browser it was in.
interface Left extends Kept { readonly browser: string }

// Connects to the browser that has this data folder open. Throws a sentence for the agent if it can't. The person may
// take their time to answer; `stop` ends the wait. `onClose` gets what an allowed connection leaves behind.
export const connect = async ({ data, name, onClose, kept, stop, allow, askAgain = "they can reconnect the playwright server with /mcp" }: {
  readonly data: string;
  readonly name: string;
  // What the person can do after a Cancel.
  readonly askAgain?: string;
  readonly onClose?: (proxy: TabProxy, left: Left) => void;
  readonly kept?: Left | undefined;
  readonly stop?: AbortSignal;
  readonly allow: TabProxyOptions;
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
  const proxy = createTabProxy((message) => socket.current?.send(JSON.stringify(message)) ?? false, allow);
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
const listening = (port: number): Promise<boolean> => new Promise((resolve) => {
  const socket = openSocket({ host: "127.0.0.1", port });
  socket.on("connect", () => { resolve(true); socket.destroy(); });
  socket.on("error", () => { resolve(false); });
});

export const turnedOff = "The user turned off agent browser tools (Settings → ArcMod → Agent browser tools).";
// A session's connection, made when it's first needed. `onLost` says that it's gone, and `onTurnedOff` that the person
// turned the agent tools off, also in the middle of a call or while ArcMod is asking.
export const holdConnection = ({ identity, answerWithin, allow, enabled, askAgain, onLost, onTurnedOff }: {
  readonly identity: { readonly appName: string; readonly bundleId: string; readonly displayName: string };
  readonly answerWithin: number;
  readonly allow: TabProxyOptions;
  // Whether the person lets agents in (Settings → ArcMod → Agent browser tools).
  readonly enabled: () => boolean;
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
        data: join(homedir(), "Library/Application Support", identity.appName), name: identity.displayName, kept: state.kept, stop, allow, ...(askAgain === undefined ? {} : { askAgain }),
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
  setInterval(() => { if (link.active() && !enabled()) onTurnedOff(); }, 500);
  return link;
};
