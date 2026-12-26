// Stands in for tools/arcmod-pages.ts in tools/arcmod.test.ts, together with the stand-in browser of
// tools/playwright-fixture.ts: open, tabs and close talk to the browser, and the others only answer.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { done } from "./arcmod-text";
import type { Pages, PagesOptions } from "./arcmod-pages";
import { isRecord, type Client, type Json, type TabProxy } from "./tab-proxy";

const targetsIn = ({ result }: Json): readonly Json[] => isRecord(result) && Array.isArray(result.targetInfos) ? result.targetInfos.filter(isRecord) : [];

export const createPages = ({ connect, folder, upload }: PagesOptions): Pages => {
  const waiting = new Map<unknown, (result: Json) => void>();
  const client: Client = { send: (message) => { waiting.get(message.id)?.(message); } };
  const state: { proxy?: TabProxy | undefined; next: number; tabs: number } = { next: 0, tabs: 0 };
  const ask = (proxy: TabProxy, method: string, params: Json): Promise<Json> => new Promise((resolve) => {
    const id = state.next += 1;
    waiting.set(id, resolve);
    void proxy.fromClient(client, { id, method, params });
  });
  return {
    hasTabs: () => state.tabs > 0,
    run: async (operation, stop) => {
      if (operation.name === "script") return done("x".repeat(Number(operation.code)));
      if (operation.name === "do") {
        const [step = ""] = operation.steps;
        if (step.startsWith("upload")) { const file = upload(step.slice(7)); return done(typeof file === "string" ? file : `copied to ${file.copy}`); }
        await new Promise((resolve) => { stop.addEventListener("abort", resolve); });
        writeFileSync(join(folder, "stopped"), step);
        return done("");
      }
      const proxy = await connect();
      if (typeof proxy === "string") return { outcome: "not connected", says: proxy };
      state.proxy = proxy;
      if (operation.name === "open") await ask(proxy, "Target.createTarget", { url: operation.url });
      const closing = operation.name === "close" ? await ask(proxy, "Target.getTargets", {}) : {};
      for (const { targetId } of targetsIn(closing)) await ask(proxy, "Target.closeTarget", { targetId });
      const open = targetsIn(await ask(proxy, "Target.getTargets", {}));
      state.tabs = open.length;
      return done("tabs:", open.map((target) => String(target.targetId)).join(" "));
    },
    lost: () => { state.proxy = undefined; state.tabs = 0; },
    leave: async () => { await state.proxy?.leave(client); },
  };
};
