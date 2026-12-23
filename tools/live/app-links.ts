// Links that open another app, such as Zoom or Slack. A page may ask once, and then not again until the person clicks or
// types; Arc's app asks with its own alert. Maps stands in for the other app: every Mac has it, and the probe notes and
// drops the links, so it never opens.
import type { Group } from "./checks";
import { arcsOwnEngine, attach, browserPage, chromeWindows, closeTab, engineId, isRecord, openTab, probe, start, targets, tell, waitFor, watch, windows, type Page } from "./harness";

const full = "position:fixed;inset:0;font-size:60px";
const escaped = (text: string): string => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
const quoted = (text: string): string => JSON.stringify(text).replaceAll("<", "\\u003c");
// Pages that go to the address in `to`: by a click anywhere on them, or by themselves after a second.
const answer = (request: Request): Response => {
  const url = new URL(request.url);
  const to = url.searchParams.get("to") ?? "";
  const link = `/link?to=${encodeURIComponent(to)}`;
  const bodies: Readonly<Record<string, string>> = {
    "/link": `<a href="${escaped(to)}" style="${full}">link</a>`,
    "/newtab": `<a href="${escaped(to)}" target="_blank" style="${full}">link</a>`,
    "/frame": `<iframe src="${escaped(link)}" style="${full};width:100%;height:100%;border:0"></iframe>`,
    "/form": `<form action="${escaped(to)}" method="post"><button style="${full};width:100%;height:100%">send</button></form>`,
    "/redirect": `<a href="/away?to=${encodeURIComponent(to)}" style="${full}">link</a>`,
    "/itself": `<script>setTimeout(()=>{location.href=${quoted(to)}},1000)</script>`,
    "/quiet": "nothing here",
  };
  if (url.pathname === "/away") return new Response(null, { status: 302, headers: { location: to } });
  const body = bodies[url.pathname];
  return body === undefined ? new Response("", { status: 404 }) : new Response(`<!doctype html><title>app links</title><body>${body}`, { headers: { "content-type": "text/html" } });
};

const opened = async (): Promise<readonly string[]> => {
  const reply = await probe({ do: "appOpens", forget: true });
  if (reply?.hooked !== true && reply?.hooked !== 1) throw new Error("the probe doesn't catch links to other apps, so the check could start one");
  return (reply.opened ?? []) as readonly string[];
};
const alerts = async (): Promise<number> => (((await probe({ do: "questions" }))?.questions ?? []) as readonly string[]).filter((text) => text.includes("wants to open")).length;
const alertIsUp = async (): Promise<boolean> => await alerts() > 0;
// What a link did: "Arc asks", "Chrome asks", "opens maps:…", or "nothing".
const outcome = async (seconds = 4): Promise<string> => await waitFor(async () => {
  if (await alertIsUp()) return "Arc asks";
  const dialog = chromeWindows(await windows())[0];
  if (dialog !== undefined) return `Chrome asks (${dialog.title})`;
  const links = await opened();
  return links.length === 0 ? undefined : `opens ${links.join(" and ")}`;
}, seconds) ?? "nothing";
const press = async (button: "Open “" | "Always open “" | "Cancel"): Promise<string> => {
  const reply = await probe({ do: "elements", text: button, press: true }, 10);
  if (reply?.pressed !== true && reply?.pressed !== 1) return `there is no button ${button}`;
  if (await waitFor(async () => await alertIsUp() ? undefined : true, 5) === undefined) return "the alert stays";
  if (button === "Cancel") await Bun.sleep(1000);
  return await outcome(button === "Cancel" ? 0.2 : 4);
};
// Presses Open in one alert, for when there can be more than one or it may be gone.
const openOne = async (): Promise<string> => {
  const reply = await probe({ do: "elements", text: "Open “", press: true }, 10);
  if (reply?.pressed !== true && reply?.pressed !== 1) return "nothing to press";
  await Bun.sleep(2500);
  return `opens ${(await opened()).join(" and ") || "nothing"}`;
};
const click = async (): Promise<string> => {
  const reply = await probe({ do: "clickPage" });
  if (reply?.clicked !== true && reply?.clicked !== 1) throw new Error("there is no page on screen to click");
  return await outcome();
};
// Without a click behind it, as when a page does something by itself.
const runs = async (page: Page, expression: string): Promise<void> => { await page.send("Runtime.evaluate", { expression, userGesture: false }); };
const says = (steps: readonly string[], wanted: readonly string[]): string | undefined => steps.join(", ") === wanted.join(", ") ? undefined : `${steps.join(", ")}; it should be: ${wanted.join(", ")}`;
const goes = (to: string): string => `location.href=${JSON.stringify(to)}`;

export const appLinks: Group = { name: "links that open other apps", run: async (_site, report) => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
  const at = (path: string, to: string): string => `http://127.0.0.1:${server.port}/${path}?to=${encodeURIComponent(to)}`;
  const fresh = async (): Promise<void> => { await start(); await opened(); };
  try {
    for (const [name, path] of [["a link", "link"], ["a link that opens a new tab", "newtab"], ["a link in a frame", "frame"], ["a form", "form"], ["a link that redirects", "redirect"]] as const) {
      await fresh();
      report(await watch(`${name} to another app asks at every click`, async () => {
        const url = at(path, "maps:?q=a");
        const steps: string[] = [];
        // In a new tab, the page left behind can be in front of the one with the link.
        const first = path === "newtab" ? undefined : await openTab(url);
        for (const button of ["Open “", "Cancel", "Open “"] as const) {
          const page = first ?? await openTab(url);
          steps.push(await click(), ...(await alertIsUp() ? [await press(button)] : []));
          if (first === undefined) page.close();
        }
        first?.close();
        return says(steps, ["Arc asks", "opens maps:?q=a", "Arc asks", "nothing", "Arc asks", "opens maps:?q=a"]);
      }));
    }
    await fresh();
    report(await watch("a link to another app asks in a second tab too", async () => {
      (await openTab(at("link", "maps:?q=a"))).close();
      const before = [await click(), await press("Cancel")];
      (await openTab(at("link", "maps:?q=b"))).close();
      return says([...before, await click(), await press("Open “")], ["Arc asks", "nothing", "Arc asks", "opens maps:?q=b"]);
    }));
    for (const [name, path] of [["a link", "link"], ["a link in a frame", "frame"]] as const) {
      await fresh();
      report(await watch(`${name} opens its app without asking after “Always open”`, async () => {
        (await openTab(at(path, "maps:?q=a"))).close();
        return says([await click(), await press("Always open “"), await click(), await click()], ["Arc asks", "opens maps:?q=a", "opens maps:?q=a", "opens maps:?q=a"]);
      }));
    }
    for (const to of ["mailto:nobody@example.invalid", "tel:+15555550100"]) {
      await fresh();
      report(await watch(`a ${to.split(":")[0] ?? ""}: link works at every click`, async () => {
        (await openTab(at("link", to))).close();
        const steps: string[] = [];
        for (const _ of [1, 2, 3]) {
          const did = await click();
          steps.push(did === "Arc asks" ? `asks and ${await press("Open “")}` : did);
        }
        return says(steps, [1, 2, 3].map(() => `asks and opens ${to}`));
      }));
    }
    await fresh();
    report(await watch("a page that opens another app by itself asks once, and again only after a click", async () => {
      const page = await openTab(at("quiet", ""));
      const itself = async (to: string): Promise<string> => { await runs(page, goes(to)); return await outcome(); };
      const steps = [await itself("maps:?q=a"), await press("Cancel"), await itself("maps:?q=b"), await click(), await itself("maps:?q=c")];
      page.close();
      return says(steps, ["Arc asks", "nothing", "nothing", "nothing", "Arc asks"]);
    }));

    await fresh();
    // Not what we'd choose, but what Arc's own engine and ours both did on 2026-12-23 (one run on Arc's, two on ours). Not
    // known yet: which of the two requests makes the alert go. A person can hardly get here, because the alert covers the
    // window.
    report(await watch("the alert goes away when pages of the same window ask again", async () => {
      const other = await openTab(at("quiet", ""));
      const front = await openTab(at("link", "maps:?q=a"));
      const steps = [await click()];
      // A person can't click a page under an alert, but an extension's call lets pages ask again in the same way.
      await probe({ do: "clickPage" });
      await Bun.sleep(500);
      await runs(other, `document.body.append(Object.assign(document.createElement("iframe"),{src:"maps:?q=b"}))`);
      await Bun.sleep(3000);
      steps.push(await openOne(), await openOne(), `${await alerts()} left`);
      other.close();
      front.close();
      return says(steps, ["Arc asks", "nothing to press", "nothing to press", "0 left"]);
    }));
    await fresh();
    report(await watch("two windows that ask at the same time both get an answer", async () => {
      (await openTab(at("link", "maps:?q=a"))).close();
      const before = new Set((await windows()).map((window) => window.number));
      const steps = [await click()];
      await probe({ do: "press", item: "File > New Window" });
      const second = await waitFor(async () => (await windows()).find((window) => window.class === "Arc.BrowserWindow" && !before.has(window.number)), 8);
      if (second === undefined) return "no second window opened";
      await Bun.sleep(1500);
      await probe({ do: "giveKeyboard", number: second.number });
      (await openTab(at("frame", "maps:?q=b"))).close();
      await probe({ do: "clickPage" });
      steps.push(await waitFor(async () => await alerts() === 2 ? true : undefined, 5) === true ? "two alerts" : `${await alerts()} alerts`);
      const answers = [await openOne(), await openOne()].sort();
      return says([...steps, ...answers, `${await alerts()} left`], ["Arc asks", "two alerts", "opens maps:?q=a", "opens maps:?q=b", "0 left"]);
    }));
    // On Arc's engine too, the alert outlives its tab, and Open then does nothing.
    for (const [name, path] of [["a link", "link"], ["a link in a frame", "frame"]] as const) {
      await fresh();
      report(await watch(`nothing opens when the tab closes while Arc asks about ${name}`, async () => {
        const page = await openTab(at(path, "maps:?q=a"));
        const steps = [await click()];
        page.close();
        await closeTab(page.target);
        await Bun.sleep(2000);
        steps.push(await openOne(), `${await alerts()} left`);
        (await openTab(at("link", "maps:?q=b"))).close();
        return says([...steps, await click(), await press("Open “")], ["Arc asks", "opens nothing", "0 left", "Arc asks", "opens maps:?q=b"]);
      }));
    }

    // Arc's engine has no tabs of agents, so the rest is our own.
    if (engineId() === arcsOwnEngine) return;
    await fresh();
    report(await watch("a click sent over the debugging connection doesn't let a page ask again", async () => {
      const page = await openTab(at("quiet", ""));
      await runs(page, goes("maps:?q=a"));
      const steps = [await outcome(), await press("Cancel")];
      for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: 200, y: 200, button: "left", clickCount: 1 });
      await runs(page, goes("maps:?q=b"));
      steps.push(await outcome());
      page.close();
      return says(steps, ["Arc asks", "nothing", "nothing"]);
    }));
    const agentTab = async (url: string): Promise<Page & { readonly id: string }> => {
      const browser = await browserPage();
      const reply = await browser.send("Target.createTarget", { url, background: true });
      browser.close();
      const { targetId } = reply;
      if (typeof targetId !== "string") throw new Error(`no tab: ${JSON.stringify(reply)}`);
      const target = await waitFor(async () => (await targets()).find((candidate) => candidate.id === targetId), 8);
      if (target === undefined) throw new Error("the agent's tab didn't open");
      await Bun.sleep(1000);
      return { ...await attach(target.webSocketDebuggerUrl), id: targetId };
    };
    const add = (tag: string, properties: string): string => `document.body.append(Object.assign(document.createElement("${tag}"),${properties}))`;
    const ways: readonly (readonly [string, (to: string) => string])[] = [
      ["location", goes],
      ["a frame", (to) => add("iframe", `{src:${JSON.stringify(to)}}`)],
      ["a form", (to) => `${add("form", `{action:${JSON.stringify(to)},method:"post"}`)};document.forms[0].submit()`],
      ["a redirect", (to) => `location.href=${JSON.stringify(at("away", to))}`],
      ["window.open", (to) => `window.open(${JSON.stringify(to)})`],
      ["a pop-up that goes there later", (to) => `window.open(${JSON.stringify(at("itself", to))})`],
      ["a pop-up without an opener that goes there later", (to) => `window.open(${JSON.stringify(at("itself", to))},"_blank","noopener")`],
      ["an empty pop-up", (to) => `window.open("about:blank").location.href=${JSON.stringify(to)}`],
    ];
    for (const [name, way] of ways) {
      await fresh();
      report(await watch(`an agent's tab opens no app by ${name}`, async () => {
        const steps: string[] = [];
        for (const to of ["maps:?q=a", "mailto:nobody@example.invalid"]) {
          const page = await agentTab(at("quiet", ""));
          // With a click behind it, as when the agent pressed a button, or the pop-up blocker would stop some of these.
          await page.send("Runtime.evaluate", { expression: `${way(to)};1`, userGesture: true });
          steps.push(await outcome(5));
          if (await alertIsUp()) await press("Cancel");
          page.close();
        }
        return says(steps, ["nothing", "nothing"]);
      }));
    }
    // The link fills the page, so a click sent over the debugging connection hits it. 4 is the Command key.
    for (const [name, path, modifiers] of [["a click on a link", "link", 0], ["a click on a link that opens a new tab", "newtab", 0], ["a Command-click on a link", "link", 4]] as const) {
      await fresh();
      report(await watch(`an agent's tab opens no app by ${name}`, async () => {
        const steps: string[] = [];
        for (const to of ["maps:?q=a", "mailto:nobody@example.invalid"]) {
          const page = await agentTab(at(path, to));
          for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: 200, y: 200, button: "left", clickCount: 1, modifiers });
          steps.push(await outcome(5));
          if (await alertIsUp()) await press("Cancel");
          page.close();
        }
        return says(steps, ["nothing", "nothing"]);
      }));
    }
    await fresh();
    report(await watch("an agent's tab opens no app that the person always lets this site open", async () => {
      (await openTab(at("link", "maps:?q=a"))).close();
      const steps = [await click(), await press("Always open “")];
      for (const to of [`window.open("maps:?q=b")`, goes("maps:?q=c")]) {
        const page = await agentTab(at("quiet", ""));
        await page.send("Runtime.evaluate", { expression: `${to};1`, userGesture: true });
        steps.push(await outcome(5));
        page.close();
      }
      return says(steps, ["Arc asks", "opens maps:?q=a", "nothing", "nothing"]);
    }));
    // The first page after a start: a mark on agents' tabs that comes with the first page is too late for it.
    await fresh();
    report(await watch("an agent's tab opens no app when it's the first page and its address redirects there", async () => {
      const browser = await browserPage();
      await browser.send("Target.createTarget", { url: at("away", "maps:?q=a"), background: true });
      browser.close();
      return says([await outcome(5)], ["nothing"]);
    }));
    await fresh();
    report(await watch("an agent can't make a tab with a link to another app, and the person's own click in its tab still works", async () => {
      const browser = await browserPage();
      const refused = await browser.send("Target.createTarget", { url: "maps:?q=a", background: true });
      const steps = [isRecord(refused.error) ? "refused" : "made", await outcome()];
      const page = await agentTab(at("link", "maps:?q=b"));
      await browser.send("Target.activateTarget", { targetId: page.id });
      browser.close();
      if (await waitFor(async () => (await tell("get URL of active tab of front window")).includes("/link") ? true : undefined, 8) === undefined) return "the agent's tab didn't come on screen";
      await Bun.sleep(1000);
      page.close();
      return says([...steps, await click(), await press("Open “")], ["refused", "nothing", "Arc asks", "opens maps:?q=b"]);
    }));
  } finally {
    await server.stop(true);
  }
} };
