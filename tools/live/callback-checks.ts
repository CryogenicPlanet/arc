// Live checks for what the engine has to tell Arc's app about gestures, keys and links. Arc's own engine does; v0.2.4
// didn't. Pretend fingers and keys go to the test app itself, never through macOS (callback-probe.m), so how a swipe
// feels on a real trackpad still needs a person.
import type { Group } from "./checks";
import { attach, openFromOutside, openTab, probe, shows, start, targets, tell, waitFor, watch, windows, type Page, type Target } from "./harness";

type Shown = Page & { readonly target: Target };
type Tools = {
  readonly withPlaces: (site: { readonly url: string }) => Promise<void>;
  readonly selectTab: (id: string) => Promise<void>;
  readonly shownPage: (mark: string) => Promise<Shown | undefined>;
  readonly pageClick: (page: Page) => Promise<void>;
  readonly rightClick: (page: Page, kind: string, item: string | null) => Promise<{ readonly result: string }>;
};

type Call = { readonly call: string; readonly page?: string; readonly value?: number; readonly yes?: boolean | number; readonly flags?: number; readonly type?: number; readonly text?: string };
const listen = async (forget = false): Promise<{ readonly calls: readonly Call[]; readonly swiping: boolean }> => {
  const reply = await probe({ do: "callbacks", ...(forget ? { forget } : {}) });
  const problems = (reply?.problems ?? ["the probe didn't answer"]) as readonly string[];
  if (problems.length > 0) throw new Error(`the check can't listen: ${problems.join(", ")}`);
  return { calls: (reply?.calls ?? []) as readonly Call[], swiping: reply?.swiping === true || reply?.swiping === 1 };
};
const heard = async (call: string, value: number, seconds = 0): Promise<Call | undefined> =>
  await waitFor(async () => (await listen()).calls.find((entry) => entry.call === call && entry.value === value), seconds);

// Where the fingers are, as a part of the trackpad's width. Chromium goes somewhere from 0.08.
const steps = (from: number, to: number, count: number): readonly number[] => Array.from({ length: count }, (_, index) => from + (to - from) * (index + 1) / count);
const back = [0.01, 0.02, ...steps(0.02, 0.2, 20)];
const forward = back.map((place) => -place);
const short = [0.01, 0.02, ...steps(0.02, 0.05, 10)];
const returned = [...back, ...steps(0.2, 0, 20)];
const [backwards, forwards] = [0, 1] as const;
// Which page to swipe on, if not the only one in the browser window: another window, or one side of a split view.
type Where = { readonly window?: string; readonly view?: number };
// Swipes, and says whether Chromium took it for a swipe at all. If it didn't, "nothing happened" would prove nothing.
const swipe = async (path: readonly number[], end: "lift" | "cancel" = "lift", where: Where = {}): Promise<string | undefined> => {
  await listen(true);
  const reply = await probe({ do: "swipe", path, end, ...where });
  if (reply?.swiped !== true && reply?.swiped !== 1) return "there is no page to swipe on";
  await waitFor(async () => (await listen()).swiping ? undefined : true, 5);
  await Bun.sleep(1500);
  return await heard("swipe asks", (path[0] ?? 0) > 0 ? backwards : forwards) === undefined ? "the engine didn't take the gesture for a swipe" : undefined;
};
const swipeThree = async (x: number, y: number): Promise<void> => {
  await probe({ do: "pageSwipe", x, y });
  await Bun.sleep(1500);
};

const count = async (): Promise<number> => Number(await tell("tell front window to count of tabs"));
const pageCount = async (where: Where = {}): Promise<number> => ((await probe({ do: "pageViews", ...where }))?.views as readonly string[] | undefined ?? []).length;
const [blue, green, orange] = ["2040c0", "20c060", "e08020"] as const;
// What a person sees: this color fills the page's part of the window.
const seen = async (color: string): Promise<string | undefined> => {
  const found = await waitFor(async () => (await shows(color)).some((window) => window.window === "Arc.BrowserWindow" && window.part > 0.4) ? true : undefined, 6);
  return found === true ? undefined : `the window shows ${(await tell("tell front window to get URL of active tab")) || "no page"}`;
};
// The page has to look the same, be the same one, and have the same number of tabs around it.
const unchanged = async (color: string, act: () => Promise<string | undefined>): Promise<string | undefined> => {
  const state = async (): Promise<string> => `${await count()} tabs, on ${await tell("tell front window to get URL of active tab")}`;
  const before = await state();
  const wrong = await act();
  const after = await state();
  return wrong ?? (after === before ? await seen(color) : `before: ${before}; after: ${after}`);
};

export const callbackGroups = ({ withPlaces, selectTab, shownPage, pageClick, rightClick }: Tools): readonly Group[] => {
  // A blue page and, in front of it, the green one that a link in it opened in a new tab. The green one links to an orange one.
  const opened = { count: 0 };
  const openChild = async (site: string): Promise<{ readonly page: Shown; readonly mark: string }> => {
    const mark = `child=${opened.count += 1}`;
    const target = encodeURIComponent(`/color/${green}?${mark}&to=${encodeURIComponent(`/color/${orange}?after`)}`);
    const source = await openTab(`${site}/color/${blue}?to=${target}&target=_blank`);
    await pageClick(source);
    source.close();
    const page = await shownPage(mark);
    if (page === undefined) throw new Error("the link's tab didn't come on screen");
    return { page, mark };
  };
  const goOn = async (page: Page): Promise<string | undefined> => {
    await pageClick(page);
    const wrong = await seen(orange);
    await Bun.sleep(800);
    return wrong === undefined ? undefined : `the link in the page didn't work: ${wrong}`;
  };

  const swipes: Group = { name: "swipes", run: async (site, report) => {
    await start();
    report(await watch("swiping back in a tab that a link opened closes it and shows the page with the link", async () => {
      const before = await count();
      const { page } = await openChild(site.url);
      page.close();
      const wrong = await swipe(back);
      if (wrong !== undefined) return wrong;
      if (await count() !== before + 1) return `there are ${await count()} tabs instead of ${before + 1}`;
      if (await heard("will leave", backwards) === undefined) return "the engine didn't tell the app";
      return await seen(blue);
    }));

    report(await watch("in such a tab, swiping forward, too short, back and forth again, or cancelled by macOS changes nothing", async () => {
      const { page } = await openChild(site.url);
      page.close();
      const tries = [["forward", forward, "lift"], ["too short", short, "lift"], ["back and forth", returned, "lift"], ["cancelled", back, "cancel"]] as const;
      for (const [name, path, end] of tries) {
        const wrong = await unchanged(green, async () => await swipe(path, end)) ?? (await listen()).calls.filter((entry) => entry.call === "will leave").map(() => "the engine told the app to leave")[0];
        if (wrong !== undefined) return `${name}: ${wrong}`;
      }
      return undefined;
    }));

    for (const [name, wanted, code] of [["a page that asks before you leave it", "the tab stays and asks", "addEventListener('beforeunload',event=>event.preventDefault());1"], ["a half-filled form", "the tab closes", "document.execCommand('insertText',false,'half filled');1"]] as const) {
      const result = async (leave: () => Promise<string | undefined>): Promise<string> => {
        const { page } = await openChild(site.url);
        // Chromium only asks about a page that was used.
        await page.evaluate("document.body.innerHTML='<input autofocus style=\"position:fixed;top:200px\">';document.querySelector('input').focus();1");
        for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: 20, y: 210, button: "left", clickCount: 1 });
        if (await page.evaluate(code) !== 1) throw new Error("the page didn't get ready");
        page.close();
        const before = await count();
        const wrong = await leave();
        await Bun.sleep(1500);
        return wrong ?? `${await count() === before ? "the tab stays" : "the tab closes"}${(await windows()).some((window) => window.sheet) ? " and asks" : ""}`;
      };
      // Each in an app of its own, because the question stays open.
      await start();
      const closing = await result(async () => (await probe({ do: "press", item: "File > Archive Tab" }))?.pressed === undefined ? "no menu item" : undefined).catch(String);
      await start();
      report(await watch(`swiping back in such a tab with ${name} does what closing the tab does`, async () => {
        const swiping = await result(async () => await swipe(back));
        return closing !== wanted ? `closing: ${closing}` : swiping !== wanted ? `swiping: ${swiping}` : undefined;
      }));
    }
    await start();

    report(await watch("swiping back in such a tab after following a link goes to the previous page and keeps the tab", async () => {
      const { page } = await openChild(site.url);
      const wrong = await goOn(page);
      page.close();
      if (wrong !== undefined) return wrong;
      const before = await count();
      const swiped = await swipe(back);
      if (swiped !== undefined) return swiped;
      if (await count() !== before) return "the tab closed";
      if (await heard("will leave", backwards) !== undefined) return "the engine told the app to leave";
      const returnedTo = await seen(green);
      if (returnedTo !== undefined) return returnedTo;
      const again = await swipe(forward);
      return again ?? await seen(orange);
    }));

    report(await watch("swiping back in a tab that no page opened changes nothing", async () => {
      (await openTab(`${site.url}/color/${orange}?alone`)).close();
      return await unchanged(orange, async () => await swipe(back));
    }));

    report(await watch("swiping back in a split view closes neither side, also when a link opened one of them", async () => {
      const page = await openTab(`${site.url}/menu`);
      await page.evaluate("link.href='/menu?opened';link.target='_blank';1");
      const [x, y] = await page.evaluate("point('link')") as readonly [number, number];
      for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      page.close();
      const child = await shownPage("/menu?opened");
      if (child === undefined) return "the link's tab didn't come on screen";
      const { result } = await rightClick(child, "link", "Open Link in Split View");
      child.close();
      if (result !== "pressed") return `the item wasn't pressed (${result})`;
      if (await waitFor(async () => await pageCount() === 2 ? true : undefined, 6) === undefined) return "no split view opened";
      await Bun.sleep(1000);
      const before = await count();
      for (const view of [0, 1]) {
        const wrong = await swipe(back, "lift", { view });
        if (wrong !== undefined) return wrong;
        if (await pageCount() !== 2 || await count() !== before) return `the split view has ${await pageCount()} pages, and there are ${await count()} tabs instead of ${before}`;
      }
      return undefined;
    }));

    report(await watch("in Little Arc, swiping back returns from a link's page and never closes the first one", async () => {
      const little = { window: "LittleBrowserWindow" };
      openFromOutside(`${site.url}/color/${blue}?little&to=${encodeURIComponent(`/color/${green}?next`)}&target=_blank`);
      const shown = async (color: string): Promise<boolean> => await waitFor(async () => (await shows(color)).some((window) => window.window === "Arc.LittleBrowserWindow" && window.part > 0.4) ? true : undefined, 8) === true;
      if (!await shown(blue)) return "Little Arc doesn't show the page";
      await Bun.sleep(1000);
      const first = await swipe(back, "lift", little);
      if (first !== undefined) return first;
      if (!await shown(blue)) return "the first page is gone";
      const target = (await targets()).find((candidate) => candidate.url.includes("?little&"));
      if (target === undefined) return "the check can't find its page";
      const page = await attach(target.webSocketDebuggerUrl);
      await pageClick(page);
      page.close();
      if (!await shown(green)) return "the link's page isn't in Little Arc";
      await Bun.sleep(1000);
      const second = await swipe(back, "lift", little);
      return second ?? (await shown(blue) ? undefined : "Little Arc didn't return to the first page");
    }));

    await withPlaces(site);
    report(await watch("in Peek, swiping back goes to the previous page and then closes Peek, and the pinned tab stays", async () => {
      await selectTab(await tell(`tell front window to get id of (first tab whose URL contains "at=pinned-tab&")`));
      const pinned = await shownPage("at=pinned-tab&");
      if (pinned === undefined) return "the pinned tab isn't on screen";
      // Peek is for links to another site.
      const elsewhere = `${site.url.replace("127.0.0.1", "localhost")}/color/${green}?peek&to=${encodeURIComponent(`/color/${orange}?deeper`)}`;
      await pinned.evaluate(`link.href=${JSON.stringify(elsewhere)};1`);
      const [x, y] = await pinned.evaluate("point('link')") as readonly [number, number];
      for (const type of ["mousePressed", "mouseReleased"]) await pinned.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      pinned.close();
      const peek = await shownPage("?peek&");
      if (peek === undefined || await waitFor(async () => await pageCount() === 2 ? true : undefined, 6) === undefined) return "Peek didn't open";
      await Bun.sleep(1500);
      const before = await count();
      // The pinned tab's page is behind Peek.
      const below = await swipe(back, "lift", { view: 0 });
      if (below !== undefined || await pageCount() !== 2 || await count() !== before) return below ?? "swiping on the pinned tab changed something";
      await pageClick(peek);
      peek.close();
      if (await shownPage("?deeper") === undefined) return "the link in Peek didn't open";
      await Bun.sleep(1000);
      const previous = await swipe(back, "lift", { view: 1 });
      if (previous !== undefined) return previous;
      if (await pageCount() !== 2 || await shownPage("?peek&") === undefined) return "Peek isn't on its first page";
      const closing = await swipe(back, "lift", { view: 1 });
      if (closing !== undefined) return closing;
      if (await waitFor(async () => await pageCount() === 1 ? true : undefined, 5) === undefined) return "Peek is still open";
      return await count() === before && await shownPage("at=pinned-tab&") !== undefined ? undefined : `the pinned tab isn't there as before (${before} tabs, now ${await count()})`;
    }));
    for (const [name, location, mark] of [["a favorite", "topApp", "at=favorite&"], ["a pinned tab", "pinned", "at=pinned-tab&"], ["a pinned tab in a folder", "pinned", "at=pinned-tab-in-a-folder&"]] as const) {
      report(await watch(`swiping back in ${name} never closes it`, async () => {
        const id = await tell(`tell front window to get id of (first tab whose location is "${location}" and URL contains "${mark}")`);
        if (id === "") return "the check can't find it";
        // Coming from another tab, so there is one the app could go back to.
        (await openTab(`${site.url}/color/${blue}`)).close();
        await selectTab(id);
        const page = await shownPage(mark);
        if (page === undefined) return "its page isn't on screen";
        page.close();
        const before = await count();
        const wrong = await swipe(back);
        if (wrong !== undefined) return wrong;
        const now = await shownPage(mark);
        now?.close();
        if (now === undefined) return "its page is no longer on screen";
        const [still, tabs] = [await tell(`tell front window to get location of (first tab whose id is "${id}")`), await count()];
        return still !== location ? `it is now ${still || "gone"}` : tabs !== before ? `there are ${tabs} tabs instead of ${before}` : undefined;
      }));
    }

    await start();
    report(await watch("a three-finger swipe goes back and forward, and up or down changes nothing", async () => {
      const page = await openTab(`${site.url}/color/${green}?to=/color/${orange}`);
      const wrong = await goOn(page);
      page.close();
      if (wrong !== undefined) return wrong;
      const before = await count();
      await swipeThree(0, 1);
      const upwards = await seen(orange);
      if (upwards !== undefined) return `up: ${upwards}`;
      await swipeThree(1, 0);
      const wentBack = await seen(green);
      if (wentBack !== undefined) return `back: ${wentBack}`;
      await swipeThree(-1, 0);
      const wentForward = await seen(orange);
      if (wentForward !== undefined) return `forward: ${wentForward}`;
      if (await count() !== before) return `there are ${await count()} tabs instead of ${before}`;
      // Only the two-finger swipe returns to the page with the link.
      (await openChild(site.url)).page.close();
      return await unchanged(green, async () => { await swipeThree(1, 0); return undefined; });
    }));
  } };

  const keys: Group = { name: "keys, inspecting and copied links", run: async (site, report) => {
    await start();
    const [command, commandFlag, keyS, escape] = [1 << 20, 0x100000, 1, 53] as const;
    const press = async (code: number, text: string, flags = 0): Promise<void> => {
      const reply = await probe({ do: "key", code, text, flags });
      if (reply?.pressed !== true && reply?.pressed !== 1) throw new Error("the page didn't get the keyboard");
      await Bun.sleep(800);
    };
    report(await watch("Arc knows when a page uses Command-S or Escape itself", async () => {
      const page = await openTab(`${site.url}/color/${green}`);
      const before = await count();
      await page.evaluate("window.used=[];addEventListener('keydown',event=>{used.push(event.code);event.preventDefault()});1");
      await listen(true);
      await press(keyS, "s", command);
      await press(escape, "\u001b");
      const used = await page.evaluate("used.join(' ')");
      page.close();
      if (used !== "KeyS Escape") return `the check's keys didn't reach the page (${String(used)})`;
      const [shortcut, leave] = [await heard("key", keyS, 2), await heard("key", escape, 2)];
      if (shortcut === undefined || leave === undefined) return `the engine didn't report ${[...(shortcut === undefined ? ["Command-S"] : []), ...(leave === undefined ? ["Escape"] : [])].join(" and ")}`;
      if (((shortcut.flags ?? 0) & commandFlag) === 0) return "the engine left out the Command key";
      return await count() === before ? undefined : "a tab opened or closed";
    }));

    report(await watch("Arc knows when you start and stop picking an element to inspect", async () => {
      const page = await openTab(`${site.url}/color/${green}`);
      page.close();
      for (const [mode, what] of [[1, "start"], [0, "stop"]] as const) {
        await listen(true);
        await probe({ do: "press", item: "View > Developer > Inspect Elements" });
        if (await heard("inspect", mode, 8) === undefined) return `the engine didn't report the ${what}`;
        await Bun.sleep(1500);
      }
      return undefined;
    }));

    await start();
    report(await watch("Copy Link to Highlight gives Arc the link that it puts on the clipboard", async () => {
      const page = await openTab(`${site.url}/menu`);
      await probe({ do: "clipboard" });
      await listen(true);
      const { result } = await rightClick(page, "selection", "Copy Link to Highlight");
      page.close();
      if (result !== "pressed") return `the item wasn't pressed (${result})`;
      const told = await waitFor(async () => (await listen()).calls.find((entry) => entry.call === "copied link"), 4);
      const copied = (await probe({ do: "clipboard" }))?.text;
      if (typeof copied !== "string" || !copied.includes("/menu") || !/#:~:text=.*selected%20words/.test(copied)) return `the clipboard has ${JSON.stringify(copied)}`;
      return told === undefined ? "the engine didn't tell the app" : told.text === copied ? undefined : `the engine told the app ${String(told.text)}`;
    }));
  } };
  return [swipes, keys];
};
