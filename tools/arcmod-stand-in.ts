// Stands in for tools/arcmod-pages.ts in tools/arcmod.test.ts, together with the stand-in browser of
// tools/playwright-fixture.ts: open, tabs and close talk to the browser, and the others only answer. Nothing it waits for
// ever happens. What's about ArcMod itself goes to the real one, because it needs no page, and what runs in Bun can still
// fail in the program.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { done } from "./arcmod-text";
import { createEventLog, durationOf, follow, waitFor } from "./arcmod-watch";
import { createPages as createReal, type Pages, type PagesOptions } from "./arcmod-pages";
import { isRecord, type Client, type Json, type TabProxy } from "./tab-proxy";

const targetsIn = ({ result }: Json): readonly Json[] => isRecord(result) && Array.isArray(result.targetInfos) ? result.targetInfos.filter(isRecord) : [];

export const createPages = (options: PagesOptions): Pages => {
  const { connect, folder, upload, numbers } = options;
  const real = createReal(options, { injected: "", prepare: "", kit: "", keys: "{}", commands: "{}" });
  const waiting = new Map<unknown, (result: Json) => void>();
  const client: Client = { send: (message) => { waiting.get(message.id)?.(message); } };
  const state: { proxy?: TabProxy | undefined; next: number; tabs: number } = { next: 0, tabs: 0 };
  const ask = (proxy: TabProxy, method: string, params: Json): Promise<Json> => new Promise((resolve) => {
    const id = state.next += 1;
    waiting.set(id, resolve);
    void proxy.fromClient(client, { id, method, params });
  });
  const log = createEventLog(numbers);
  return {
    hasTabs: () => state.tabs > 0,
    run: async (operation, stop, send) => {
      if (operation.name === "action" || (operation.name === "wait" && operation.event !== undefined) || (operation.name === "events" && operation.all)) return await real.run(operation, stop, send);
      if (operation.name === "wait") {
        const ending = await waitFor({ url: () => "", shows: async () => false, isReady: async () => true, nextChange: () => new Promise(() => undefined), forget: () => undefined, onAddress: () => () => undefined, ended: new Promise(() => undefined) }, operation, durationOf(operation.for ?? "1m") ?? 0, stop);
        if (ending === "stopped") writeFileSync(join(folder, "stopped"), `wait ${operation.for ?? ""}`);
        return { outcome: "not yet", says: `${ending} after ${operation.for ?? ""}` };
      }
      if (operation.name === "events") {
        await follow(log, { tab: operation.tab, all: operation.all, since: operation.since, limit: operation.for === undefined ? undefined : durationOf(operation.for) }, stop, send);
        if (stop.aborted) writeFileSync(join(folder, "stopped"), "events");
        return done("");
      }
      if (operation.name === "script") return done("x".repeat(Number(operation.code)));
      if (operation.name === "do") {
        const [step = ""] = operation.steps;
        const [, count] = /^type a1 events (\d+)$/.exec(step) ?? [];
        for (let number = 0; number < Number(count ?? 0); number += 1) log.add({ event: "address", tabs: ["t1"], page: { url: `https://a.example/${"x".repeat(900)}` } });
        if (count !== undefined) return done("");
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
    lost: () => { state.proxy = undefined; state.tabs = 0; real.lost(); },
    leave: async () => { await state.proxy?.leave(client); },
  };
};
