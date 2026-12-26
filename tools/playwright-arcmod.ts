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
import { closeSync, existsSync, openSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { sessionIdentity } from "./agent-session";
import { agentToolsEnabled } from "./agent-tools-setting";
import { holdConnection, turnedOff } from "./browser-connection";
import { checkedCall, createSessionFolder, fileInside, onlyKnownTools, projectFolder, removeOldSessionFolders } from "./playwright-session";
import { isRecord } from "./tab-proxy";
import { isWholeScript, serveTabProxy } from "./tab-proxy-server";

const repo = join(import.meta.dir, "..");
// The version in bun.lock, by its own path: a project's node_modules or .npmrc can't put another one in its place.
const playwright = join(repo, "node_modules/@playwright/mcp/cli.js");
// Keeps Bun from reading bunfig.toml, .env and tsconfig.json in the folder it starts in.
export const isolated = ["--config=/dev/null", "--no-env-file", `--tsconfig-override=${join(repo, "tsconfig.json")}`];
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
    identity, answerWithin, enabled: () => agentToolsEnabled(identity.bundleId),
    allow: { uploadable: (path) => fileInside([folder.uploads], path), isWholeScript },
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
