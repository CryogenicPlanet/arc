#!/usr/bin/env bun
// Playwright's MCP server (@playwright/mcp) on an ArcMod agent browser instead of Chrome. Register it in place of the
// Playwright plugin:
//   claude mcp add -s user playwright -- bun /absolute/path/to/arc/tools/playwright-arcmod.ts
// It reuses the agent ArcMod "playwright" when it's already running on its port, otherwise builds it once (on the
// release engine) and starts it in the background, then attaches Playwright to it over CDP. The agent browser has its
// own profile and test keychain and never takes focus; it stays running for the next session. Your own ArcMod isn't
// touched. Settings → ArcMod → Agent browser tools turns it off.
// ARCMOD_PLAYWRIGHT_PORT picks another port (default 9333). Extra arguments go to @playwright/mcp.
// stdout belongs to the MCP connection, so everything here logs to stderr.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { verifyAgentEndpoint } from "./agent-cdp";
import { agentToolsEnabled, sessionIdentity } from "./agent-session";

const agent = "playwright";
const port = Number(process.env.ARCMOD_PLAYWRIGHT_PORT ?? 9333);
const root = join(import.meta.dir, "..");
const app = join(root, "build", `${sessionIdentity(false, agent).appName}.app`);
const log = (message: string): void => { process.stderr.write(`playwright-arcmod: ${message}\n`); };

const run = (command: readonly string[]): void => {
  const result = Bun.spawnSync([...command], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (!result.success) throw new Error(`${command.join(" ")} failed:\n${(result.stderr.toString() || result.stdout.toString()).slice(-3000)}`);
};
// Our agent ArcMod is the one listening on the port, not some other program.
const ours = (): boolean => {
  try { verifyAgentEndpoint(agent, port); return true; } catch { return false; }
};
const answering = async (): Promise<boolean> => {
  try { return (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; }
};

if (!agentToolsEnabled()) {
  log("Agent browser tools are off in Settings → ArcMod, so Playwright has no browser.");
  process.exit(1);
}
if (!(await answering() && ours())) {
  if (await answering()) {
    log(`port ${port} belongs to another program; set ARCMOD_PLAYWRIGHT_PORT to a free one.`);
    process.exit(1);
  }
  if (!existsSync(app)) {
    log("building the agent ArcMod (once)…");
    run([process.execPath, "tools/build-mod.ts", "--agent", agent, "--engine", "release"]);
  }
  log("starting the agent ArcMod in the background…");
  run(["tools/run-mod.sh", "--agent", agent, "--background", "--cdp-port", String(port)]);
  const deadline = Date.now() + 60_000;
  while (!(await answering()) && Date.now() < deadline) await Bun.sleep(500);
  if (!(await answering() && ours())) {
    log(`the agent ArcMod didn't open port ${port} within a minute; see build/${sessionIdentity(false, agent).appName}-run.log`);
    process.exit(1);
  }
}

const mcp = Bun.spawn(["npx", "-y", "@playwright/mcp@latest", "--cdp-endpoint", `http://127.0.0.1:${port}`, ...process.argv.slice(2)], {
  stdin: "inherit", stdout: "inherit", stderr: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { mcp.kill(signal); });
process.exit(await mcp.exited);
