// What happens to a filled profile when the Keychain doesn't give the browser its key: the person clicks Deny, or it's
// locked. In ArcMod v0.3.0 one such start deleted every login and turned off extensions loaded from a folder
// (incidents/2026-12-26-refused-keychain-signs-you-out.md). No other check sees this, because test builds have Chromium's
// test key. These starts have the made-up Keychain in keychain.m, never the real one.
import { Database } from "bun:sqlite";
import { createECDH, createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deriveKey, encrypt, TEST_KEY_PASSWORD } from "../oscrypt";
import type { Group } from "./checks";
import { appSaid, ends, isRecord, openTab, probe, quit, scratch, start, stop, tell, userData, waitFor, watch, type Page, type Target } from "./harness";

type Tools = { readonly clearDataPage: () => Promise<Page & { readonly target: Target } | undefined> };

// Chromium 159's cookie database, as ArcMod v0.3.0 saved it. The values changed with version 24: since then each has its
// site's hash in front. Written out here, so that a newer engine still has to open an older one's.
const cookieTable = `CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);
CREATE TABLE cookies(creation_utc INTEGER NOT NULL,host_key TEXT NOT NULL,top_frame_site_key TEXT NOT NULL,name TEXT NOT NULL,value TEXT NOT NULL,encrypted_value BLOB NOT NULL,path TEXT NOT NULL,expires_utc INTEGER NOT NULL,is_secure INTEGER NOT NULL,is_httponly INTEGER NOT NULL,last_access_utc INTEGER NOT NULL,has_expires INTEGER NOT NULL,is_persistent INTEGER NOT NULL,priority INTEGER NOT NULL,samesite INTEGER NOT NULL,source_scheme INTEGER NOT NULL,source_port INTEGER NOT NULL,last_update_utc INTEGER NOT NULL,source_type INTEGER NOT NULL,has_cross_site_ancestor INTEGER NOT NULL);
CREATE UNIQUE INDEX cookies_unique_index ON cookies(host_key, top_frame_site_key, has_cross_site_ancestor, name, path, source_scheme, source_port);`;
type Cookie = { readonly host: string; readonly port?: number; readonly inside?: string };
const writeCookies = (version: 23 | 24, cookies: readonly Cookie[]): void => {
  const file = join(userData, "Default/Cookies");
  for (const end of ["", "-journal"]) rmSync(file + end, { force: true });
  const database = new Database(file, { create: true });
  database.exec(cookieTable);
  for (const [key, value] of [["mmap_status", "-1"], ["version", String(version)], ["last_compatible_version", String(version)]] as const) database.query("INSERT INTO meta VALUES(?,?)").run(key, value);
  const day = 86_400_000_000n;
  const now = (BigInt(Date.now()) + 11_644_473_600_000n) * 1000n; // Chromium counts microseconds since 1601
  for (const { host, port = 443, inside } of cookies) {
    const secure = port === 443 ? 1 : 0;
    const hash = version === 24 ? createHash("sha256").update(host).digest() : Buffer.alloc(0);
    database.query("INSERT INTO cookies VALUES(?,?,?,'login','',?,'/',?,?,0,?,1,1,1,?,?,?,?,1,1)").run(now - day, host, inside ?? "",
      encrypt(deriveKey(TEST_KEY_PASSWORD), Buffer.concat([hash, Buffer.from("kept")])), now + 10n * day, secure, now - day, inside === undefined ? -1 : 0, secure + 1, port, now - day);
  }
  database.close();
};
const savedCookies = (folder = userData): string => {
  const database = new Database(join(folder, "Default/Cookies"), { readonly: true });
  try {
    return (database.query("SELECT host_key AS host, top_frame_site_key AS inside FROM cookies ORDER BY host_key, top_frame_site_key").all() as readonly { host: string; inside: string }[])
      .map(({ host, inside }) => inside === "" ? host : `${host} in ${inside}`).join(", ") || "none";
  } finally {
    database.close();
  }
};
// Made-up payment methods: numbers for testing, by the name on the card. The one IBAN has none.
const cards: Readonly<Record<string, string>> = { "Untouched Card": "4111111111111111", "Retyped Card": "5555555555554444", "Removed Card": "378282246310005" };
const iban = "DE89370400440532013000";
// Whether each is still as it was saved. The same number is always encrypted to the same bytes.
const savedCards = (folder = userData): string => {
  const database = new Database(join(folder, "Default/Web Data"), { readonly: true });
  try {
    const state = (value: Uint8Array | null, saved: string): string => value === null || value.length === 0 ? "EMPTY" : Buffer.from(value).equals(encrypt(deriveKey(TEST_KEY_PASSWORD), Buffer.from(saved))) ? "kept" : "ANOTHER";
    return [
      ...(database.query("SELECT name_on_card AS name, card_number_encrypted AS value FROM credit_cards ORDER BY name_on_card DESC").all() as readonly { name: string; value: Uint8Array | null }[]).map(({ name, value }) => `${name} ${state(value, cards[name] ?? "")}`),
      ...(database.query("SELECT value_encrypted AS value FROM local_ibans").all() as readonly { value: Uint8Array | null }[]).map(({ value }) => `IBAN ${state(value, iban)}`),
    ].join(", ") || "none";
  } finally {
    database.close();
  }
};
const at = (value: unknown, path: string): unknown => path.split(".").reduce<unknown>((inner, key) => isRecord(inner) ? inner[key] : undefined, value);
// A setting that Chromium protects from other programs, once ArcMod has quit.
const protectedSetting = (path: string): unknown => at(JSON.parse(readFileSync(join(userData, "Default/Secure Preferences"), "utf8")), path);

const homepage = "http://127.0.0.1/made-up-homepage";
const filled = join(scratch, "filled-profile");
const restore = async (): Promise<void> => {
  await stop(); // or it goes on writing into the new one
  rmSync(dirname(userData), { recursive: true, force: true });
  cpSync(filled, dirname(userData), { recursive: true, verbatimSymlinks: true });
};
const leave = async (): Promise<void> => { if (!await quit()) throw new Error("ArcMod doesn't quit"); };

export const withoutKeyGroup = ({ clearDataPage }: Tools): Group => ({ name: "without the Keychain's key", run: async (_site, report) => {
  // A site that remembers a login, and tells which one each page was sent. The extension marks the pages it runs in.
  const sent = new Map<string, { readonly login: string; extension?: string }>();
  const count = { pages: 0, push: 0 };
  // Websites' push, which goes through Google's servers. A page with it tells which subscription it has.
  const subscriptions = new Map<string, string>();
  const asked = new Set<string>();
  const pushKey = createECDH("prime256v1").generateKeys("base64url");
  const subscription = async (seconds: number): Promise<string> => {
    const path = `/push-${count.push += 1}`;
    await tell(`tell front window to make new tab with properties {URL:"http://127.0.0.1:${site.port}${path}"}`);
    const has = await waitFor(() => subscriptions.get(path), seconds);
    if (!asked.has(path)) throw new Error(`the page never got to ask for its subscription: ${has ?? "it didn't load"}`);
    return has ?? "no answer";
  };
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => {
    const { pathname, searchParams } = new URL(request.url);
    const page = searchParams.get("page");
    if (page !== null) {
      const known = sent.get(page);
      if (known !== undefined) known.extension = searchParams.get("extension") ?? "";
      return new Response("");
    }
    if (pathname === "/favicon.ico") return new Response(null, { status: 404 });
    if (pathname === "/worker.js") return new Response("", { headers: { "content-type": "text/javascript" } });
    if (pathname.startsWith("/push")) {
      if (searchParams.has("asks")) { asked.add(pathname); return new Response(""); }
      if (searchParams.has("says")) { subscriptions.set(pathname, searchParams.get("says") ?? ""); return new Response(""); }
      // Subscribes on its first visit, and only asks later.
      return new Response(`<title>push</title><script>(async()=>{await navigator.serviceWorker.register('/worker.js');const push=(await navigator.serviceWorker.ready).pushManager;await fetch('?asks');
        const has=await push.getSubscription()??(location.pathname==='/push-1'?await push.subscribe({userVisibleOnly:true,applicationServerKey:'${pushKey}'}):null);return has?.endpoint??'none'})().catch(String).then(says=>fetch('?says='+encodeURIComponent(says)))</script>`, { headers: { "content-type": "text/html" } });
    }
    sent.set(pathname, { login: request.headers.get("cookie") ?? "no login" });
    const login = /^\/(kept|new)-/.exec(pathname)?.[1];
    return new Response("<title>login</title><script>setTimeout(()=>fetch('/told?page='+location.pathname+'&extension='+(document.documentElement.dataset.extension??'no extension')),1000)</script>",
      { headers: { "content-type": "text/html", ...(login === undefined ? {} : { "set-cookie": `login=${login}; Max-Age=864000; Path=/` }) } });
  } });
  const visit = async (what: "kept" | "new" | "see", host = "127.0.0.1"): Promise<string> => {
    const path = `/${what}-${count.pages += 1}`;
    await tell(`tell front window to make new tab with properties {URL:"http://${host}:${site.port}${path}"}`);
    await waitFor(() => sent.get(path)?.extension, 12);
    const seen = sent.get(path);
    return seen?.extension === undefined ? "the page didn't load" : `${seen.login}, ${seen.extension}`;
  };
  const sites: readonly Cookie[] = [{ host: "127.0.0.1", port: site.port ?? 0 }, { host: "localhost", port: site.port ?? 0 }];
  const good = "login=kept, extension runs";

  const says = async (): Promise<string> => {
    const open = (await probe({ do: "controls" }))?.windows;
    if (open === undefined) throw new Error("ArcMod doesn't answer, so it isn't known which alert is open");
    return JSON.stringify(open);
  };
  const alertShows = async (title = "couldn't load your saved logins"): Promise<true | undefined> => (await says()).includes(title) ? true : undefined;
  const press = async (title: string): Promise<boolean> => (await probe({ do: "button", window: "", title }))?.pressed === true;

  const begin = async (keychain: "given" | "refused" | "locked" | "unsaved" | "broken", alert = false, googleUpdates = false): Promise<void> => {
    await start({ keepData: true, debuggingPort: false, googleUpdates, keychain, settings: { ArcModTellAboutLoginsInTests: alert } });
    const answer = appSaid(/made-up Keychain: asked for the key, (gave it|answered -\d+)/)?.[1];
    if (answer === undefined || (answer === "gave it") !== (keychain === "given")) throw new Error(`the start says nothing: the made-up Keychain ${answer ?? "wasn't asked for the key"}`);
  };
  // What a person does in a start without the key: the site signs them in anew, and they choose another search engine.
  const useIt = async (): Promise<string> => {
    const before = await visit("see");
    if (!before.startsWith("no login")) throw new Error(`the start without the key says nothing: a page got ${before}`);
    await visit("new");
    const keyword = (await probe({ do: "otherSearchEngine" }))?.keyword;
    if (typeof keyword !== "string") throw new Error("the search engine couldn't be changed");
    return keyword;
  };
  // The next two starts with the key: Chromium may accept something in the first one and reset it in the second.
  const kept = async (searchEngine: string): Promise<string | undefined> => {
    const wrong: string[] = [];
    for (const nth of ["next", "second"]) {
      await begin("given");
      for (const host of ["127.0.0.1", "localhost"]) {
        const got = await visit("see", host);
        if (got !== good) wrong.push(`${nth} start: ${host} got ${got}`);
      }
      await leave();
      for (const [path, wanted] of [["homepage", homepage], ["extensions.ui.developer_mode", true], ["default_search_provider_data.template_url_data.keyword", searchEngine]] as const) {
        const value = protectedSetting(path);
        if (value !== wanted) wrong.push(`${nth} start: ${path} is ${JSON.stringify(value) ?? "gone"}`);
      }
    }
    await start({ keepData: true });
    return wrong.length === 0 ? undefined : wrong.join("; ");
  };

  try {
    // Fills a profile, with the test key and the debugging port.
    const extension = join(scratch, "login-extension");
    mkdirSync(extension, { recursive: true });
    writeFileSync(join(extension, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "ArcMod login test", version: "1", content_scripts: [{ matches: ["http://127.0.0.1/*", "http://localhost/*"], js: ["mark.js"], run_at: "document_start" }] }));
    writeFileSync(join(extension, "mark.js"), "document.documentElement.dataset.extension='extension runs'");
    await start();
    // Not through the page protocol: such an extension is gone after a restart.
    const extensions = await openTab("chrome://extensions");
    await extensions.evaluate("chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true})");
    extensions.close();
    await probe({ do: "loadExtension", path: extension });
    await Bun.sleep(1500);
    const settings = await openTab("chrome://settings");
    await settings.evaluate(`new Promise(done=>chrome.settingsPrivate.setPref('homepage',${JSON.stringify(homepage)},'',done))`);
    settings.close();
    const payments = await openTab("chrome://settings/payments");
    for (const [name, cardNumber] of Object.entries(cards)) await payments.evaluate(`chrome.autofillPrivate.saveCreditCard(${JSON.stringify({ name, cardNumber, expirationMonth: "12", expirationYear: "2039" })})`);
    await payments.evaluate(`chrome.autofillPrivate.saveIban(${JSON.stringify({ value: iban, nickname: "" })})`);
    payments.close();
    for (const host of ["127.0.0.1", "localhost"]) await visit("kept", host);
    const seen = await visit("see");
    await leave();
    if (seen !== good || protectedSetting("homepage") !== homepage || protectedSetting("extensions.ui.developer_mode") !== true) throw new Error(`the profile wasn't filled: a page got ${seen}, homepage ${String(protectedSetting("homepage"))}`);
    const allCards = "Untouched Card kept, Retyped Card kept, Removed Card kept, IBAN kept";
    if (savedCards() !== allCards) throw new Error(`the profile wasn't filled: its cards are ${savedCards()}`);
    // v0.3.0 saved two checks for each protected setting: an older one, and one that needs the key.
    for (const check of ["homepage", "homepage_encrypted_hash"]) if (typeof protectedSetting(`protection.macs.${check}`) !== "string") throw new Error(`this engine doesn't save ${check} any more, so the profile isn't as v0.3.0 left it`);
    cpSync(dirname(userData), filled, { recursive: true, verbatimSymlinks: true });

    await restore();
    await begin("refused", true);
    report(await watch("refused: ArcMod says why you're signed out, pages go on loading, and Continue ends it for this start", async () => {
      if (await waitFor(alertShows, 8) === undefined) return "no alert";
      const text = await says();
      if (!/wasn't allowed to read them.*Always Allow/.test(text)) return `it says ${text.slice(0, 300)}`;
      if (/"onReturn":"[^"]/.test(text)) return "Return would press a button, and someone may be typing an address when it comes down";
      const focused = /"focusFirst":"([^"]*)"/.exec(text)?.[1];
      if (focused !== "Continue") return `with macOS's keyboard navigation on, Space would press ${focused}`;
      if (appSaid(/started without its Keychain key: not allowed \(-25293\)/) === undefined) return "nothing in the log";
      if (!(await visit("see")).startsWith("no login")) return "a page behind it didn't load";
      if (!await press("Continue")) return "it has no Continue button";
      if (await waitFor(async () => await alertShows() === undefined ? true : undefined, 5) === undefined) return "it stayed open after Continue";
      await Bun.sleep(4000);
      return await alertShows() === undefined ? undefined : "it came back in the same start";
    }));
    report(await watch("refused: logins, protected settings and a loaded extension are there at the next two starts", async () => {
      const searchEngine = await useIt();
      await leave();
      return await kept(searchEngine);
    }));

    await restore();
    await begin("locked", true);
    const locked = { quits: "no alert" as string | undefined };
    report(await watch("locked: logins, protected settings and a loaded extension are there at the next two starts", async () => {
      const shown = await waitFor(alertShows, 8);
      const text = await says();
      const searchEngine = await useIt();
      if (shown === true) {
        const pressed = await press("Quit ArcMod");
        const ended = pressed && await ends();
        locked.quits = !/your Keychain is locked.*Mac's password/.test(text) ? `it says ${text.slice(0, 300)}` : !pressed ? "it has no Quit ArcMod button" : ended ? undefined : "ArcMod didn't quit";
      }
      if (locked.quits !== undefined) await leave();
      return await kept(searchEngine);
    }));
    report(await watch("locked: ArcMod says so, and Quit ArcMod quits", async () => locked.quits));

    const outside = { quits: "no alert" as string | undefined };
    report(await watch("a profile as v0.3.0 saved it keeps them too when its first start is refused", async () => {
      await restore();
      writeCookies(24, sites);
      await begin("refused", true);
      const open = await waitFor(alertShows, 8);
      const searchEngine = await useIt();
      const ended = await quit();
      if (open === true) outside.quits = ended ? undefined : "ArcMod didn't quit";
      if (!ended) throw new Error("ArcMod doesn't quit");
      return await kept(searchEngine);
    }));
    report(await watch("quitting from outside works while the alert is open", async () => outside.quits));

    report(await watch("no key, and none could be saved: ArcMod says that logins won't be kept, and Continue ends it for this start", async () => {
      await restore();
      await begin("unsaved", true);
      const shows = async (): Promise<true | undefined> => await alertShows("couldn't save its key in your Keychain");
      if (await waitFor(shows, 8) === undefined) return "no alert";
      const text = await says();
      if (!/won't be kept after you quit/.test(text) || text.includes("still there")) return `it says ${text.slice(0, 300)}`;
      if (!await press("Continue")) return "it has no Continue button";
      await Bun.sleep(4000);
      return await shows() === undefined ? undefined : "it's still open, or came back";
    }));

    report(await watch("a Keychain with another problem: ArcMod doesn't promise that the logins are still there", async () => {
      await restore();
      await begin("broken", true);
      if (await waitFor(alertShows, 8) === undefined) return "no alert";
      const text = await says();
      return text.includes("couldn't get its key from your Keychain") && !/still there|Always Allow/.test(text) ? undefined : `it says ${text.slice(0, 300)}`;
    }));

    // Chromium deletes a subscription that it can't read, and one that it can't confirm when the site asks for it.
    const unreachable = "the site couldn't subscribe, which needs Google's servers";
    const pushed = await watch("a site's push subscription is there after starts without the key, also if the site asked for it in one", async () => {
      await restore();
      await start({ keepData: true, googleUpdates: true });
      const page = await openTab("chrome://settings/content/notifications");
      await Bun.sleep(1500);
      await page.evaluate(`chrome.send('setCategoryPermissionForPattern',['http://127.0.0.1:${site.port}','','notifications','allow',false])`);
      page.close();
      const first = await subscription(45);
      if (!first.startsWith("https://")) return `${unreachable}: ${first.slice(0, 200)}`;
      const wrong: string[] = [];
      for (const keychain of ["refused", "locked"] as const) {
        await leave();
        await begin(keychain, false, true);
        const during = await subscription(8);
        if (during === "none") wrong.push(`${keychain}: the site was told that it has none`);
        await leave();
        await begin("given", false, true);
        const after = await subscription(20);
        if (after !== first) wrong.push(`the start after ${keychain}: ${after === "none" ? "it's gone" : after.slice(0, 80)}`);
      }
      return wrong.length === 0 ? undefined : wrong.join("; ");
    });
    report(pushed.outcome === "wrong" && pushed.detail.startsWith(unreachable) ? { ...pushed, outcome: "untested" } : pushed);

    const quiet = { wrong: "not reached" as string | undefined };
    report(await watch("a cookie database from before version 24 waits for a start with the key", async () => {
      await restore();
      writeCookies(23, sites);
      await begin("refused");
      const searchEngine = await useIt();
      quiet.wrong = await alertShows() === true ? "it showed" : appSaid(/started without its Keychain key/) === undefined ? "nothing in the log" : undefined;
      await leave();
      return await kept(searchEngine);
    }));
    report(await watch("a test build doesn't show the alert by itself, but logs why", async () => quiet.wrong));

    // Deleting needs Chromium's own pages, and so the debugging port, which the engine opens only for another folder. It
    // doesn't get the key for one either.
    const elsewhere = join(scratch, "other-folder");
    const without = async (read: (folder: string) => string, act: () => Promise<string | undefined>): Promise<{ readonly before: string; readonly after: string; readonly wrong: string | undefined }> => {
      rmSync(elsewhere, { recursive: true, force: true });
      cpSync(userData, elsewhere, { recursive: true, verbatimSymlinks: true });
      for (const name of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) rmSync(join(elsewhere, name), { force: true });
      await start({ keepData: true, keychain: "refused", args: [`--user-data-dir=${elsewhere}`] });
      if (appSaid(/made-up Keychain: in use/) === undefined || !(await visit("see")).startsWith("no login")) throw new Error("the start says nothing: it could read the logins");
      const before = read(elsewhere);
      const wrong = await act();
      await leave();
      const after = read(elsewhere);
      await start();
      return { before, after, wrong };
    };
    const deleting = async (cookies: readonly Cookie[], remove: () => Promise<string | undefined>): ReturnType<typeof without> => {
      await restore();
      writeCookies(24, cookies);
      return await without(savedCookies, remove);
    };
    // With its number typed again, a card is written again. An engine without the key could only write an empty number.
    report(await watch("retyping a saved card or editing an IBAN in Settings keeps their numbers, and removing a card removes it", async () => {
      await restore();
      const { before, after, wrong } = await without(savedCards, async () => {
        const settings = await openTab("chrome://settings/payments");
        const done = await settings.evaluate(`(async()=>{const api=chrome.autofillPrivate,cards=await api.getCreditCardList(),guid=name=>cards.find(card=>card.name===name).guid;
          await api.saveCreditCard({guid:guid('Retyped Card'),name:'Retyped Card',cardNumber:'${cards["Retyped Card"]}',expirationMonth:'11',expirationYear:'2038'});
          const [iban]=await api.getIbanList();await api.saveIban({guid:iban.guid,value:'${iban}',nickname:'edited'});
          await api.removePaymentsEntity(guid('Removed Card'));return 'done'})().catch(String)`);
        await Bun.sleep(1500);
        settings.close();
        return done === "done" ? undefined : `Settings: ${String(done)}`;
      });
      return before !== allCards ? `before it, the file had ${before}` : wrong ?? (after === "Untouched Card kept, Retyped Card kept, IBAN kept" ? undefined : `the file has ${after}`);
    }));
    report(await watch("Delete browsing data also deletes the logins it can't read", async () => {
      const { before, after, wrong } = await deleting(sites, async () => {
        const page = await clearDataPage();
        if (page === undefined) return "Chromium's page for it didn't open";
        await page.evaluate("import('chrome://resources/js/cr.js').then(cr=>cr.sendWithPromise('clearBrowsingData',['browser.clear_data.cookies'],4)).then(()=>{window.outcome='done'},e=>{window.outcome=String(e)});1");
        const outcome = await waitFor(async () => { const now = await page.evaluate("window.outcome"); return typeof now === "string" ? now : undefined; }, 20);
        page.close();
        return outcome === "done" ? undefined : `Chromium didn't delete them: ${outcome ?? "no answer"}`;
      });
      return wrong ?? (before !== "127.0.0.1, localhost" ? `before it, the file had ${before}` : after === "none" ? undefined : `the file still has ${after}`);
    }));
    report(await watch("deleting a site's data in Settings deletes the logins it can't read, and no other site's", async () => {
      const embedded = "embedded.example.net";
      const { before, after, wrong } = await deleting([...sites, { host: "www.example.com" }, { host: ".accounts.example.com" }, { host: ".example.org" }, { host: embedded }, { host: embedded, inside: "https://example.com" }, { host: embedded, inside: "https://example.org" }], async () => {
        const page = await openTab("chrome://settings/content/all");
        await Bun.sleep(2000); // it loads its list
        await page.evaluate(`chrome.send('clearUnpartitionedUsage',['http://127.0.0.1:${site.port}']);chrome.send('clearSiteGroupDataAndCookies',['etld:example.com']);chrome.send('clearPartitionedUsage',['https://${embedded}','etld:example.org'])`);
        await Bun.sleep(2000);
        page.close();
        return undefined;
      });
      const left = `.example.org, ${embedded}, localhost`;
      return wrong ?? (before.split(", ").length !== 8 ? `before it, the file had ${before}` : after === left ? undefined : `the file has ${after}, not ${left}`);
    }));
    // Settings lists the sites whose cookies it knows, so not one with nothing but cookies that it can't read.
    report(await watch("Delete all data in Settings also deletes the logins of sites that it can't list", async () => {
      const { before, after, wrong } = await deleting([...sites, { host: "www.example.com" }, { host: "embedded.example.net", inside: "https://example.org" }], async () => {
        await visit("new"); // so that the list isn't empty
        const page = await openTab("chrome://settings/content/all");
        await Bun.sleep(2000); // it loads its list
        const find = "const find=(selector,from=document)=>{for(const each of from.querySelectorAll('*')){if(each.matches(selector))return each;const inside=each.shadowRoot&&find(selector,each.shadowRoot);if(inside)return inside}};";
        const listed = await page.evaluate(`(()=>{${find}return find('all-sites')?.filteredList_.map(group=>group.displayName).join()??'no list'})()`);
        await page.evaluate(`(()=>{${find}find('#clearAllButton cr-button').click()})()`);
        await Bun.sleep(1000);
        const confirmed = await page.evaluate(`(()=>{${find}const button=find('all-sites').shadowRoot.querySelector('cr-dialog[open] .action-button');button?.click();return button!==null})()`);
        await Bun.sleep(2000);
        page.close();
        return confirmed !== true ? "Settings didn't ask to confirm" : String(listed).includes("example") ? `the site is in the list (${String(listed)}), so this proves nothing` : undefined;
      });
      return wrong ?? (before.split(", ").length !== 4 ? `before it, the file had ${before}` : after === "none" ? undefined : `the file still has ${after}`);
    }));
  } finally {
    await site.stop(true);
  }
} });
