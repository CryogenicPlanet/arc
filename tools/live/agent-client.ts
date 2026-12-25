#!/usr/bin/env bun
// bun tools/live/agent-client.ts [--through <program>] [--log <file>] <DevToolsActivePort file>
// Connects to the browser as chrome-devtools-mcp does, for the live checks. Writes "open", then how many targets it saw,
// and "closed" when the connection ends. `--through` has another program do it, as an agent's app does.
// `--log`: writes to a file, for an agent that keeps the output of its tools to itself. Ends with stdin.
import { appendFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const through = args[0] === "--through" ? args[1] : undefined;
const log = args[0] === "--log" ? args[1] : undefined;
const say = (line: string): void => { if (log === undefined) console.log(line); else appendFileSync(log, `${line}\n`); };
const file = args.at(-1);
if (file === undefined) throw new Error("usage: agent-client.ts [--through <program>] [--log <file>] <DevToolsActivePort file>");
if (through !== undefined) {
  const child = Bun.spawn([through, import.meta.path, file], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  process.exit(await child.exited);
}
const [port, path] = readFileSync(file, "utf8").split("\n");
const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
socket.onopen = () => { say("open"); socket.send(JSON.stringify({ id: 1, method: "Target.getTargets" })); };
socket.onmessage = (message) => {
  const { result }: { result?: { targetInfos?: readonly unknown[] } } = JSON.parse(String(message.data));
  say(`targets ${result?.targetInfos?.length ?? 0}`);
};
socket.onclose = () => { say("closed"); process.exit(0); };
await Bun.stdin.text();
process.exit(0);
