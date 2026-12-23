// Live checks for what Arc Engine tells ArcMod and what ArcMod asks of it, where v0.2.4 differed from Arc's own engine:
// the front window, sharing a tab, the hidden cursor, unloaded tabs, two profiles in one window, deleted browsing data
// and pictures of a page.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appLinks } from "./app-links";
import type { Group } from "./checks";
import { arcsOwnEngine, attach, bundleId, closeTab, downloads, engineId, isRecord, openTab, output, probe, quit, resolverRules, scratch, shows, start, targets, tell, useProfile, userData, waitFor, watch, windows, type Json, type Page, type Target } from "./harness";

type Tab = Page & { readonly target: Target };
type Tools = { readonly worker: () => Promise<Page>; readonly clearDataPage: () => Promise<Tab | undefined> };

type Call = { readonly call: string; readonly page?: string; readonly yes?: boolean; readonly profile?: string; readonly siteData?: boolean; readonly cache?: boolean; readonly since?: number | string };
const calls = async (forget = false): Promise<readonly Call[]> => ((await probe({ do: "engineCalls", ...(forget ? { forget } : {}) }))?.calls ?? []) as readonly Call[];
// "yes no" for what the engine said about one page, in order.
const said = async (call: string, page: string): Promise<string> => (await calls()).filter((entry) => entry.call === call && entry.page?.includes(page) === true).map((entry) => entry.yes === true ? "yes" : "no").join(" ");
const becomes = async <T>(read: () => Promise<T>, wanted: T, seconds = 5): Promise<boolean> => await waitFor(async () => await read() === wanted ? true : undefined, seconds) === true;

type Keyboard = { readonly window: string; readonly number: number; readonly view: string; readonly text: string; readonly order: readonly number[] };
const keyboard = async (): Promise<Keyboard> => (await probe({ do: "keyboard" })) as Keyboard;
const pageView = "RenderWidgetHostViewCocoa";
const giveKeyboard = async (number?: number): Promise<void> => {
  const reply = await probe({ do: "giveKeyboard", ...(number === undefined ? {} : { number }) });
  if (reply?.given !== true && reply?.given !== 1) throw new Error(`window ${number ?? "none"} didn't get the keyboard`);
  await Bun.sleep(600);
};
// What the sheets and alerts on screen say.
const questions = async (): Promise<string> => ((await probe({ do: "questions" }))?.questions as readonly string[] | undefined ?? []).join(", ");
const browserWindows = async (): Promise<readonly number[]> => (await windows()).filter((window) => window.class === "Arc.BrowserWindow").map((window) => window.number);

type Element = { readonly texts: readonly string[]; readonly class: string; readonly width: number; readonly height: number; readonly alpha: number };
const elements = async (text: string, press = false): Promise<{ readonly found: readonly Element[]; readonly pressed: boolean }> => {
  const reply = await probe({ do: "elements", text, ...(press ? { press } : {}) }, 10);
  return { found: (reply?.elements ?? []) as readonly Element[], pressed: reply?.pressed === true || reply?.pressed === 1 };
};

const present = async (text: string): Promise<boolean> => (await elements(text)).found.length > 0;

const machine = (): string => output(["defaults", "read", bundleId, "machineID"]);
const sidebarFile = join(userData, "../StorableSidebar.json");
// Gives the window a second Space that belongs to another Chromium profile. Only while the app isn't running.
const addSpace = (profileName: string): void => {
  const profile = { custom: { _0: { machineID: machine(), directoryBasename: profileName } } };
  const id = "11111111-1111-4111-8111-111111111111", unpinned = "22222222-2222-4222-8222-222222222222", pinned = "33333333-3333-4333-8333-333333333333", favorites = "44444444-4444-4444-8444-444444444444";
  const container = (own: string, type: Json): Json => ({ createdAt: 819_661_366.5, id: own, childrenIds: [], parentID: null, isUnread: false, originatingDevice: machine(), title: null, data: { itemContainer: { containerType: type } } });
  const space: Json = { newContainerIDs: [{ unpinned: { _0: { shared: {} } } }, unpinned, { pinned: {} }, pinned], profile, containerIDs: ["unpinned", unpinned, "pinned", pinned], customInfo: { iconType: { icon: "planet" } }, id, title: "Second" };
  const change = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(change);
    if (!isRecord(value)) return value;
    const { spaces, items, topAppsContainerIDs } = value;
    if (Array.isArray(spaces) && Array.isArray(items) && Array.isArray(topAppsContainerIDs)) {
      return { ...value, spaces: [...spaces, id, space], topAppsContainerIDs: [...topAppsContainerIDs, profile, favorites],
        items: [...items, unpinned, container(unpinned, { spaceItems: { _0: id } }), pinned, container(pinned, { spaceItems: { _0: id } }), favorites, container(favorites, { topApps: { _0: profile } })] };
    }
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, change(inner)]));
  };
  writeFileSync(sidebarFile, JSON.stringify(change(JSON.parse(readFileSync(sidebarFile, "utf8")))));
};
const goToSpace = async (number: number): Promise<void> => {
  await tell(`tell front window to tell space ${number} to focus`);
  await Bun.sleep(1500);
};
const jsonAt = (path: string): Record<string, unknown> => {
  const value: unknown = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  return isRecord(value) ? value : {};
};

// What Chromium remembers about its profiles between two launches. Only while the app isn't running.
const restarted = async (): Promise<string | undefined> => await start({ keepData: true }).then(() => undefined, (error: unknown) => `it didn't open: ${String(error)}`);
const setProfiles = (known: Readonly<Record<string, Json>>, last: readonly string[], deleted: readonly string[] = []): void => {
  const file = join(userData, "Local State");
  const state = jsonAt(file);
  const profile = isRecord(state.profile) ? state.profile : {};
  writeFileSync(file, JSON.stringify({ ...state, profiles: { ...(isRecord(state.profiles) ? state.profiles : {}), profile_basenames_deleted: deleted },
    profile: { ...profile, last_used: last[0], last_active_profiles: last, info_cache: { ...(isRecord(profile.info_cache) ? profile.info_cache : {}), ...known } } }));
};
const second: Readonly<Record<string, Json>> = { "Profile 1": { name: "Second", is_using_default_name: false } };

// "Delete browsing data" is Chromium's own page. Arc Engine says what it deleted, so ArcMod can delete the same from
// Safari's engine. Arc's own engine doesn't say anything, and neither does Arc Engine up to v0.2.4.
const deletedData = ({ clearDataPage }: Tools): Group => ({ name: "deleted browsing data", run: async (_site, report) => {
  const lastHour = 0, allTime = 4;
  const clear = async (kinds: readonly string[], period: number, leave = false): Promise<string> => {
    await calls(true);
    const page = await clearDataPage();
    if (page === undefined) return "Chromium's page for it didn't open";
    await page.evaluate(`import('chrome://resources/js/cr.js').then(cr=>{const answer=cr.sendWithPromise('clearBrowsingData',${JSON.stringify(kinds.map((kind) => `browser.clear_data.${kind}`))},${period});window.outcome='asked';return answer}).then(()=>{window.outcome='done'},e=>{window.outcome=String(e)});1`);
    const wanted = leave ? /asked|done/ : /done/;
    const outcome = await waitFor(async () => { const now = await page.evaluate("window.outcome"); return typeof now === "string" && wanted.test(now) ? now : undefined; }, 45);
    page.close();
    await closeTab(page.target);
    if (outcome === undefined) return "Chromium didn't delete it";
    await Bun.sleep(1500);
    return (await calls()).filter((entry) => entry.call === "cleared").map((entry) => {
      const hours = typeof entry.since === "number" ? (Date.now() / 1000 - entry.since) / 3600 : 0;
      const since = entry.since === "ever" ? "ever" : Math.abs(hours - 1) < 0.05 ? "the last hour" : `${hours.toFixed(1)} hours`;
      return `${String(entry.profile)}: ${[entry.siteData === true ? "site data" : "", entry.cache === true ? "cache" : ""].filter((kind) => kind !== "").join(" and ") || "nothing"}, ${since}`;
    }).join("; ");
  };
  const expect = async (name: string, kinds: readonly string[], period: number, wanted: string, leave = false): Promise<void> => {
    report(await watch(name, async () => {
      const got = await clear(kinds, period, leave);
      return got === wanted ? undefined : `the engine said "${got}", not "${wanted}"`;
    }));
  };
  await start();
  await expect("the engine reports deleted site data", ["cookies"], allTime, "Default: site data, ever");
  await expect("the engine reports the time range with it", ["cookies"], lastHour, "Default: site data, the last hour");
  await expect("the engine reports a deleted cache", ["cache"], allTime, "Default: cache, ever");
  await expect("the engine reports site data and cache together, once", ["cookies", "cache", "browsing_history"], allTime, "Default: site data and cache, ever");
  // These have nothing to do with a site's own data. Alone they also pass on an engine that never reports.
  for (const [kind, name] of [["browsing_history", "history"], ["download_history", "downloads"], ["form_data", "form entries"], ["site_settings", "site settings"], ["hosted_apps_data", "hosted app data"]] as const) {
    await expect(`the engine says nothing when only ${name} are deleted`.replace("history are", "history is").replace("data are", "data is"), [kind], allTime, "");
  }
  await expect("with hosted app data and cached files, the engine only reports the cache", ["hosted_apps_data", "cache"], allTime, "Default: cache, ever");
  await expect("the engine also reports it when the settings tab closes right away", ["cookies"], allTime, "Default: site data, ever", true);

  const cleared = async (): Promise<string> => (await calls()).filter((entry) => entry.call === "cleared").map((entry) => `${String(entry.profile)} ${String(entry.siteData)} ${String(entry.cache)} ${String(entry.since)}`).join("; ");
  // The record that the engine leaves when the browser quits before it could tell the app.
  const afterQuit = async (profile: string): Promise<string | undefined> => {
    await quit();
    const file = join(userData, profile, "Preferences");
    const settings = jsonAt(file);
    if (Object.keys(settings).length === 0) return `there are no settings for ${profile}`;
    writeFileSync(file, JSON.stringify({ ...settings, arcmod: { browsing_data_cleared: [{ launch: "an earlier one", site_data: true, cache: false, since: "0" }] } }));
    await start({ keepData: true });
    const wanted = `${profile} true false ever`;
    if (!await becomes(cleared, wanted)) return `at the next launch the engine said "${await cleared()}", not "${wanted}"`;
    await quit();
    await start({ keepData: true });
    await Bun.sleep(2000);
    const again = await cleared();
    return again === "" ? undefined : `and again at the launch after that: "${again}"`;
  };
  // `watch` takes a new process for a crash, so the restarts come before it.
  const firstProfile = await afterQuit("Default").catch(String);
  report(await watch("browsing data deleted right before quitting is reported at the next launch, once", async () => firstProfile));
  await quit();
  setProfiles(second, ["Default", "Profile 1"]);
  await useProfile("Profile 1");
  await expect("the engine names the profile whose data was deleted", ["cookies"], allTime, "Profile 1: site data, ever");
  const otherProfile = await afterQuit("Profile 1").catch(String);
  report(await watch("the same after quitting, for another profile", async () => otherProfile));
} });

// A video call, sharing one tab. "Share this tab instead" is a button in the row of another tab in Arc's sidebar, while the
// pointer is on that row.
const offer = async (title: string, press = false): Promise<"offered" | "pressed" | "not offered" | "no row"> => {
  const reply = await probe({ do: "tabRow", title, button: "shareTabButton", press });
  const [row, button, pressed] = [reply?.row, reply?.button, reply?.pressed].map((value) => value === true || value === 1);
  return row !== true ? "no row" : pressed === true ? "pressed" : button === true ? "offered" : "not offered";
};
const sharing: Group = { name: "sharing a tab", run: async (site, report) => {
  // Picks the tab with this title in Chromium's dialog.
  await start({ args: ["--auto-select-tab-capture-source-by-title=shared"] });
  const named = async (name: string): Promise<Tab> => {
    const tab = await openTab(`${site.url}/${name}`);
    await tab.evaluate(`navigator.mediaDevices.setCaptureHandleConfig({handle:'${name}',permittedOrigins:['*']});1`);
    return tab;
  };
  const show = async (name: string): Promise<void> => {
    await tell(`tell front window to tell (first tab whose URL contains "/${name}?") to select`);
    await Bun.sleep(700);
  };
  const [third, shared, call] = [await named("third"), await named("shared"), await named("call")];
  const onScreen = async (): Promise<string> => /\/([a-z]+)\?/.exec(await tell("get URL of active tab of front window"))?.[1] ?? "none";
  const begin = async (surface = "", options = ""): Promise<string> => String(await call.evaluate(`(async()=>{const controller=new CaptureController();${surface};window.track=(await navigator.mediaDevices.getDisplayMedia({video:true,surfaceSwitching:'include',controller${options}})).getVideoTracks()[0];return 'sharing'})().catch(String)`));
  const captured = async (): Promise<unknown> => await call.evaluate("track.readyState==='live'?track.getCaptureHandle()?.handle??'nothing':'ended'");
  const end = async (): Promise<void> => { await call.evaluate("window.track?.stop();1"); await Bun.sleep(700); };
  const fromCall = async (surface = ""): Promise<string | undefined> => {
    await end();
    await show("call");
    await probe({ do: "focus", type: "page" });
    await calls(true);
    const began = await begin(surface);
    if (began !== "sharing") return `the page couldn't share: ${began}`;
    await Bun.sleep(1200);
    return await captured() === "shared" ? undefined : `it shares ${String(await captured())}`;
  };
  report(await watch("a shared tab comes on screen", async () => {
    const problem = await fromCall();
    if (problem !== undefined) return problem;
    return await becomes(onScreen, "shared") ? undefined : `${await onScreen()} is on screen`;
  }));
  report(await watch("a shared tab stays in the background if the page asks for that", async () => {
    const problem = await fromCall("controller.setFocusBehavior('no-focus-change')");
    if (problem !== undefined) return problem;
    return await onScreen() === "call" ? undefined : `${await onScreen()} is on screen`;
  }));
  report(await watch("a shared tab stays in the background while someone types in the command bar", async () => {
    await end();
    await show("call");
    await probe({ do: "press", item: "File > New Tab…" });
    await Bun.sleep(1000);
    const before = await keyboard();
    if (!/Text|Field/.test(before.view)) return `the command bar didn't get the keyboard, ${before.view} has it`;
    const began = await begin();
    await Bun.sleep(1200);
    const [after, shown] = [await keyboard(), await onScreen()];
    await probe({ do: "press", item: "File > New Tab…" });
    if (began !== "sharing") return `the page couldn't share: ${began}`;
    if (shown !== "call") return `${shown} came on screen`;
    return after.view === before.view ? undefined : `the keyboard went from ${before.view} to ${after.view}`;
  }));
  report(await watch("another tab offers to be shared instead, and takes over", async () => {
    const problem = await fromCall();
    if (problem !== undefined) return problem;
    await show("third");
    if (!await becomes(async () => await offer("third"), "offered")) return `there's no button (${await offer("third")}); the engine said "${await said("shareable", "/third")}"`;
    if (await offer("third", true) !== "pressed") return "the button can't be pressed";
    // The button stays on the tab that's shared now, on Arc's own engine too.
    return await becomes(captured, "third") ? undefined : `the page still gets ${String(await captured())}`;
  }));
  report(await watch("the offer goes away when sharing ends", async () => {
    const problem = await fromCall();
    if (problem !== undefined) return problem;
    await show("third");
    if (!await becomes(async () => await offer("third"), "offered")) return "there was no offer, so this checked nothing";
    await end();
    if (!await becomes(async () => await offer("third"), "not offered")) return "the button is still there";
    const heard = await said("shareable", "/third");
    return heard === "yes no" ? undefined : `the engine said "${heard}"`;
  }));
  report(await watch("a tab that the app shows again still hears that sharing ended", async () => {
    const problem = await fromCall();
    if (problem !== undefined) return problem;
    await show("third");
    if (!await becomes(async () => await offer("third"), "offered")) return "there was no offer, so this checked nothing";
    await calls(true);
    await probe({ do: "onPage", page: "/third?", delegateAgain: true });
    await Bun.sleep(500);
    await end();
    return (await said("shareable", "/third")).endsWith("no") ? undefined : `the engine said "${await said("shareable", "/third")}"`;
  }));
  report(await watch("tabs hear nothing about sharing while nothing is shared", async () => {
    await end();
    await calls(true);
    const tab = await named("quiet");
    await probe({ do: "onPage", page: "/quiet?", delegateAgain: true });
    await Bun.sleep(700);
    tab.close();
    await closeTab(tab.target);
    const heard = (await calls()).filter((entry) => entry.call === "shareable");
    return heard.length === 0 ? undefined : `the engine said ${JSON.stringify(heard)}`;
  }));
  report(await watch("asking to share the tab that's shared already changes nothing", async () => {
    const problem = await fromCall();
    if (problem !== undefined) return problem;
    await probe({ do: "onPage", page: "/shared?", send: "shareThisTab" });
    await Bun.sleep(1000);
    return await captured() === "shared" ? undefined : `now the page gets ${String(await captured())}`;
  }));
  // The dialog to choose what to share is Chromium's, on screen for a moment here. Closing it gives the page the
  // keyboard, unless someone types in one of Arc's own text fields.
  report(await watch("the find bar keeps the keyboard when a page's dialog closes", async () => {
    await end();
    await show("call");
    await probe({ do: "focus", type: "page" });
    await probe({ do: "press", item: "Edit > Find > Find…" });
    await Bun.sleep(1000);
    const before = await keyboard();
    if (!/Text|Field/.test(before.view)) return `the find bar didn't get the keyboard, ${before.view} has it`;
    const began = await begin();
    await Bun.sleep(1200);
    const [after, shown] = [await keyboard(), await onScreen()];
    if (began !== "sharing") return `the page couldn't share: ${began}`;
    if (shown !== "call") return `${shown} came on screen`;
    return after.view === before.view ? undefined : `the keyboard went from ${before.view} to ${after.view}`;
  }));
  for (const [had, name] of [[true, "the page has the keyboard again after its dialog"], [false, "the page gets the keyboard after its dialog if nothing else had it"]] as const) {
    // Arc's own engine leaves the keyboard with nobody there. Chromium gives it to the page, so its keys work again.
    if (!had && engineId() === arcsOwnEngine) continue;
    report(await watch(name, async () => {
      await end();
      await show("call");
      await probe({ do: "focus", type: "page" });
      if (!had) await probe({ do: "noKeyboard" });
      const before = await keyboard();
      if ((before.view === pageView) !== had) return `the test began with the keyboard in ${before.view}`;
      const began = await begin("controller.setFocusBehavior('no-focus-change')");
      await Bun.sleep(1200);
      if (began !== "sharing") return `the page couldn't share: ${began}`;
      const { view } = await keyboard();
      return view === pageView ? undefined : `${view} has the keyboard`;
    }));
  }
  report(await watch("the page has the keyboard again after a sign-in question", async () => {
    await end();
    const page = await openTab(`${site.url}/signin`);
    await probe({ do: "focus", type: "page" });
    await page.evaluate("location='/auth';1");
    if (await waitFor(async () => await questions() === "" ? undefined : true, 8) === undefined) return "there was no question";
    if (!(await elements("Cancel", true)).pressed) return `there's no Cancel button: ${await questions()}`;
    if (!await becomes(questions, "")) return "the question is still there";
    await Bun.sleep(700);
    const { view } = await keyboard();
    return view === pageView ? undefined : `${view} has the keyboard`;
  }));
  await end();
  for (const tab of [third, shared, call]) tab.close();
} };

// A page can hide the cursor, as games and maps do. Arc then says how to get it back.
const hiddenCursor: Group = { name: "hidden cursor", run: async (site, report) => {
  await start();
  const notice = async (): Promise<boolean> => await present("Your cursor is hidden");
  const hide = async (page: Page): Promise<string> => {
    await probe({ do: "focus", type: "page" });
    await calls(true);
    return String(await page.evaluate("document.body.requestPointerLock().then(()=>'hidden',String)"));
  };
  const show = async (page: Page): Promise<void> => { await page.evaluate("document.exitPointerLock();1"); };
  report(await watch("a page that hides the cursor gets Arc's notice, and only until the cursor is back", async () => {
    const page = await openTab(`${site.url}/cursor`);
    const hidden = await hide(page);
    if (hidden !== "hidden") return `the page couldn't hide the cursor: ${hidden}`;
    if (!await becomes(notice, true)) return `there's no notice; the engine said "${await said("pointer", "/cursor")}"`;
    await show(page);
    if (!await becomes(async () => await said("pointer", "/cursor"), "yes no")) return `the engine said "${await said("pointer", "/cursor")}"`;
    page.close();
    return await becomes(notice, false) ? undefined : "the notice stayed";
  }));
  report(await watch("a cursor that's back at once leaves no notice", async () => {
    const page = await openTab(`${site.url}/quick`);
    await probe({ do: "focus", type: "page" });
    await calls(true);
    await page.evaluate("document.body.requestPointerLock().then(()=>document.exitPointerLock());1");
    await Bun.sleep(1500);
    const heard = await said("pointer", "/quick");
    page.close();
    if (await notice()) return `the notice stayed; the engine said "${heard}"`;
    return heard === "" || heard === "yes no" ? undefined : `the engine said "${heard}"`;
  }));
  for (const [how, leave] of [
    ["another tab", async (): Promise<void> => { (await openTab(`${site.url}/next`)).close(); }],
    ["closing the tab", async (tab: Tab): Promise<void> => { await closeTab(tab.target); }],
    ["the page moving on", async (tab: Tab): Promise<void> => { await tab.evaluate(`location.href='${site.url}/moved';1`); }],
  ] as const) {
    report(await watch(`the notice goes away with ${how}`, async () => {
      const page = await openTab(`${site.url}/leaves`);
      const hidden = await hide(page);
      if (hidden !== "hidden") return `the page couldn't hide the cursor: ${hidden}`;
      if (!await becomes(notice, true)) return "there was no notice, so this checked nothing";
      await leave(page);
      const gone = await becomes(notice, false);
      const heard = (await calls()).filter((entry) => entry.call === "pointer").map((entry) => entry.yes === true ? "yes" : "no").join(" ");
      page.close();
      return !gone ? "the notice stayed" : heard === "yes no" || (how === "closing the tab" && heard === "yes") ? undefined : `the engine said "${heard}"`;
    }));
  }
} };

// Chromium unloads a tab that wasn't used for a while, and loads it again when its window gets the keyboard. That mustn't
// take the keyboard from the command bar.
const unloadedTab: Group = { name: "unloaded tab", run: async (site, report) => {
  await start();
  report(await watch("an unloaded tab loads again without taking the keyboard from the command bar", async () => {
    const tab = await openTab(`${site.url}/color/20c040?unloaded`);
    tab.close();
    const window = (await keyboard()).number;
    await probe({ do: "press", item: "File > New Tab…" });
    await Bun.sleep(1000);
    const before = await keyboard();
    if (!/Text|Field/.test(before.view)) return `the command bar didn't get the keyboard, ${before.view} has it`;
    const loaded = async (): Promise<string> => {
      const target = (await targets()).find((candidate) => candidate.url.includes("?unloaded"));
      const page = target === undefined ? undefined : await attach(target.webSocketDebuggerUrl, 1500).catch(() => undefined);
      const mark = String(await page?.evaluate("(window.mark??='new')"));
      page?.close();
      return mark;
    };
    await loaded();
    const unloaded = await probe({ do: "onPage", page: "?unloaded", send: "discard" });
    if (unloaded?.found !== true && unloaded?.found !== 1) return "the app has no such page";
    await giveKeyboard();
    await giveKeyboard(before.number);
    if (before.number !== window) await giveKeyboard(window);
    await Bun.sleep(2000);
    const after = await keyboard();
    if (await loaded() !== "new") return "the page never loaded again";
    return after.view === before.view ? undefined : `the keyboard went from ${before.view} to ${after.view}`;
  }));
} };

const numbered: Group = { name: "a name with a hundred copies", run: async (site, report) => {
  await start();
  // Chromium numbers a name up to 100, and then adds the date. It shouldn't ask where to save.
  const copies = ["test.zip", ...Array.from({ length: 100 }, (_, index) => `test (${index + 1}).zip`)];
  for (const name of copies) writeFileSync(join(downloads, name), "old");
  report(await watch("a download whose name has a hundred copies gets another name without a question", async () => {
    const page = await openTab(`${site.url}/hundred`);
    await page.evaluate("location='/file.zip';1");
    const added = await waitFor(() => readdirSync(downloads).find((name) => name.endsWith(".zip") && !copies.includes(name)), 8);
    page.close();
    const asked = await questions();
    if (asked !== "") return `it asks something: ${asked}`;
    if (added === undefined) return "no new file";
    if (copies.some((name) => readFileSync(join(downloads, name), "utf8") !== "old")) return "an older copy was replaced";
    return /^test - \d{4}-\d\d-\d\dT.*\.zip$/.test(added) ? undefined : `the file is called ${added}`;
  }));
} };

// The downloads of an incognito window end with it. Chrome asks first; Arc closes the window without a question. Neither
// does Arc ask where to save them, as Chrome does in incognito.
const incognitoDownload: Group = { name: "incognito download", run: async (site, report) => {
  const download = async (window: number): Promise<string | undefined> => {
    await probe({ do: "press", item: "File > New Incognito Window" });
    if (await waitFor(async () => (await browserWindows()).length > window ? true : undefined, 8) === undefined) return "no incognito window opened";
    await Bun.sleep(1500);
    const page = await openTab(`${site.url}/incognito`);
    await page.evaluate("location='/slow.bin';1");
    await Bun.sleep(1500);
    page.close();
    const asked = await questions();
    return asked === "" ? undefined : `the download asks something: ${asked}`;
  };
  await start();
  report(await watch("an incognito window with a running download closes without a question", async () => {
    const problem = await download(1);
    if (problem !== undefined) return problem;
    await tell("close front window");
    if (!await becomes(async () => (await browserWindows()).length, 1)) {
      const asked = await questions();
      return asked === "" ? "the window is still there" : `it asks whether to close: ${asked}`;
    }
    return await waitFor(async () => (await targets()).some((target) => target.url.includes("/incognito")) ? undefined : true, 5) === true ? undefined : "its page is still running";
  }));
  // Deleting a profile closes its windows from Chromium's side, which does ask the app.
  await start();
  await quit();
  addSpace("Profile 1");
  setProfiles(second, ["Default", "Profile 1"]);
  await start({ keepData: true });
  report(await watch("a profile is deleted although its incognito window is downloading", async () => {
    await goToSpace(2);
    (await openTab(`${site.url}/color/2040c0?second`)).close();
    const problem = await download(1);
    if (problem !== undefined) return problem;
    const profiles = async (): Promise<string> => JSON.stringify((await probe({ do: "safariData", step: "state" }))?.profiles ?? []);
    if (!(await profiles()).includes("Profile 1")) return `the test has no second profile: ${await profiles()}`;
    await probe({ do: "safariData", step: "delete", profile: "Profile 1" });
    if (await waitFor(async () => (await profiles()).includes("Profile 1") ? undefined : true, 10) === undefined) return "the profile is still there";
    const asked = await questions();
    return asked === "" ? undefined : `a question stayed on screen: ${asked}`;
  }));
} };

// Arc restores its tabs without their session storage, so what a page stored has to go at the next launch, also after a
// quit or a crash. Arc's own engine keeps all of it on disk, about as much more after each quit, so this isn't run there.
const sessionStorageFolder = join(userData, "Default/Session Storage");
const kilobytes = (folder: string): number => existsSync(folder)
  ? Math.round(readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).reduce((sum, entry) => sum + statSync(join(entry.parentPath, entry.name)).size, 0) / 1024)
  : 0;
const sessionStorage: Group = { name: "session storage", run: async (site, report) => {
  if (engineId() === arcsOwnEngine) return;
  const sizes: number[] = [];
  const store = async (): Promise<string | undefined> => {
    const page = await openTab(`${site.url}/stores`);
    const stored = await page.evaluate("{const part=new Uint8Array(65000);let all='';for(let i=0;i<12;i++){crypto.getRandomValues(part);all+=btoa(String.fromCharCode(...part))}sessionStorage.setItem('all',all);sessionStorage.getItem('all').length}");
    await Bun.sleep(7000);
    page.close();
    if (stored !== 1_040_016) return `the page couldn't store its data: ${String(stored)}`;
    if (!await quit()) return "the app didn't quit";
    sizes.push(kilobytes(sessionStorageFolder));
    return undefined;
  };
  await start();
  const problems: string[] = [];
  for (const launch of [1, 2, 3, 4]) {
    const problem = await store();
    if (problem !== undefined) problems.push(`launch ${launch}: ${problem}`);
    await start({ keepData: true });
  }
  report(await watch("session storage on disk doesn't grow from quit to quit", () => {
    const [first = 0, ...later] = sizes;
    return Promise.resolve(problems.length > 0 ? problems.join("; ")
      : first < 1000 ? `nothing was written: ${first} KB`
      : Math.max(...later) < first * 1.5 ? undefined : `after each quit: ${sizes.join(", ")} KB`);
  }));
} };

// Arc's app takes pictures of a part of a page.
const pictures: Group = { name: "pictures of a page", run: async (site, report) => {
  await start();
  const quarters = "c02020 20c040 2040c0 c0c020";
  const page = await openTab(`${site.url}/color/808080?picture`);
  await page.evaluate(`document.body.innerHTML='<style>*{margin:0}main{position:fixed;inset:0;display:grid;grid-template:1fr 1fr/1fr 1fr}</style><main>${quarters.split(" ").map((color) => `<i style="background:#${color}"></i>`).join("")}</main>';1`);
  await Bun.sleep(500);
  const size = async (what: string): Promise<number> => Number(await page.evaluate(what));
  const [width, height, scale] = [await size("innerWidth"), await size("innerHeight"), await size("devicePixelRatio")];
  type Picture = { readonly image: boolean; readonly width?: number; readonly height?: number; readonly colors?: readonly string[] };
  const capture = async (address: string, region: readonly number[]): Promise<readonly Picture[]> => {
    const asked = await probe({ do: "capture", page: address, region });
    if (asked?.found !== true && asked?.found !== 1) throw new Error(`the app has no page ${address}`);
    await waitFor(async () => JSON.stringify((await probe({ do: "captured" }))?.answers ?? []) === "[]" ? undefined : true, 5);
    await Bun.sleep(1000);
    return ((await probe({ do: "captured" }))?.answers ?? []) as readonly Picture[];
  };
  // The picture is in the screen's own colors, so this asks which quarter's color is nearest.
  const apart = (one: string, other: string): number => [0, 2, 4].reduce((sum, at) => sum + Math.abs(Number.parseInt(one.slice(at, at + 2), 16) - Number.parseInt(other.slice(at, at + 2), 16)), 0);
  const nearest = (color: string): string => quarters.split(" ").reduce((best, next) => apart(color, next) < apart(color, best) ? next : best);
  const wrong = (answers: readonly Picture[], sides: readonly [number, number], colors: string): string | undefined => {
    const [picture] = answers;
    if (picture === undefined) return "the engine never answered";
    if (answers.length !== 1) return `the engine answered ${answers.length} times`;
    if (!picture.image) return "there was no picture";
    if (Math.abs((picture.width ?? 0) - sides[0] * scale) > 2 || Math.abs((picture.height ?? 0) - sides[1] * scale) > 2) return `it's ${picture.width}x${picture.height}, not ${sides[0] * scale}x${sides[1] * scale}`;
    const corners = (picture.colors ?? []).slice(1);
    return corners.map(nearest).join(" ") === colors ? undefined : `its corners are ${corners.join(" ")}, not ${colors}`;
  };
  report(await watch("a picture of a whole page", async () => wrong(await capture("?picture", [0, 0, width, height]), [width, height], quarters)));
  report(await watch("a picture of a part of a page", async () => wrong(await capture("?picture", [width / 2 + 10, 10, 100, 60]), [100, 60], "20c040 20c040 20c040 20c040")));
  report(await watch("a page that isn't on screen gives no picture, and says so", async () => {
    const other = await openTab(`${site.url}/color/404040?other`);
    await Bun.sleep(500);
    const answers = await capture("?picture", [0, 0, 100, 100]);
    other.close();
    await closeTab(other.target);
    return answers.length !== 1 ? `the engine answered ${answers.length} times` : answers[0]?.image === true ? "there was a picture" : undefined;
  }));
  page.close();
} };

// Which of ArcMod's windows is in front, as extensions and Chromium see it. Up to v0.2.4 that was the oldest one.
const frontWindow = ({ worker }: Tools): Group => ({ name: "front window", run: async (site, report) => {
  await start();
  const extension = { page: await worker() };
  const ask = async (code: string): Promise<string> => String(await extension.page.evaluate(`Promise.resolve(${code}).then(JSON.stringify,String)`));
  const windowOf = async (part: string): Promise<string> => await ask(`chrome.tabs.query({}).then(t=>t.find(x=>(x.url||x.pendingUrl).includes('${part}'))?.windowId??0)`);
  const listen = async (): Promise<void> => { await extension.page.evaluate("globalThis.fronts=[];globalThis.hears??=chrome.windows.onFocusChanged.addListener(id=>fronts.push(id))||1;1"); };
  // The windows it heard of. Between two windows it may hear of "none" for a moment, as in Chrome.
  const heard = async (): Promise<string> => await ask("fronts.filter((id,at)=>id!==-1&&id!==fronts.slice(0,at).findLast(x=>x!==-1)).join(' ')");
  (await openTab(`${site.url}/color/c02020?first`)).close();
  const first = (await keyboard()).number;
  await probe({ do: "press", item: "File > New Window" });
  const second = await waitFor(async () => (await browserWindows()).find((number) => number !== first), 10);
  if (second === undefined) throw new Error("no second window opened");
  await giveKeyboard(second);
  (await openTab(`${site.url}/color/2040c0?second`)).close();
  const [one, two] = [await windowOf("?first"), await windowOf("?second")];
  if (one === two || one === "0" || two === "0") throw new Error(`the test's tabs aren't in two windows (${one} and ${two})`);

  report(await watch("an extension hears which window comes to the front", async () => {
    await giveKeyboard(second);
    await listen();
    for (const number of [first, second, first]) await giveKeyboard(number);
    const wanted = JSON.stringify([one, two, one].join(" "));
    return await becomes(heard, wanted) ? undefined : `it heard ${await heard()}, not ${wanted}`;
  }));
  report(await watch("an extension finds the window in front", async () => {
    for (const [number, id] of [[second, two], [first, one], [second, two]] as const) {
      await giveKeyboard(number);
      const last = await ask("chrome.windows.getLastFocused().then(w=>w.id)");
      if (last !== id) return `window ${id} is in front, and it finds ${last}`;
      const focused = await ask("chrome.windows.getAll().then(all=>all.filter(w=>w.focused).map(w=>w.id).join(' '))");
      if (focused !== JSON.stringify(id)) return `window ${id} is in front, and it's told ${focused} has the focus`;
    }
    return undefined;
  }));
  report(await watch("a tab that an extension opens comes in the window in front", async () => {
    for (const [number, id] of [[first, one], [second, two]] as const) {
      await giveKeyboard(number);
      const made = await ask(`chrome.tabs.create({url:'${site.url}/made-${number}'}).then(t=>t.windowId)`);
      if (made !== id) return `window ${id} is in front, and the tab came in ${made}`;
    }
    return undefined;
  }));
  report(await watch("an extension hears that no window is in front", async () => {
    await giveKeyboard(first);
    await listen();
    await giveKeyboard();
    if (!await becomes(async () => await ask("fronts.at(-1)??0"), "-1")) return `the last it heard is ${await ask("fronts.at(-1)??0")}`;
    const focused = await ask("chrome.windows.getAll().then(all=>all.filter(w=>w.focused).length)");
    if (focused !== "0") return "it's told that a window still has the focus";
    await giveKeyboard(first);
    return await becomes(async () => await ask("fronts.at(-1)??0"), one) ? undefined : "it didn't hear of the window that came back";
  }));
  extension.page.close();
} });

// One window whose Spaces belong to different profiles, so two of Chromium's windows share it.
const twoProfiles = ({ worker }: Tools): Group => ({ name: "two profiles in one window", run: async (site, report) => {
  await start();
  await quit();
  addSpace("Profile 1");
  setProfiles(second, ["Default", "Profile 1"]);
  await start({ keepData: true });
  const page = await worker();
  const ask = async (code: string): Promise<string> => String(await page.evaluate(`Promise.resolve(${code}).then(JSON.stringify,String)`));
  // Its own window, or none (-1) while the window shows the other profile. The `focused` of a window only says whether it
  // has the keyboard, on Arc's own engine too.
  await page.evaluate("globalThis.fronts=[];chrome.windows.onFocusChanged.addListener(id=>fronts.push(id));1");
  const inFront = async (): Promise<string> => await ask("Promise.resolve(fronts.length?fronts.at(-1)!==-1:'nothing')");
  await goToSpace(1);
  (await openTab(`${site.url}/color/c02020?first`)).close();
  await goToSpace(2);
  (await openTab(`${site.url}/color/2040c0?second`)).close();
  // Better than Arc's own engine, which keeps to the window that was made first, so extensions there act on a profile that
  // isn't on screen.
  if (engineId() !== arcsOwnEngine) report(await watch("the Space on screen decides which profile is in front", async () => {
    // Chromium loads the extension in one of the two profiles, and it only sees the tabs of that one.
    const tabs = await ask("chrome.tabs.query({}).then(tabs=>tabs.map(tab=>tab.url).join(' '))");
    const [first, second] = [tabs.includes("?first"), tabs.includes("?second")];
    if (first === second) return `can't tell which profile the extension is in: ${tabs}`;
    const [own, other] = first ? [1, 2] : [2, 1];
    for (const round of [1, 2]) {
      await goToSpace(own);
      if (!await becomes(inFront, "true")) return `round ${round}: with its own Space on screen, the extension last heard ${await inFront()}`;
      await goToSpace(other);
      if (!await becomes(inFront, "false")) return `round ${round}: with the other Space on screen, the extension last heard ${await inFront()}`;
    }
    return undefined;
  }));
  page.close();
  await goToSpace(2);
  await Bun.sleep(1000);
  await quit();
  // As after a session in which no window of the first profile was open at the end.
  setProfiles({}, ["Profile 1"]);
  const broken = await restarted();
  report(await watch("both profiles are back after a restart with only the second one in use", async () => {
    if (broken !== undefined) return broken;
    const warning = await waitFor(async () => (await windows()).some((window) => /Alert|Panel/.test(window.class)) ? true : undefined, 2);
    if (warning === true) return `ArcMod shows a message: ${(await elements("rofile")).found.flatMap((element) => element.texts).join(" ").slice(0, 200)}`;
    for (const [space, address, color] of [[1, "?own-again", "20c040"], [2, "?other-again", "c08020"]] as const) {
      await goToSpace(space);
      const again = await openTab(`${site.url}/color/${color}${address}`);
      const shown = await waitFor(async () => (await shows(color)).some((window) => window.part > 0.4) ? true : undefined, 5);
      again.close();
      if (shown !== true) return `the tab in Space ${space} isn't on screen`;
    }
    const kept = JSON.stringify(jsonAt(sidebarFile)).includes('"directoryBasename":"Profile 1"');
    return kept ? undefined : "the second Space isn't in its own profile any more";
  }));
} });

// The app asks for the profile of every Space at launch, and stops if one isn't loaded. Chromium itself only loads the
// ones in use at the last quit, and so did Arc Engine up to v0.2.4.
const profilesAtLaunch: Group = { name: "profiles at launch", run: async (site, report) => {
  const opens = async (name: string, prepare: () => void, more: () => string | undefined = () => undefined): Promise<void> => {
    await quit();
    prepare();
    const broken = await restarted();
    report(await watch(name, async () => {
      if (broken !== undefined) return broken;
      for (const [space, color] of [[2, "c08020"], [1, "20c040"]] as const) {
        await goToSpace(space);
        const page = await openTab(`${site.url}/color/${color}?launch`);
        const shown = await waitFor(async () => (await shows(color)).some((window) => window.part > 0.4) ? true : undefined, 5);
        page.close();
        if (shown !== true) return `the tab in Space ${space} isn't on screen`;
      }
      return more();
    }));
  };
  await start();
  await opens("the app opens when a Space's profile has lost its folder", () => { addSpace("Profile 1"); setProfiles(second, ["Default"]); },
    () => existsSync(join(userData, "Profile 1")) ? undefined : "the profile has no folder");
  await opens("the app opens when a Space's profile wasn't in use at the last quit", () => setProfiles({}, ["Default"]));
  await opens("the app opens when the first Space's profile wasn't in use at the last quit", () => setProfiles({}, ["Profile 1"]));
  await opens("the app opens with a profile that no Space uses", () => setProfiles({ "Profile 5": { name: "Unused" } }, ["Default"]));
  // Chromium's alert about these holds up the whole app until someone presses OK. Arc's own engine shows none.
  for (const [whose, folder] of [["a Space's profile", "Profile 1"], ["a profile that no Space uses", "Profile 5"], ["the first profile", "Default"]] as const) {
    await opens(`the app opens without a question when ${whose} has damaged settings`, () => {
      setProfiles({}, ["Default"]);
      writeFileSync(join(userData, folder, "Preferences"), "{ damaged");
    }, () => existsSync(join(userData, folder, "Preferences.bad")) ? undefined : "the engine didn't notice the damage, so this checked nothing");
  }
  // As after a crash while the profile was being deleted. Arc's own engine doesn't load it either, but leaves its folder
  // behind, so there this check has nothing to tell the two apart by. Chromium 159 removes the folder, which is right.
  if (engineId() !== arcsOwnEngine) await opens("a profile that was being deleted isn't loaded again", () => {
    mkdirSync(join(userData, "Profile 7"), { recursive: true });
    writeFileSync(join(userData, "Profile 7/Preferences"), "{}");
    setProfiles({ "Profile 7": { name: "Deleted", is_ephemeral: true } }, ["Default"], ["Profile 7"]);
  }, () => existsSync(join(userData, "Profile 7")) ? "its folder is still there" : undefined);
} };

// Chromium's own UI code changes some settings by itself, for a UI that Arc doesn't have. The download bubble did, and so
// each incognito download asked where to save it. The lists were compared with Arc's own engine on 2026-12-22 and 23. A new name
// here means that a Chromium update changes one more: find the code that does it and what it does without Chrome's UI,
// compare with Arc's engine, and only then add the name.
const changedInIncognito: Readonly<Record<string, boolean>> = {
  "download.directory_upgrade": true,
  "settings.a11y.enable_accessibility_image_labels": false,
  "settings.a11y.enable_accessibility_image_labels_opt_in_accepted": false,
  "settings.a11y.enable_ax_tree_fixing": false,
};
// Switches with the value they get.
const switchesChanged: Readonly<Record<string, boolean>> = {
  "accessibility.captions.headless_caption_enabled": false,
  "download.directory_upgrade": true,
  "extensions.alerts.initialized": true,
  "omnibox.keyword_space_triggering_enabled": false,
  "privacy_sandbox.first_party_sets_data_access_allowed_initialized": true,
  "profile.content_settings.exceptions.has_migrated_local_network_access": true,
  "profile.default_content_setting_values.has_migrated_local_network_access": true,
  "safebrowsing.scout_reporting_enabled_when_deprecated": false,
  "safety_hub.unused_site_permissions_revocation.migration_completed": true,
  "saved_tab_groups.did_enable_shared_tab_groups_in_last_session": false,
  "saved_tab_groups.specifics_to_data_migration": true,
  "settings.force_google_safesearch": false,
  "signin.allowed": false,
  "sync.wiped_apps_and_app_settings_data": true,
  "vertical_tabs.collapsed_state": false,
};
// Records, counters, dates and names. Their values differ from run to run, or can hold addresses.
const othersChanged: ReadonlySet<string> = new Set(`
  account_tracker_service_last_update aim_eligibility_service.aim_eligibility_response apps.shortcuts_arch apps.shortcuts_os_version
  apps.shortcuts_version autocomplete.retention_policy_last_version autofill.autofill_ai.opt_in_status autofill.last_version_deduped
  bookmark.storage_computation_last_update commerce_daily_metrics_last_update_time countryid_at_install default_apps_install_state
  domain_diversity.last_reporting_timestamp domain_diversity.last_reporting_timestamp_v4 download.default_directory enterprise_profile_guid
  enterprise_search_aggregator_settings.template_url_data extensions.chrome_url_overrides extensions.last_chrome_version extensions.settings
  gaia_cookie.changed_time gaia_cookie.hash gaia_cookie.last_list_accounts_binary_data gaia_cookie.periodic_report_time_2
  gcm.product_category_for_subtypes google.services.signin_scoped_device_id in_product_help.recent_session_enabled_time
  in_product_help.recent_session_start_times in_product_help.session_last_active_time in_product_help.session_number
  in_product_help.session_start_time intl.selected_languages media.engagement.schema_version media_router.receiver_id_hash_token
  ntp.num_personal_suggestions optimization_guide.hintsfetcher.hosts_successfully_fetched optimization_guide.previously_registered_optimization_types
  profile.avatar_index profile.background_password_check profile.content_settings.exceptions.fedcm_idp_signin
  profile.content_settings.exceptions.local_network_access profile.content_settings.exceptions.media_engagement
  profile.content_settings.exceptions.site_engagement profile.content_settings.pref_version profile.created_by_version profile.creation_time
  profile.exit_type profile.last_engagement_time profile.managed.locally_parent_approved_extensions
  profile.managed.locally_parent_approved_extensions_migration_state profile.managed_configuration.last_hash profile.managed_user_id profile.name
  profile.password_hash_data_list profile_network_context_service.http_cache_finch_experiment_groups safebrowsing.event_timestamps
  safebrowsing.metrics_last_log_time savefile.default_directory schedule_to_flush_to_disk segmentation_platform.client_result_prefs
  segmentation_platform.uma_in_sql_start_time sessions.event_log sessions.session_data_status signin.accounts_metadata_dict
  site_search_settings.template_url_data vertical_tabs.uncollapsed_width web_apps.did_migrate_default_chrome_apps
  web_apps.last_preinstall_synchronize_version webauthn.touchid.metadata_secret
`.trim().split(/\s+/));
type Settings = Readonly<Record<string, boolean | null>>;
const settingsByThemselves: Group = { name: "settings the engine changes", run: async (site, report) => {
  // Arc's own engine is what the lists were compared with. It has no way to ask for them.
  if (engineId() === arcsOwnEngine) return;
  const read = async (): Promise<{ readonly ordinary: Settings; readonly incognito: Settings }> => {
    const reply = await probe({ do: "changedSettings", profile: "Default" }, 10);
    if (!isRecord(reply?.ordinary) || !isRecord(reply.incognito)) throw new Error("the engine doesn't tell its settings");
    return { ordinary: reply.ordinary as Settings, incognito: reply.incognito as Settings };
  };
  const visit = async (path: string): Promise<void> => {
    const page = await openTab(`${site.url}/${path}`);
    await Bun.sleep(1500);
    page.close();
  };
  const openIncognito = async (): Promise<void> => {
    const before = (await browserWindows()).length;
    await probe({ do: "press", item: "File > New Incognito Window" });
    if (await waitFor(async () => (await browserWindows()).length > before ? true : undefined, 8) === undefined) throw new Error("no incognito window opened");
    await visit("incognito");
  };
  const show = (names: readonly string[], settings: Settings): string => names.map((name) => settings[name] === null ? name : `${name} (${String(settings[name])})`).join(", ");
  const unexpected = async (): Promise<{ readonly ordinary: string; readonly incognito: string }> => {
    const { ordinary, incognito } = await read();
    const differs = Object.keys(incognito).filter((name) => incognito[name] !== ordinary[name] && incognito[name] !== changedInIncognito[name] && !othersChanged.has(name));
    const changed = Object.keys(ordinary).filter((name) => !othersChanged.has(name) && ordinary[name] !== switchesChanged[name]);
    return { ordinary: show(changed, ordinary), incognito: show(differs, incognito) };
  };
  for (const [when, options] of [["a new profile", {}], ["a restart", { keepData: true, restore: true }]] as const) {
    if (when === "a restart") await quit();
    await start(options);
    await visit("settings");
    await openIncognito();
    const found = await unexpected().catch((error: unknown) => ({ ordinary: String(error), incognito: String(error) }));
    report(await watch(`the engine changes no other setting by itself (${when})`, async () => found.ordinary === "" ? undefined : `it changed: ${found.ordinary}`));
    report(await watch(`incognito windows change no other setting (${when})`, async () => found.incognito === "" ? undefined : `they changed: ${found.incognito}`));
  }
} };

// Chromium's built-in extensions let Google's sites ask the browser things, and open its features. Arc's own engine has no
// Gemini helper. It does have Google Meet's; ours leaves that out on purpose (engine: arc/DIFF-ALLOWLIST.md).
// A server on this Mac stands in for those sites, so nothing reaches Google.
const googlesHelpers: Group = { name: "helpers for Google's sites", run: async (_site, report) => {
  const [key, certificate] = [join(scratch, "stand-in.key"), join(scratch, "stand-in.pem")];
  output(["/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=stand-in", "-keyout", key, "-out", certificate]);
  const standIn = Bun.serve({ hostname: "127.0.0.1", port: 0, tls: { key: readFileSync(key, "utf8"), cert: readFileSync(certificate, "utf8") },
    fetch: () => new Response("<!doctype html><title>stand-in</title>stand-in", { headers: { "content-type": "text/html" } }) });
  const helpers = [
    ["gemini.google.com", "admccjkmockfdflocgggjfgdacdodkdf", { type: "glicPrivate.getState" }],
    ["www.google.com", "admccjkmockfdflocgggjfgdacdodkdf", { type: "glicPrivate.getState" }],
    ...(engineId() === arcsOwnEngine ? [] : [["meet.google.com", "nkeimhogjdpnpccoofpliimaahmaaome", { method: "cpu.getInfo" }] as const]),
  ] as const;
  const names = helpers.map(([host]) => `MAP ${host} 127.0.0.1:${standIn.port}`).join(",");
  await start({ args: [`--host-resolver-rules=${names},${resolverRules()}`, "--ignore-certificate-errors"] });
  for (const [host, extension, message] of helpers) {
    report(await watch(`a page on ${host} finds no helper`, async () => {
      const page = await openTab(`https://${host}/`);
      const title = await page.evaluate("document.title");
      const answer = await page.evaluate(`globalThis.chrome?.runtime?.sendMessage===undefined?"none":new Promise((tell)=>{setTimeout(()=>tell("none"),5000);chrome.runtime.sendMessage(${JSON.stringify(extension)},${JSON.stringify(message)},(reply)=>tell(chrome.runtime.lastError?"none":"it answered "+JSON.stringify(reply).slice(0,160)))})`);
      page.close();
      return title !== "stand-in" ? `the stand-in didn't open: ${String(title)}` : answer === "none" ? undefined : String(answer);
    }));
  }
  standIn.stop(true);
} };

export const engineGroups = (tools: Tools): readonly Group[] => [frontWindow(tools), twoProfiles(tools), profilesAtLaunch, sharing, hiddenCursor, unloadedTab, numbered, incognitoDownload, settingsByThemselves, googlesHelpers, deletedData(tools), sessionStorage, pictures, appLinks];
