// Stands in for tools/arcmod-pages.ts in tools/arcmod.test.ts, together with the stand-in browser of
// tools/playwright-fixture.ts: open and tabs talk to the browser, and the others only answer.
import { cpSync, existsSync } from "node:fs";
import { join } from "node:path";
import { done } from "./arcmod-text";
import type { Pages, PagesOptions } from "./arcmod-pages";
import { isRecord, type Client, type Json, type TabProxy } from "./tab-proxy";

export const createPages = ({ connect, folder, upload }: PagesOptions): Pages => {
  const waiting = new Map<unknown, (result: Json) => void>();
  const client: Client = { send: (message) => { waiting.get(message.id)?.(message); } };
  const state: { proxy?: TabProxy | undefined; next: number } = { next: 0 };
  const ask = (proxy: TabProxy, method: string, params: Json): Promise<Json> => new Promise((resolve) => {
    const id = state.next += 1;
    waiting.set(id, resolve);
    void proxy.fromClient(client, { id, method, params });
  });
  return {
    run: async (operation, stop) => {
      if (operation.name === "script") return done("x".repeat(Number(operation.code)));
      if (operation.name === "do") {
        const [step = ""] = operation.steps;
        if (step.startsWith("upload")) { const file = upload(step.slice(7)); return done(typeof file === "string" ? file : `copied to ${file.copy}`); }
        await new Promise((resolve) => { stop.addEventListener("abort", resolve); });
        await Bun.write(join(folder, "stopped"), step);
        return done("");
      }
      const proxy = await connect();
      if (typeof proxy === "string") return { outcome: "not connected", says: proxy };
      state.proxy = proxy;
      if (operation.name === "open") await ask(proxy, "Target.createTarget", { url: operation.url });
      const { result } = await ask(proxy, "Target.getTargets", {});
      return done("tabs:", isRecord(result) && Array.isArray(result.targetInfos) ? result.targetInfos.filter(isRecord).map((target) => String(target.targetId)).join(" ") : "");
    },
    lost: () => { state.proxy = undefined; },
    leave: async () => { await state.proxy?.leave(client); },
  };
};

// An agent for tests: a process called "claude", which starts commands from a shell like Claude Code does. `command` goes
// before the words of each one.
export interface TestAgent {
  readonly child: Bun.Subprocess<"pipe", "pipe", "inherit">;
  readonly run: (words: readonly string[], more?: { readonly command?: readonly string[]; readonly stopAfter?: number; readonly messages?: readonly Json[] }) => Promise<{ readonly code: number; readonly said: string }>;
}
export const startAgent = (folder: string, command: readonly string[], { cwd = folder, env = process.env, name = "claude" }: { readonly name?: "claude" | "codex"; readonly cwd?: string; readonly env?: Readonly<Record<string, string | undefined>> } = {}): TestAgent => {
  const program = join(folder, name);
  if (!existsSync(program)) cpSync(process.execPath, program);
  const child = Bun.spawn([program, import.meta.path], { cwd, stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { ...env, CODEX_THREAD_ID: "" } });
  const answers = new Map<unknown, (answer: { readonly code: number; readonly said: string }) => void>();
  const ids = { next: 0 };
  void (async () => {
    const parts: string[] = [];
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      const [first = "", ...rest] = chunk.split("\n");
      parts.push(first);
      for (const next of rest) {
        const answer: unknown = JSON.parse(parts.splice(0).join(""));
        if (isRecord(answer)) answers.get(answer.id)?.({ code: Number(answer.code), said: String(answer.said) });
        parts.push(next);
      }
    }
  })();
  return {
    child,
    run: (words, more = {}) => new Promise((resolve) => {
      const id = ids.next += 1;
      answers.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ id, command: [...command, ...words], ...more })}\n`);
      child.stdin.flush();
    }),
  };
};
if (import.meta.main) {
  for await (const line of console) {
    // One that's killed can leave an empty line.
    if (line === "") continue;
    const request: unknown = JSON.parse(line);
    if (!isRecord(request) || !Array.isArray(request.command)) continue;
    const command = request.command.map(String);
    void (async () => {
      // An MCP server, which an agent starts without a shell: each message goes in when the one before has its answer.
      if (Array.isArray(request.messages)) {
        const server = Bun.spawn(command, { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
        const parts: string[] = [];
        const messages = [...request.messages];
        const next = (): boolean => {
          if (messages.length === 0) return false;
          server.stdin.write(`${JSON.stringify(messages.shift())}\n`);
          server.stdin.flush();
          return true;
        };
        next();
        for await (const chunk of server.stdout.pipeThrough(new TextDecoderStream())) {
          parts.push(chunk);
          if (chunk.endsWith("\n") && !next()) break;
        }
        void server.stdin.end();
        process.stdout.write(`${JSON.stringify({ id: request.id, code: await server.exited, said: parts.join("") })}\n`);
        return;
      }
      const child = Bun.spawn(["/bin/zsh", "-fc", '"$@"; exit $?', "zsh", ...command], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      if (typeof request.stopAfter === "number") setTimeout(() => { Bun.spawnSync(["/usr/bin/pkill", "-P", String(child.pid)]); }, request.stopAfter);
      const [said, wrong, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      process.stdout.write(`${JSON.stringify({ id: request.id, code, said: said + wrong })}\n`);
    })();
  }
}
