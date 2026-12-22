// A small MCP client for tools/playwright-arcmod.ts, to use the tools the way Claude does. `withCode` adds
// browser_run_code_unsafe, which agents don't get, so that a check can use all of Playwright.
import { join } from "node:path";
import { isRecord } from "./harness";

const entry = join(import.meta.dir, "../playwright-arcmod.ts");
export interface PlaywrightSession {
  // Calls a tool and returns the text it answered, with "[image]" for a picture.
  readonly tool: (name: string, args?: Readonly<Record<string, unknown>>) => Promise<string>;
  // Runs a function with Playwright's page, and returns what it gave back or threw.
  readonly run: (code: string) => Promise<string>;
  readonly tools: readonly string[];
  readonly kill: () => void;
  readonly end: () => Promise<void>;
}

export const playwrightSession = async (folder: string, { withCode = true } = {}): Promise<PlaywrightSession> => {
  const child = Bun.spawn([process.execPath, "--config=/dev/null", "--no-env-file", entry, "--validation", ...(withCode ? ["--with-code"] : [])], { cwd: folder, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const answers = new Map<number, (message: Record<string, unknown>) => void>();
  const ids = { next: 0 };
  void (async () => {
    const parts: string[] = [];
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      const [first = "", ...rest] = chunk.split("\n");
      parts.push(first);
      for (const next of rest) {
        const message: unknown = JSON.parse(parts.splice(0).join("") || "null");
        if (isRecord(message) && typeof message.id === "number") answers.get(message.id)?.(message);
        parts.push(next);
      }
    }
  })();
  const send = (message: Readonly<Record<string, unknown>>): void => { child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`); child.stdin.flush(); };
  const ask = (method: string, params: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> => new Promise((resolve) => {
    const id = ids.next += 1;
    answers.set(id, resolve);
    setTimeout(() => { resolve({ error: { message: "no answer within 60 s" } }); }, 60_000);
    send({ id, method, params });
  });
  const tool: PlaywrightSession["tool"] = async (name, args = {}) => {
    const { result, error } = await ask("tools/call", { name, arguments: args });
    if (!isRecord(result) || !Array.isArray(result.content)) return `error: ${JSON.stringify(error)}`;
    return result.content.filter(isRecord).map((part) => typeof part.text === "string" ? part.text : `[${String(part.type)}]`).join("\n");
  };
  await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "live-test", version: "1" } });
  send({ method: "notifications/initialized" });
  const { result: offered } = await ask("tools/list", {});
  const tools = isRecord(offered) && Array.isArray(offered.tools) ? offered.tools.filter(isRecord).map((entry) => String(entry.name)) : [];
  return {
    tools,
    tool,
    run: async (code) => await tool("browser_run_code_unsafe", { code: `async (page) => { try { return await (${code})(page) } catch (error) { return "threw " + error.message } }` }),
    kill: () => { child.kill("SIGKILL"); },
    end: async () => { child.stdin.end(); await child.exited; },
  };
};
// The reference a snapshot gives an element, such as `button "go"`.
export const reference = (snapshot: string, element: string): string => new RegExp(`${element}.*?\\[ref=(\\w+)\\]`).exec(snapshot)?.[1] ?? "";
