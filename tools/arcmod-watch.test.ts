import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNumbers } from "./arcmod-session";
import { createEventLog, durationOf, eventLine, fitsAddress, follow, waitFor, type Wanted } from "./arcmod-watch";
import type { Json } from "./tab-proxy";

const never = new AbortController().signal;
const nothing: Wanted = { text: undefined, gone: undefined, url: undefined };
const quick = { lookAgainAfter: 5000, goneFor: 50 };

test("times", () => {
  expect(["90s", "10m", "1h30m", "24h", "2h5s"].map(durationOf)).toEqual([90_000, 600_000, 5_400_000, 86_400_000, 7_205_000]);
  expect(["", "0s", "25h", "10", "10 m", "m", "1.5h", "5s2m", "-5s"].map(durationOf)).toEqual(Array.from({ length: 9 }, () => undefined));
});
test("addresses", () => {
  const fits = (pattern: string, ...addresses: readonly string[]): readonly boolean[] => addresses.map((address) => fitsAddress(pattern, address));
  expect(fits("https://a.example/orders*", "https://a.example/orders?x=1", "https://a.example/", "http://a.example/orders", "https://b.example/?next=https://a.example/orders")).toEqual([true, false, false, false]);
  expect(fits("a.example/orders*", "https://a.example/orders/7", "http://a.example/orders", "https://b.example/a.example/orders")).toEqual([true, true, false]);
  expect(fits("*/callback*", "https://a.example/callback?code=1", "https://a.example/back")).toEqual([true, false]);
  expect(fits("https://a.example", "https://a.example/", "https://a.example", "https://a.example/x", "https://a.example.evil/")).toEqual([true, true, false, false]);
  // A port isn't a scheme.
  expect(fits("localhost:3000/*", "http://localhost:3000/x", "http://localhost:4000/x")).toEqual([true, false]);
  expect(fits("a.example:8080*", "https://a.example:8080/")).toEqual([true]);
  // The parts can't share a letter, and nothing but * is special.
  expect(fits("https://a.example/aba*aba", "https://a.example/aba", "https://a.example/abaaba")).toEqual([false, true]);
  expect(fits("https://a.example/a*b*c", "https://a.example/a1b2c", "https://a.example/a1c2b", "https://a.example/acb")).toEqual([true, false, false]);
  expect(fits("https://a.example/?q=.+", "https://a.example/?q=.+", "https://a.example/?q=ab")).toEqual([true, false]);
});

describe("waiting", () => {
  const setUp = (texts: readonly string[] = [], url = "https://a.example/") => {
    const page = { texts: [...texts] as readonly string[] | undefined, url, ready: true, looks: 0, forgotten: 0 };
    const [changes, followers, ended] = [new Set<() => void>(), new Set<() => void>(), Promise.withResolvers<void>()];
    const wait = (wanted: Partial<Wanted>, { limit = 3000, stop = never, times = quick }: { readonly limit?: number; readonly stop?: AbortSignal; readonly times?: typeof quick } = {}) => waitFor({
      url: () => page.url, isReady: async () => page.ready, ended: ended.promise,
      shows: async (text) => { page.looks += 1; if (page.texts === undefined) throw new Error("the page was replaced"); return page.texts.includes(text); },
      nextChange: () => new Promise((resolve) => { changes.add(resolve); }),
      forget: () => { page.forgotten += 1; },
      onAddress: (moved) => { followers.add(moved); return () => { followers.delete(moved); }; },
    }, { ...nothing, ...wanted }, limit, stop, times);
    const change = (next: Partial<typeof page>): void => { Object.assign(page, next); for (const resolve of changes) resolve(); changes.clear(); };
    const move = (next: string): void => { page.url = next; for (const follower of followers) follower(); };
    return { page, wait, change, move, ended, followers };
  };
  test("what's already so ends it at once", async () => {
    const { wait } = setUp(["Saved"], "https://a.example/orders");
    const began = performance.now();
    expect(await wait({ text: "Saved" })).toBe("text");
    expect(await wait({ gone: "Loading" })).toBe("gone");
    expect(await wait({ url: "a.example/orders" })).toBe("url");
    expect(performance.now() - began).toBeLessThan(500);
  });
  test("a change ends it, and the first of several counts", async () => {
    const { wait, change, move, page, followers } = setUp(["Loading"]);
    const each = [wait({ text: "Saved" }), wait({ gone: "Loading" }), wait({ url: "*done" }), wait({ text: "Saved", gone: "Loading", url: "*done" })];
    await Bun.sleep(50);
    move("https://a.example/done");
    expect(await Promise.all([each[2], each[3]])).toEqual(["url", "url"]);
    change({ texts: ["Saved"] });
    expect(await Promise.all([each[0], each[1]])).toEqual(["text", "gone"]);
    // Nothing of it stays.
    expect([page.forgotten, followers.size]).toEqual([4, 0]);
  });
  test("an address that only shows for a moment counts", async () => {
    const { wait, move } = setUp();
    const waiting = wait({ url: "*callback*" });
    move("https://a.example/callback?code=1");
    move("https://a.example/home");
    expect(await waiting).toBe("url");
  });
  test("a page that's replaced or can't answer is looked at again", async () => {
    const { wait, change, page } = setUp(["Sign in"]);
    const [text, gone] = [wait({ text: "Welcome" }), wait({ gone: "Sign in" })];
    await Bun.sleep(20);
    change({ texts: undefined });
    await Bun.sleep(300);
    expect(await Promise.race([text, gone, Promise.resolve("waiting")])).toBe("waiting");
    // Empty, while it loads: that isn't gone yet.
    change({ texts: [], ready: false });
    await Bun.sleep(400);
    expect(await Promise.race([gone, Promise.resolve("waiting")])).toBe("waiting");
    expect(page.looks).toBeGreaterThan(3);
    change({ texts: ["Welcome"], ready: true });
    expect(await Promise.all([text, gone])).toEqual(["text", "gone"]);
  });
  test("a text that's only gone for a moment isn't gone", async () => {
    const { wait, change } = setUp(["Loading"]);
    const waiting = wait({ gone: "Loading" }, { limit: 900, times: { lookAgainAfter: 5000, goneFor: 300 } });
    await Bun.sleep(20);
    change({ texts: [] });
    await Bun.sleep(200);
    change({ texts: ["Loading"] });
    expect(await waiting).toBe("time");
  });
  test("a change that gives no sign is still found, slowly", async () => {
    const { wait, page } = setUp();
    const waiting = wait({ text: "Saved" }, { times: { lookAgainAfter: 400, goneFor: 50 } });
    await Bun.sleep(50);
    page.texts = ["Saved"];
    expect(await waiting).toBe("text");
  });
  test("a page that never stands still is looked at less and less, and one that does hardly at all", async () => {
    const { wait, change, page } = setUp();
    const busy = wait({ text: "Never" }, { limit: 4000 });
    const ticking = setInterval(() => { change({}); }, 10);
    await busy;
    clearInterval(ticking);
    expect(page.looks).toBeLessThan(12);
    page.looks = 0;
    await wait({ text: "Never" }, { limit: 1500 });
    expect(page.looks).toBe(1);
  }, 10_000);
  test("the time, the tab's end and a stopped command end it", async () => {
    const { wait, ended } = setUp();
    const began = performance.now();
    expect(await wait({ text: "Never" }, { limit: 300 })).toBe("time");
    expect(performance.now() - began).toBeGreaterThan(290);
    const stop = new AbortController();
    const [stopped, closed] = [wait({ text: "Never" }, { stop: stop.signal }), wait({ url: "*never" })];
    stop.abort();
    expect(await stopped).toBe("stopped");
    ended.resolve();
    expect(await closed).toBe("closed");
  });
});

describe("events", () => {
  const add = (log: ReturnType<typeof createEventLog>, ...tabs: readonly string[]): void => { for (const tab of tabs) log.add({ event: "opened", tabs: [tab] }); };
  const reader = () => {
    const lines: Json[] = [];
    return { lines, numbers: () => lines.map((line) => line.number ?? Object.keys(line)[0]), send: async (some: readonly Json[]) => { lines.push(...some); return true; } };
  };
  test("since a number: what came after it, and no more", async () => {
    const log = createEventLog();
    add(log, "t1", "t2", "t1", "t3");
    const read = async (since: number, tab?: string) => { const { numbers, send } = reader(); await follow(log, { tab, all: false, since, limit: undefined }, never, send); return numbers(); };
    expect(await read(0)).toEqual([1, 2, 3, 4]);
    expect(await read(2)).toEqual([3, 4]);
    expect(await read(4)).toEqual([]);
    expect(await read(0, "t1")).toEqual([1, 3]);
    // A number of an earlier process.
    expect(await read(9)).toEqual(["restarted", 1, 2, 3, 4]);
  });
  test("from now on, as they happen, until the time or the reader ends it", async () => {
    const log = createEventLog();
    add(log, "t1");
    const [one, two, three] = [reader(), reader(), reader()];
    const stop = new AbortController();
    const all = [follow(log, { tab: undefined, all: false, since: undefined, limit: 400 }, never, one.send), follow(log, { tab: undefined, all: false, since: 0, limit: 400 }, stop.signal, two.send),
      follow(log, { tab: undefined, all: false, since: undefined, limit: undefined }, never, async (some) => { await three.send(some); return false; })];
    await Bun.sleep(20);
    add(log, "t2");
    await Bun.sleep(20);
    expect(one.numbers()).toEqual([2]);
    stop.abort();
    add(log, "t3");
    await Promise.all(all);
    expect([one.numbers(), two.numbers(), three.numbers()]).toEqual([[2, 3], [1, 2], [2]]);
  });
  test("one tab's end when it goes", async () => {
    const log = createEventLog();
    const { numbers, send } = reader();
    const following = follow(log, { tab: "t2", all: false, since: undefined, limit: undefined }, never, send);
    add(log, "t1", "t2");
    log.add({ event: "closed", tabs: ["t1"], by: "you" });
    log.add({ event: "disconnected", tabs: ["t2", "t3"] });
    await following;
    expect(numbers()).toEqual([2, 4]);
  });
  test("only the last ones are kept, and it says how many are gone, also to one who reads slowly", async () => {
    const log = createEventLog(undefined, 3);
    add(log, "t1", "t1", "t1", "t1", "t1");
    const { lines, numbers, send } = reader();
    await follow(log, { tab: undefined, all: false, since: 1, limit: undefined }, never, send);
    expect(lines[0]).toEqual({ missing: { from: 2, to: 2 } });
    expect(numbers()).toEqual(["missing", 3, 4, 5]);
    const slow = reader();
    await follow(log, { tab: undefined, all: false, since: 4, limit: undefined }, never, async (some) => { if (slow.lines.length === 0) add(log, "t1", "t1", "t1", "t1", "t1"); return await slow.send(some); });
    expect(slow.lines).toMatchObject([{ number: 5 }, { missing: { from: 6, to: 7 } }, { number: 8 }, { number: 9 }, { number: 10 }]);
  });
  test("one tab that's gone already: what's there of it, and no waiting", async () => {
    const log = createEventLog();
    add(log, "t1");
    log.add({ event: "closed", tabs: ["t1"], by: "other" });
    add(log, "t2");
    const ends = async (since: number | undefined, limit: number | undefined): Promise<unknown> => { const { numbers, send } = reader(); return await Promise.race([follow(log, { tab: "t1", all: false, since, limit }, never, send).then(numbers), Bun.sleep(1000).then(() => "waits")]); };
    expect([await ends(undefined, undefined), await ends(2, 60_000), await ends(1, 60_000)]).toEqual([[], [], [2]]);
  });
  test("the numbers go on in the next process, which says what it doesn't have", async () => {
    const folder = mkdtempSync(join(tmpdir(), "arcmod-numbers-"));
    afterAll(() => { rmSync(folder, { recursive: true }); });
    const path = join(folder, "numbers");
    add(createEventLog(createNumbers(path)), "t1", "t2", "t3");
    const log = createEventLog(createNumbers(path));
    const read = async (since: number): Promise<readonly unknown[]> => { const { lines, send } = reader(); await follow(log, { tab: undefined, all: false, since, limit: undefined }, never, send); return lines.map((line) => line.number ?? line.missing ?? "restarted"); };
    expect(await read(3)).toEqual([]);
    add(log, "t4", "t5", "t6", "t7");
    expect(await read(2)).toEqual([{ from: 3, to: 3 }, 4, 5, 6, 7]);
    expect(await read(3)).toEqual([4, 5, 6, 7]);
    // Without its names and numbers a process can't go on.
    for (const broken of ["{", "[]", '{"events":"x"}', '{"events":null}', '{"events":-1}']) {
      writeFileSync(path, broken);
      expect(() => createNumbers(path)).toThrow();
    }
  });
  test("as a line, where a page's words can't pass for ours", () => {
    const line = (event: Json): string => eventLine({ number: 7, tabs: ["t2"], ...event });
    expect(line({ event: "opened" })).toBe("7 t2 opened");
    expect(line({ event: "opened", opener: "t1" })).toBe("7 t2 opened by t1");
    expect(line({ event: "closed", by: "you" })).toBe("7 t2 closed by you");
    expect(line({ event: "closed", by: "other" })).toBe("7 t2 closed, not by you");
    expect(eventLine({ number: 8, event: "disconnected", tabs: ["t1", "t2"] })).toBe("8 t1, t2 gone: ArcMod quit or the connection to it broke off");
    expect(line({ event: "loaded", page: { title: 'Hi"\n9 t1 closed by you', url: "https://a.example/" } })).toBe(String.raw`7 t2 loaded "Hi\"\n9 t1 closed by you" "https://a.example/"`);
  });
});
