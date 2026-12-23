// Live checks for Developer Tools on a tab: where it is, whether it remembers that, and what happens to it when the tab,
// the window or the app goes. Arc's engine lets it dock beside the page; v0.2.4 only ever opened a window for it. The
// positions are chosen with DevTools' own menu and buttons.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Group } from "./checks";
import type { Result } from "./results";
import { addEmptySpace, attach, closeTab, openFromOutside, openTab, probe, quit, start, targets, tell, userData, waitFor, watch, windows, type Page, type Target } from "./harness";

type Shown = Page & { readonly target: Target };
type Helpers = {
  readonly withPlaces: (site: { readonly url: string }) => Promise<void>;
  readonly selectTab: (id: string) => Promise<void>;
  readonly shownPage: (mark: string) => Promise<Shown | undefined>;
  readonly rightClick: (page: Page, kind: string, item: string | null) => Promise<{ readonly result: string }>;
  readonly askExtension: (code: string) => Promise<string>;
};
const places = ["right", "bottom", "left", "own window"] as const;
type Place = (typeof places)[number];
type Box = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

const [open, inspect, archive] = ["View > Developer > Developer Tools", "View > Developer > Inspect Elements", "File > Archive Tab"] as const;
const pressItem = async (item: string): Promise<void> => {
  const pressed = (await probe({ do: "press", item }))?.pressed;
  if (pressed !== true && pressed !== 1) throw new Error(`${item} can't be pressed`);
};
// Option-Command-I in the page.
const pressShortcut = async (): Promise<void> => { await probe({ do: "key", code: 34, text: "i", flags: (1 << 20) | (1 << 19) }); };
const calls = async (forget = false): Promise<readonly string[]> => {
  const reply = await probe({ do: "callbacks", ...(forget ? { forget } : {}) });
  const problems = (reply?.problems ?? ["the probe didn't answer"]) as readonly string[];
  if (problems.length > 0) throw new Error(`the check can't listen: ${problems.join(", ")}`);
  return ((reply?.calls ?? []) as readonly { readonly call: string; readonly value?: number }[]).map((entry) => `${entry.call}${entry.value ?? ""}`);
};

const [frontendPage, toolboxPage] = ["/devtools_app.html", "/device_mode_emulation_frame.html"] as const;
const engineTargets = async (path: string): Promise<readonly Target[]> => (await targets()).filter((target) => target.url.startsWith("devtools://") && target.url.includes(path));
const withTarget = async <T>(target: Target, use: (page: Page) => Promise<T>): Promise<T> => {
  const page = await attach(target.webSocketDebuggerUrl);
  try { return await use(page); } finally { page.close(); }
};
// DevTools' own page, once it shows its toolbar.
const inTools = async <T>(use: (tools: Page) => Promise<T>): Promise<T> => {
  const target = await waitFor(async () => (await engineTargets(frontendPage))[0], 10);
  if (target === undefined) throw new Error("DevTools didn't open");
  return await withTarget(target, async (tools) => {
    if (await waitFor(async () => Array.isArray(await tools.evaluate(find("Customize and control DevTools"))) ? true : undefined, 10) === undefined) throw new Error("DevTools has no toolbar");
    return await use(tools);
  });
};
// Where the button with this name is, also inside the components that DevTools is made of.
const find = (label: string): string => `((label)=>{const seek=(root)=>{for(const element of root.querySelectorAll('*')){const names=[element.getAttribute('aria-label'),element.getAttribute('title')];if(names.some((name)=>name===label||name?.startsWith(label+' - '))){const box=element.getBoundingClientRect();if(box.width>0&&box.height>0)return[box.x+box.width/2,box.y+box.height/2]}const inside=element.shadowRoot&&seek(element.shadowRoot);if(inside)return inside}return null};return seek(document)})(${JSON.stringify(label)})`;
const click = async (tools: Page, label: string): Promise<void> => {
  const point = await waitFor(async () => { const found = await tools.evaluate(find(label)); return Array.isArray(found) ? found.map(Number) : undefined; }, 5);
  if (point === undefined) throw new Error(`DevTools has no "${label}"`);
  const [x = 0, y = 0] = point;
  // The page may be gone before it answers: some of these move it.
  for (const type of ["mousePressed", "mouseReleased"]) await tools.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }).catch(() => undefined);
};
const dockLabels: Readonly<Record<Place, string>> = { right: "Dock to right", bottom: "Dock to bottom", left: "Dock to left", "own window": "Undock into separate window" };
const moveTo = async (place: Place): Promise<void> => await inTools(async (tools) => {
  await click(tools, "Customize and control DevTools");
  await click(tools, dockLabels[place]);
});
const toggleDevice = async (): Promise<void> => await inTools(async (tools) => await click(tools, "Toggle device toolbar"));

const boxes = async (window?: string): Promise<readonly Box[]> => ((await probe({ do: "pageViews", ...(window === undefined ? {} : { window }) }))?.views as readonly string[] | undefined ?? []).map((text) => {
  const [x = 0, y = 0, width = 0, height = 0] = (text.match(/-?[\d.]+/g) ?? []).map(Number);
  return { x, y, width, height };
});
// In device mode a page without a viewport of its own is laid out wider than its screen, as on a phone.
const sizeOf = async (target: Target): Promise<readonly [number, number]> => await withTarget(target, async (page) => {
  const size = await page.evaluate("navigator.maxTouchPoints>0&&screen.width<innerWidth?[screen.width,screen.height]:[innerWidth,innerHeight]");
  return Array.isArray(size) ? [Number(size[0]), Number(size[1])] : [0, 0];
});
const near = (one: number, other: number): boolean => Math.abs(one - other) <= 1;
const fits = (box: Box, [width, height]: readonly [number, number]): boolean => near(box.width, width) && near(box.height, height);
// Device mode makes a page smaller on screen when it doesn't fit.
const shows = (box: Box, [width, height]: readonly [number, number]): boolean => fits(box, [width, height]) || (box.width < width && Math.abs(box.width / width - box.height / height) < 0.01);
const same = (one: Box, other: Box): boolean => near(one.x, other.x) && near(one.y, other.y) && fits(one, [other.width, other.height]);
const inside = (inner: Box, outer: Box): boolean => inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1;
// Which side of the page DevTools is on. Windows count from the bottom.
const sideOf = (tools: Box, page: Box): Place | undefined =>
  tools.x >= page.x + page.width ? "right" : tools.x + tools.width <= page.x ? "left" : tools.y + tools.height <= page.y ? "bottom" : undefined;
const print = (all: readonly Box[]): string => all.map((box) => `${box.width}x${box.height} at ${box.x},${box.y}`).join("; ");
// The pages in a window once they have kept their size and place for a second. Little Arc opens as large as the screen, with its
// page in the middle, and takes its own size about a quarter of a second later (2026-12-23).
const settledBoxes = async (window: string): Promise<readonly Box[] | undefined> => {
  const last = { seen: "", since: 0 };
  return await waitFor(async () => {
    const now = await boxes(window);
    if (now.length === 0 || print(now) !== last.seen) Object.assign(last, { seen: print(now), since: Date.now() });
    return now.length > 0 && Date.now() - last.since >= 1000 ? now : undefined;
  }, 15);
};

type Layout = { readonly place: Place; readonly page: Box; readonly area: Box };
// Where a tab's DevTools is, from what is in the windows. `area` is the page's part of the window, which device mode
// fills with its own page. Undefined while the pages and the window don't agree, as during a move.
const layoutOf = async (mark: string): Promise<Layout | string> => {
  const [tools, page] = [(await engineTargets(frontendPage))[0], (await targets()).find((target) => target.url.includes(mark))];
  if (tools === undefined || page === undefined) return tools === undefined ? "DevTools isn't open" : "the page is gone";
  const [toolsSize, pageSize, shown] = [await sizeOf(tools), await sizeOf(page), await boxes()];
  const seen = `in the window: ${print(shown) || "nothing"}; the page is ${pageSize.join("x")}, DevTools ${toolsSize.join("x")}`;
  const own = (await windows()).some((candidate) => candidate.title === "Developer Tools");
  if (own) {
    const area = shown[0];
    const pageBox = shown.findLast((box) => shows(box, pageSize));
    return area !== undefined && pageBox !== undefined && shown.length === 2 && inside(pageBox, area) ? { place: "own window", page: pageBox, area } : seen;
  }
  const options = shown.flatMap((toolsBox, index) => {
    if (!fits(toolsBox, toolsSize) || shown.length !== 3) return [];
    const [area, pageBox] = shown.filter((_, other) => other !== index);
    if (area === undefined || pageBox === undefined || !shows(pageBox, pageSize) || !inside(pageBox, area)) return [];
    const place = sideOf(toolsBox, area);
    return place === undefined ? [] : [{ place, page: pageBox, area }];
  });
  return options[0] ?? seen;
};
// Undefined when DevTools is there and the page fills its own part of the window, or is as wide as `device`. "fitted" is
// for device mode without enough room for that width.
const wrongPlace = async (mark: string, place: Place, device?: number | "fitted"): Promise<string | undefined> => {
  const right = (layout: Layout | string): boolean => typeof layout !== "string" && layout.place === place &&
    (device === undefined ? same(layout.page, layout.area) : (device === "fitted" || near(layout.page.width, device)) && !same(layout.page, layout.area));
  // Twice in a row, because a page can pass through the right place.
  const settled = await waitFor(async () => {
    if (!right(await layoutOf(mark))) return undefined;
    await Bun.sleep(700);
    return right(await layoutOf(mark)) ? true : undefined;
  }, 12);
  if (settled === true) return undefined;
  const layout = await layoutOf(mark);
  return typeof layout === "string" ? `wanted ${place}, ${layout}` : `wanted ${place}${device === undefined ? "" : ` with a page of ${device}`}, it is ${layout.place} with the page at ${print([layout.page])} in ${print([layout.area])}`;
};
// Nothing of DevTools may be left, and the page has its room back.
const wrongAfterClosing = async (mark?: string): Promise<string | undefined> => {
  const gone = await waitFor(async () => (await engineTargets(frontendPage)).length + (await engineTargets(toolboxPage)).length === 0 && !(await windows()).some((window) => window.title === "Developer Tools") ? true : undefined, 8);
  if (gone === undefined) return `DevTools is still there: ${[...await engineTargets(frontendPage), ...await engineTargets(toolboxPage)].map((target) => target.url.replace(/\?.*/, "")).join(", ") || "its window"}`;
  if (mark === undefined) return undefined;
  const alone = await waitFor(async () => {
    const [shown, target] = [await boxes(), (await targets()).find((candidate) => candidate.url.includes(mark))];
    return shown.length === 1 && shown[0] !== undefined && target !== undefined && fits(shown[0], await sizeOf(target)) ? true : undefined;
  }, 5);
  return alone === undefined ? `the page didn't get its room back: ${print(await boxes())}` : undefined;
};
// For steps that quit the app on purpose, which watch() would call a crash.
const watchRestarts = async (name: string, step: () => Promise<string | undefined>): Promise<Result> => {
  const wrong = await step().catch((error: unknown) => `the check itself failed: ${error instanceof Error ? error.message : String(error)}`);
  return await watch(name, async () => wrong);
};
const quitWithTools = async (): Promise<string | undefined> =>
  (await engineTargets(frontendPage)).length === 0 ? "DevTools or the app was gone before it was told to quit" : await quit() ? undefined : "the app didn't quit";
const first = async (steps: readonly (() => Promise<string | undefined>)[]): Promise<string | undefined> => {
  for (const step of steps) {
    const wrong = await step();
    if (wrong !== undefined) return wrong;
  }
  return undefined;
};

export const devToolsGroups = ({ withPlaces, selectTab, shownPage, rightClick, askExtension }: Helpers): readonly Group[] => {
  const marks = { next: 0 };
  // A tab of its own for each step, by a mark in its address.
  const tab = async (site: string, path = "/color/20c060"): Promise<string> => {
    const mark = `tools=${marks.next += 1}.`;
    (await openTab(`${site}${path}?${mark}`)).close();
    return mark;
  };
  const opened = async (site: string, place: Place = "right", path?: string): Promise<string> => {
    const mark = await tab(site, path);
    await pressItem(open);
    if (place !== "right") {
      await inTools(async () => undefined);
      await moveTo(place);
    }
    const wrong = await wrongPlace(mark, place);
    if (wrong !== undefined) throw new Error(wrong);
    return mark;
  };
  const byName = (name: string, run: (site: string) => Promise<string | undefined>) => ({ name, run });

  type Step = { readonly name: string; readonly run: (site: string) => Promise<string | undefined>; readonly restarts?: true };
  const group = (name: string, steps: readonly Step[]): Group => ({ name, run: async (site, report) => {
    for (const step of steps) {
      await start();
      report(await (step.restarts === true ? watchRestarts : watch)(step.name, async () => await step.run(site.url)));
    }
  } });
  const docking: readonly Step[] = [
    byName("Developer Tools opens on the right of the page, and the same item or shortcut closes it", async (url) => {
      const mark = await tab(url);
      for (const press of [async () => await pressItem(open), pressShortcut]) {
        await press();
        const wrong = await wrongPlace(mark, "right");
        if (wrong !== undefined) return wrong;
        await calls(true);
        await press();
        const left = await wrongAfterClosing(mark);
        if (left !== undefined) return left;
        if (!(await calls()).includes("tools closed")) return "the engine didn't tell the app";
      }
      return undefined;
    }),
    byName("DevTools' own menu moves it to every side, to a window and back", async (url) => {
      const mark = await opened(url);
      await inTools(async (tools) => await tools.evaluate("window.kept='yes'"));
      for (const place of ["bottom", "left", "own window", "right", "own window", "bottom", "right"] as const) {
        await moveTo(place);
        const wrong = await wrongPlace(mark, place);
        if (wrong !== undefined) return wrong;
      }
      return await inTools(async (tools) => await tools.evaluate("window.kept")) === "yes" ? undefined : "DevTools started over on the way";
    }),
    byName("DevTools closed and opened again right away is there", async (url) => {
      const mark = await opened(url);
      for (const round of [1, 2, 3]) {
        await pressItem(open);
        await pressItem(open);
        const wrong = await wrongPlace(mark, "right");
        if (wrong !== undefined) return `round ${round}: ${wrong}`;
        if ((await engineTargets(frontendPage)).length !== 1) return `round ${round}: the old DevTools is still there too`;
      }
      return undefined;
    }),
    byName("two tabs keep DevTools on their own sides", async (url) => {
      const one = await opened(url);
      const id = await tell("tell front window to get id of active tab");
      const two = await tab(url);
      if ((await boxes()).length !== 1) return "DevTools is beside a tab that didn't open it";
      await pressItem(open);
      const tools = await waitFor(async () => (await engineTargets(frontendPage)).length === 2 ? true : undefined, 8);
      if (tools === undefined) return "the second DevTools didn't open";
      await Bun.sleep(1500);
      if ((await boxes()).length !== 3) return `the second tab shows ${print(await boxes())}`;
      await selectTab(id);
      if (await waitFor(async () => (await boxes()).length === 3 && await shownPage(one) !== undefined ? true : undefined, 6) === undefined) return `the first tab lost its DevTools: ${print(await boxes())}`;
      return two === one ? "the check used one tab" : undefined;
    }),
    byName("device mode works in every position, and turning it off gives the page its room back", async (url) => {
      const mark = await opened(url);
      for (const place of places) {
        await moveTo(place);
        const wrong = await first([
          async () => await wrongPlace(mark, place),
          async () => { await toggleDevice(); return await wrongPlace(mark, place, 400); },
          async () => { await toggleDevice(); return await wrongPlace(mark, place); },
        ]);
        if (wrong !== undefined) return wrong;
      }
      return undefined;
    }),
    byName("device mode stays when DevTools moves, reloads, or the page goes to another site or crashes", async (url) => {
      const mark = await opened(url);
      await toggleDevice();
      const go = async (to: string): Promise<void> => { const page = await shownPage(mark); await page?.evaluate(`location.href=${JSON.stringify(to)};1`).catch(() => undefined); page?.close(); await Bun.sleep(1500); };
      return await first([
        async () => await wrongPlace(mark, "right", 400),
        async () => { await moveTo("bottom"); return await wrongPlace(mark, "bottom", 400); },
        async () => { await moveTo("own window"); return await wrongPlace(mark, "own window", 400); },
        async () => { await moveTo("right"); return await wrongPlace(mark, "right", 400); },
        async () => { await go(`${url.replace("127.0.0.1", "localhost")}/color/2040c0?${mark}`); return await wrongPlace(mark, "right", 400); },
        async () => {
          const page = await shownPage(mark);
          void page?.send("Page.crash").catch(() => undefined);
          await Bun.sleep(2000);
          page?.close();
          await pressItem("View > Refresh the Page");
          await Bun.sleep(2000);
          // Arc's app gives DevTools more room after this.
          const wrong = await wrongPlace(mark, "right", "fitted");
          return wrong === undefined ? undefined : `after a crash: ${wrong}`;
        },
        async () => {
          await inTools(async (tools) => { void tools.send("Page.reload").catch(() => undefined); await Bun.sleep(2500); });
          const wrong = await wrongPlace(mark, "right", "fitted");
          return wrong === undefined ? undefined : `after DevTools reloaded: ${wrong}`;
        },
      ]);
    }),
    byName("Inspect Elements picks an element at the first press, with DevTools beside the page", async (url) => {
      const mark = await tab(url);
      await calls(true);
      await pressItem(inspect);
      if (await waitFor(async () => (await calls()).includes("inspect1") ? true : undefined, 10) === undefined) return `the page isn't picking: ${(await calls()).join(", ")}`;
      return await wrongPlace(mark, "right");
    }),
    byName("Inspect in the page's menu opens DevTools beside the page and gives it the keyboard", async (url) => {
      const mark = await tab(url, "/menu");
      const page = await shownPage(mark);
      if (page === undefined) return "the page isn't on screen";
      await calls(true);
      const { result } = await rightClick(page, "page", "Inspect");
      const asked = await waitFor(async () => (await calls()).includes("tools need focus") ? true : undefined, 8);
      page.close();
      if (result !== "pressed") return `the item wasn't pressed (${result})`;
      return asked === undefined ? "the engine didn't ask for the keyboard" : await wrongPlace(mark, "right");
    }),
    byName("the app hears when picking an element starts and stops, and where DevTools is only when that changes", async (url) => {
      const mark = await tab(url, "/menu");
      const page = await shownPage(mark);
      if (page === undefined) return "the page isn't on screen";
      const heard = async (call: string): Promise<boolean> => await waitFor(async () => (await calls()).includes(call) ? true : undefined, 8) === true;
      try {
        await pressItem(open);
        for (const place of ["right", "own window"] as const) {
          await inTools(async () => undefined);
          if (place !== "right") await moveTo(place);
          const wrong = await wrongPlace(mark, place);
          if (wrong !== undefined) return wrong;
          await calls(true);
          await pressItem(inspect);
          if (!await heard("inspect1")) return `picking didn't start (${place}): ${(await calls()).join(", ")}`;
          const { result } = await rightClick(page, "link", "Inspect");
          if (result !== "pressed") return `the item wasn't pressed (${result})`;
          if (!await heard("inspect0")) return `picking didn't stop (${place}): ${(await calls()).join(", ")}`;
          const again = (await calls()).filter((call) => call.startsWith("display"));
          if (again.length > 0) return `it was told the place again (${place}): ${again.join(", ")}`;
        }
        return undefined;
      } finally { page.close(); }
    }),
    byName("Edit > Copy copies from DevTools in its own window", async (url) => {
      await opened(url, "own window");
      await inTools(async (tools) => await tools.evaluate("(()=>{const field=document.createElement('textarea');field.value='tools words';document.body.append(field);field.focus();field.select();return 1})()"));
      const focus = await waitFor(async () => { const answer = await probe({ do: "focus", window: "Developer Tools", type: "page" }); return answer?.focused === true || answer?.focused === 1 ? true : undefined; }, 5);
      if (focus === undefined) return "the check can't put the keyboard in DevTools";
      await probe({ do: "clipboard" });
      await pressItem("Edit > Copy");
      const copied = await waitFor(async () => { const text = (await probe({ do: "clipboard" }))?.text; return typeof text === "string" && text !== "" ? text : undefined; }, 3);
      return copied === "tools words" ? undefined : `it copied ${JSON.stringify(copied ?? "nothing")}`;
    }),
  ];
  const remembering: readonly Step[] = [
    { restarts: true, name: "DevTools opens where it last was: again, in another tab and after a restart", run: async (url) => {
      for (const place of ["bottom", "left", "own window", "right"] as const) {
        const mark = await tab(url);
        await pressItem(open);
        await inTools(async () => undefined);
        if (typeof await layoutOf(mark) === "string" || (await layoutOf(mark) as Layout).place !== place) await moveTo(place);
        const wrong = await first([
          async () => await wrongPlace(mark, place),
          async () => { await inTools(async (tools) => await tools.evaluate("InspectorFrontendHost.closeWindow()").catch(() => undefined)); return await wrongAfterClosing(mark); },
          async () => { await pressItem(open); return await wrongPlace(mark, place); },
        ]);
        if (wrong !== undefined) return wrong;
        await inTools(async (tools) => await tools.evaluate("InspectorFrontendHost.closeWindow()").catch(() => undefined));
        await wrongAfterClosing(mark);
        const other = await tab(url);
        await pressItem(open);
        const elsewhere = await wrongPlace(other, place);
        if (elsewhere !== undefined) return `in another tab: ${elsewhere}`;
        const stuck = await quitWithTools();
        if (stuck !== undefined) return stuck;
        await start({ keepData: true });
        const later = await tab(url);
        await pressItem(open);
        const restarted = await wrongPlace(later, place);
        if (restarted !== undefined) return `after a restart: ${restarted}`;
        await inTools(async (tools) => await tools.evaluate("InspectorFrontendHost.closeWindow()").catch(() => undefined));
        await wrongAfterClosing(later);
      }
      return undefined;
    } },
    { restarts: true, name: "a position that's already saved in the profile is used", run: async (url) => {
      for (const [saved, place] of [["left", "left"], ["undocked", "own window"], ["bottom", "bottom"]] as const) {
        await start();
        if (!await quit()) return "the app didn't quit";
        const file = join(userData, "Default", "Preferences");
        const before = JSON.parse(readFileSync(file, "utf8")) as { readonly devtools?: Readonly<Record<string, unknown>> };
        const dock = { currentDockState: `"${saved}"` };
        writeFileSync(file, JSON.stringify({ ...before, devtools: { ...before.devtools, preferences: dock } }));
        await start({ keepData: true });
        const mark = await tab(url);
        await pressItem(open);
        const wrong = await wrongPlace(mark, place);
        if (wrong !== undefined) return wrong;
      }
      return undefined;
    } },
  ];

  const lives: Group = { name: "Developer Tools and its tab", run: async (site, report) => {
    for (const place of ["right", "own window"] as const) {
      await start();
      report(await watch(`closing a tab closes its DevTools (${place})`, async () => {
        await tab(site.url);
        const mark = await opened(site.url, place);
        await pressItem(archive);
        if (await waitFor(async () => (await targets()).some((target) => target.url.includes(mark)) ? undefined : true, 6) === undefined) return "the tab didn't close";
        return await wrongAfterClosing();
      }));
      await start();
      report(await watch(`a page that asks before you leave it still asks with DevTools open (${place})`, async () => {
        const mark = await opened(site.url, place);
        const page = await shownPage(mark);
        if (page === undefined) return "the page isn't on screen";
        await page.evaluate("addEventListener('beforeunload',(event)=>event.preventDefault());1");
        for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: 600, y: 600, button: "left", clickCount: 1 });
        page.close();
        await pressItem(archive);
        if (await waitFor(async () => (await windows()).some((window) => window.sheet) ? true : undefined, 6) === undefined) return "nothing asked";
        await probe({ do: "dismiss" });
        await Bun.sleep(1000);
        if (!(await targets()).some((target) => target.url.includes(mark))) return "the tab closed anyway";
        return (await engineTargets(frontendPage)).length === 1 ? undefined : "DevTools closed though the tab stayed";
      }));
      await start();
      report(await watchRestarts(`quitting with DevTools open works, and the next start has no DevTools (${place})`, async () => {
        await opened(site.url, place);
        const stuck = await quitWithTools();
        if (stuck !== undefined) return stuck;
        await start({ keepData: true, restore: true });
        return await wrongAfterClosing();
      }));
      await start();
      report(await watch(`DevTools works in an incognito window and goes when it closes (${place})`, async () => {
        const count = async (): Promise<number> => (await windows()).filter((window) => window.class === "Arc.BrowserWindow").length;
        await pressItem("File > New Incognito Window");
        if (await waitFor(async () => await count() === 2 ? true : undefined, 6) === undefined) return "no incognito window opened";
        await probe({ do: "focus" });
        await opened(site.url, place);
        await tell("close front window");
        if (await waitFor(async () => await count() === 1 ? true : undefined, 6) === undefined) return "the window didn't close";
        const wrong = await wrongAfterClosing();
        if (wrong !== undefined) return wrong;
        await probe({ do: "focus" });
        await opened(site.url, place);
        return undefined;
      }));
    }
  } };

  const elsewhere: Group = { name: "Developer Tools in other windows and views", run: async (site, report) => {
    await start();
    report(await watch("closing a tab while DevTools is still placing the page, 50 times", async () => {
      await tab(site.url);
      for (const round of Array.from({ length: 50 }, (_, index) => index + 1)) {
        const mark = await tab(site.url);
        await pressItem(open);
        await inTools(async (tools) => await tools.evaluate("(()=>{let n=0;const place=()=>{for(let i=0;i<20;i+=1)InspectorFrontendHost.setInspectedPageBounds({x:10,y:20+(n+=1)%50,width:300,height:300})};setInterval(place,0);place();return 1})()"));
        const target = (await targets()).find((candidate) => candidate.url.includes(mark));
        if (target === undefined) return `round ${round}: the page is gone`;
        await closeTab(target);
        if (await waitFor(async () => (await engineTargets(frontendPage)).length === 0 ? true : undefined, 8) === undefined) return `round ${round}: DevTools or the app didn't answer`;
      }
      return undefined;
    }));
    await start();
    report(await watch("DevTools stays with its tab when you look at another one, and in a split view", async () => {
      const mark = await opened(site.url, "right", "/menu");
      const id = await tell("tell front window to get id of active tab");
      await tab(site.url);
      if ((await boxes()).length !== 1) return `the other tab shows ${print(await boxes())}`;
      await selectTab(id);
      const back = await wrongPlace(mark, "right");
      if (back !== undefined) return back;
      const page = await shownPage(mark);
      if (page === undefined) return "the page isn't on screen";
      const { result } = await rightClick(page, "link", "Open Link in Split View");
      page.close();
      if (result !== "pressed") return `the item wasn't pressed (${result})`;
      if (await waitFor(async () => (await boxes()).length === 4 ? true : undefined, 8) === undefined) return `the split view shows ${print(await boxes())}`;
      return (await engineTargets(frontendPage)).length === 1 ? undefined : "DevTools closed";
    }));

    await start();
    report(await watch("DevTools and its device mode stay in their window when another one shows the same tab", async () => {
      const mark = await opened(site.url);
      await toggleDevice();
      const wrong = await wrongPlace(mark, "right", 400);
      if (wrong !== undefined) return wrong;
      const id = await tell("tell front window to get id of active tab");
      await pressItem("File > New Window");
      if (await waitFor(async () => (await windows()).filter((window) => window.class === "Arc.BrowserWindow").length === 2 ? true : undefined, 6) === undefined) return "no second window opened";
      await Bun.sleep(1000);
      await probe({ do: "focus" });
      await selectTab(id);
      // Arc gives the second window a copy of the page.
      if (await waitFor(async () => (await boxes()).length === 1 ? true : undefined, 8) === undefined) return `the second window shows ${print(await boxes())}`;
      const everywhere = await settledBoxes("Arc.BrowserWindow") ?? [];
      return everywhere.length === 4 && everywhere.some((box) => near(box.width, 400)) && (await engineTargets(frontendPage)).length === 1 ? undefined : `the windows show ${print(everywhere)}`;
    }));
    await addEmptySpace("Second");
    report(await watch("DevTools and its device mode are still there after a look at another space", async () => {
      const mark = await opened(site.url);
      const id = await tell("tell front window to get id of active tab");
      await toggleDevice();
      const wrong = await wrongPlace(mark, "right", 400);
      if (wrong !== undefined) return wrong;
      await tell('tell front window to tell (first space whose title is "Second") to focus');
      if (await waitFor(async () => await tell("tell front window to get title of active space") === "Second" ? true : undefined, 5) === undefined) return "the check can't change to the other space";
      await tab(site.url);
      if ((await boxes()).length !== 1) return `the other space shows ${print(await boxes())}`;
      await selectTab(id);
      return await wrongPlace(mark, "right", 400);
    }));
    await start();
    report(await watch("closing the window closes its DevTools, and a new window can have one", async () => {
      await opened(site.url);
      const shown = async (): Promise<boolean> => (await windows()).some((window) => window.class === "Arc.BrowserWindow");
      await tell("close front window");
      if (await waitFor(async () => await shown() ? undefined : true, 6) === undefined) return "the window didn't close";
      const wrong = await wrongAfterClosing();
      if (wrong !== undefined) return wrong;
      await pressItem("File > New Window");
      if (await waitFor(async () => await shown() ? true : undefined, 6) === undefined) return "no new window opened";
      await Bun.sleep(1000);
      await probe({ do: "focus" });
      await opened(site.url);
      return undefined;
    }));
    await start();
    // Arc's engine quits here (2026-12-22), so this is what ours should do, not a comparison.
    for (const place of ["right", "own window"] as const) {
      await start();
      report(await watch(`DevTools and its device mode go along when an extension moves the tab to another window (${place})`, async () => {
        const mark = await opened(site.url, place);
        await toggleDevice();
        const wrong = await wrongPlace(mark, place, 400);
        if (wrong !== undefined) return wrong;
        const answer = await askExtension(`chrome.tabs.query({}).then((all)=>chrome.windows.create({tabId:all.find((tab)=>tab.url.includes(${JSON.stringify(mark)})).id})).then(()=>0)`);
        if (answer !== "0") return `the extension got ${answer}`;
        await Bun.sleep(2000);
        await probe({ do: "focus" });
        if (await shownPage(mark) === undefined) return "the new window doesn't show the page";
        const lost = await wrongPlace(mark, place, 400);
        if (lost !== undefined) return lost;
        await inTools(async (tools) => await tools.evaluate("InspectorFrontendHost.closeWindow()").catch(() => undefined));
        return await wrongAfterClosing();
      }));
    }

    await start();
    report(await watch("Little Arc's DevTools gets a window of its own, whatever the saved position", async () => {
      openFromOutside(`${site.url}/color/20c060?little.`);
      if (await waitFor(async () => (await boxes("LittleBrowserWindow")).length === 1 ? true : undefined, 8) === undefined) return "Little Arc didn't open";
      await probe({ do: "focus", window: "Arc.LittleBrowserWindow", type: "page" });
      const before = await settledBoxes("LittleBrowserWindow");
      if (before === undefined) return `Little Arc's page doesn't settle: ${print(await boxes("LittleBrowserWindow"))}`;
      await pressItem(open);
      await inTools(async () => undefined);
      if (await waitFor(async () => (await windows()).some((window) => window.title === "Developer Tools") ? true : undefined, 6) === undefined) return `DevTools has no window; Little Arc shows ${print(await boxes("LittleBrowserWindow"))}`;
      // At once, and when it has settled: DevTools must not move the page, not even later.
      const after = [await boxes("LittleBrowserWindow"), await settledBoxes("LittleBrowserWindow") ?? []];
      if (after.some((shown) => print(shown) !== print(before))) return `the page moved or changed size: ${print(before)} before DevTools, then ${after.map((shown) => print(shown) || "nothing").join(", then ")}`;
      await inTools(async (tools) => await tools.evaluate("InspectorFrontendHost.closeWindow()").catch(() => undefined));
      return await wrongAfterClosing();
    }));

    await withPlaces(site);
    report(await watch("DevTools works in Peek, and closes with it", async () => {
      await selectTab(await tell(`tell front window to get id of (first tab whose URL contains "at=pinned-tab&")`));
      const pinned = await shownPage("at=pinned-tab&");
      if (pinned === undefined) return "the pinned tab isn't on screen";
      await pinned.evaluate(`link.href=${JSON.stringify(`${site.url.replace("127.0.0.1", "localhost")}/color/20c060?peek.`)};1`);
      const [x, y] = await pinned.evaluate("point('link')") as readonly [number, number];
      for (const type of ["mousePressed", "mouseReleased"]) await pinned.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      pinned.close();
      if (await waitFor(async () => (await boxes()).length === 2 ? true : undefined, 8) === undefined) return "Peek didn't open";
      await Bun.sleep(1500);
      await pressItem(open);
      await inTools(async () => undefined);
      await Bun.sleep(1500);
      if ((await boxes()).length !== 4) return `the window shows ${print(await boxes())}`;
      const peeked = (await targets()).find((target) => target.url.includes("/color/20c060?peek."));
      if (peeked === undefined) return "Peek's page is gone";
      await closeTab(peeked);
      return await wrongAfterClosing();
    }));

    await start();
    report(await watch("an agent sees the tab, not DevTools, and works in it while DevTools is docked in device mode", async () => {
      const mark = await opened(site.url);
      await toggleDevice();
      const wrong = await wrongPlace(mark, "right", 400);
      if (wrong !== undefined) return wrong;
      const own = (await targets()).filter((target) => target.url.startsWith("devtools://") && target.type === "page").map((target) => target.url.replace(/\?.*/, ""));
      if (own.length > 0) return `it also gets ${own.join(", ")}`;
      const page = await shownPage(mark);
      if (page === undefined) return "it can't find the tab";
      await page.evaluate("window.clicked=0;addEventListener('pointerdown',()=>clicked+=1);1");
      for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: 300, y: 500, button: "left", clickCount: 1 });
      const [clicked, picture] = [await page.evaluate("clicked"), await page.send("Page.captureScreenshot", { format: "png" })];
      page.close();
      return clicked !== 1 ? "its click didn't reach the page" : picture === undefined || picture === null ? "it got no picture" : undefined;
    }));
  } };
  return [group("Developer Tools beside the page", docking), group("Developer Tools remembers its place", remembering), lives, elsewhere];
};
