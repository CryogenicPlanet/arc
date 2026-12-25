#!/usr/bin/env bun
// bun tools/live/fairplay/run.ts [part …]   Plays Axinom's public FairPlay test streams in build/ArcModValidation.app.
// First: bun tools/live/fairplay/fetch.ts, and a build with an engine that has FairPlay (see tools/live/run.ts).
// Parts: identity play music elements next break dock ordinary fallback picked change world layers older restore off netflix spotify; and compare and levels, only when asked for, which run
// the same page in Safari's engine too. It asks Axinom's test license server for licenses, and `netflix` opens
// netflix.com's public pages and `spotify` open.spotify.com and its sign-in page, signed out. Pictures go to build/fairplay-tests/.
import { attach, cleanUp, closeTab, logged, openTab, output, pixels, probe, quit, start, stop, targets, tell, waitFor, watch, windows, isRecord, type Page, type Target } from "../harness";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Result } from "../results";
import { seen, serve } from "./server";

const port = 8931;
serve(port);
const safari = `http://127.0.0.1:${port}`, chrome = `http://localhost:${port}`;
const parts = process.argv.slice(2);
const root = join(import.meta.dir, "../../..");
const pictures = join(root, "build/fairplay-tests");
const soundTool = join(pictures, "sound");
if (!["fairplay.cer", "audio.json"].every((file) => existsSync(join(root, "build/fairplay-vectors", file)))) throw new Error("no test streams yet: bun tools/live/fairplay/fetch.ts");
mkdirSync(pictures, { recursive: true });
if (!Bun.spawnSync(["clang", "-fobjc-arc", "-framework", "Foundation", "-framework", "CoreAudio", "-o", soundTool, join(import.meta.dir, "sound.m")]).success) throw new Error("sound.m didn't compile");
const wants = (part: string): boolean => parts.length === 0 || parts.includes(part);
const on = ["--enable-features=ArcFairPlay:test_site/127.0.0.1", "--vmodule=webkit_*=1,external_layer*=1"];
// Nobody clicks in these pages, so Chromium's autoplay rule would keep them from starting.
const sounds = [...on, "--autoplay-policy=no-user-gesture-required"];
const json = (value: unknown): string => JSON.stringify(value);
const say = (name: string, value: unknown): void => console.log(`     ${name}: ${typeof value === "string" ? value : json(value)}`);
const failed: string[] = [], untested: string[] = [];
// The pages say when Axinom's server didn't answer them. If it doesn't answer here either, the check says nothing about the app.
const licenseServer = "https://drm-fairplay-licensing.axprod.net/AcquireLicense";
const serverAnswers = async (): Promise<boolean> => await fetch(licenseServer, { method: "POST", signal: AbortSignal.timeout(8000) }).then((answer) => answer.status < 500, () => false);
// ARCMOD_ONLY="part of a name|another": only those checks.
const only = (process.env.ARCMOD_ONLY ?? "").split("|").filter(Boolean);
const step = async (name: string, run: () => Promise<string | undefined>): Promise<void> => {
  if (only.length > 0 && !only.some((part) => name.includes(part))) return;
  const from = seen.length;
  const ran = await watch(name, run);
  const unanswered = ["pass", "wrong"].includes(ran.outcome) && seen.slice(from).some((r) => r.path === "/echo?no-license-server");
  const result: Result = !unanswered ? ran
    : !await serverAnswers() ? { ...ran, outcome: "untested", detail: "the license server didn't answer" }
    : ran.outcome === "pass" ? ran
    : { ...ran, detail: `${ran.detail}; the page got no answer from the license server, but this program did` };
  if (result.outcome === "untested") untested.push(name); else if (result.outcome !== "pass") failed.push(name);
  console.log(`${result.outcome === "pass" ? "  ok  " : result.outcome.toUpperCase().padEnd(6)} ${name}${result.detail === "" ? "" : ` — ${result.detail}`}`);
};
type State = { t: number; paused: boolean; ready: number; w: number; h: number; frames: number; dropped: number; keys: string[]; spc: number; ckc: number; err: string | null; log: string[]; events: string[] };
const state = async (page: Page): Promise<State> => {
  const value = await page.evaluate("state()");
  if (!isRecord(value)) throw new Error("the page doesn't answer");
  return value as unknown as State;
};
const sound = (): string => output([soundTool]).split("\n").filter((line) => /WebKit|arcmod|browser/i.test(line)).join(" | ");
// macOS's log names the Now Playing entries; ours is the app's own. Another one is from the hidden WebKit page.
const hiddenEntry = (since: number): boolean => output(["/usr/bin/log", "show", "--last", `${Math.max(1, Math.floor((Date.now() - since) / 1000))}s`, "--style", "compact", "--predicate",
  'process == "mediaremoted" AND eventMessage CONTAINS "com.apple.WebKit.GPU/company.thebrowser.Browser.mod.validation" AND eventMessage CONTAINS "isPlaying changed to true"']).includes("isPlaying");
const webContent = (): number[] => output(["pgrep", "-f", "com.apple.WebKit.WebContent"]).split("\n").filter(Boolean).map(Number);
// Both the clock and the frame count have to move.
// The test never clicks, so Chromium's autoplay rule would stop a page that starts itself after a reload.
const reload = async (page: Page) => { await page.send("Page.reload"); await Bun.sleep(1500); await page.evaluate("S.log = S.log.filter((l) => !l.startsWith('go failed')); void document.querySelector('video').play().catch(() => 0)"); };
const moves = async (page: Page, seconds = 4): Promise<string | undefined> => {
  const a = await state(page); await Bun.sleep(seconds * 1000); const b = await state(page);
  say("moved", { t: [a.t, b.t], frames: [a.frames, b.frames], dropped: b.dropped, ready: b.ready });
  // WebKit counts a protected stream's frames when it takes them in, so there the count can stand still.
  const framesOk = b.keys.length > 0 ? b.frames > 0 : seconds < 4 || b.frames - a.frames >= seconds * 10;
  return b.t - a.t < seconds * 0.6 || b.t - a.t > seconds * 1.6 || !framesOk ? `it isn't playing: ${json(b)}` : undefined;
};
const playing = async (page: Page): Promise<string | undefined> => {
  const got = await waitFor(async () => { const s = await state(page); return s.t > 1 || s.err !== null || s.log.some((line) => line.startsWith("go failed")) ? s : undefined; }, 20);
  if (got === undefined || got.t <= 1) return `it didn't start: ${json(await state(page))}`;
  say("state", got);
  return await moves(page);
};
const who = async (page: Page): Promise<Record<string, unknown>> => { const value = await page.evaluate("who()"); return isRecord(value) ? value : {}; };
const picture = async (name: string): Promise<void> => { await probe({ do: "picture", file: join(pictures, `${name}.png`) }); };

try {
  if (wants("identity")) {
    await start({ args: on });
    const list: { name: string; url: string; safari: boolean }[] = [
      { name: "a listed site is Safari from the first request", url: `${safari}/who.html`, safari: true },
      { name: "another site is Chrome", url: `${chrome}/who.html`, safari: false },
      { name: "another site redirecting to a listed one", url: `${chrome}/to?u=${encodeURIComponent(`${safari}/who.html?r1`)}`, safari: true },
      { name: "a listed site redirecting to another one", url: `${safari}/to?u=${encodeURIComponent(`${chrome}/who.html?r2`)}`, safari: false },
    ];
    for (const item of list) await step(item.name, async () => {
      const from = seen.length;
      await tell(`tell front window to make new tab with properties {URL:"${item.url}"}`);
      const target = await waitFor(async () => (await targets()).find((t) => t.url.includes("who.html") && t.url.startsWith(item.safari ? safari : chrome)), 10);
      if (target === undefined) return `no page: ${json((await targets()).map((t) => t.url))}`;
      const page = await attach(target.webSocketDebuggerUrl);
      await waitFor(async () => await page.evaluate("typeof who") === "function" ? true : undefined, 5);
      const found = await who(page);
      say("page", found);
      const requests = seen.slice(from);
      for (const r of requests) say("request", `${r.host} ${r.path} ${/Chrome\//.test(r.ua) ? "Chrome" : "Safari"} hints=${r.hints.slice(0, 60)}`);
      page.close();
      await closeTab(target);
      await Bun.sleep(300);
      for (const r of requests) {
        const wanted = r.host.startsWith("127.0.0.1");
        // The first request of a navigation that starts at the other host and is then sent on is its own site's.
        if (wanted !== !/Chrome\//.test(r.ua) || (wanted && r.hints !== "")) return `wrong identity on ${r.host}${r.path}: ${r.ua} ${r.hints}`;
      }
      const isSafari = !/Chrome\//.test(String(found.ua));
      if (isSafari !== item.safari || (found.vendor === "Apple Computer, Inc.") !== item.safari || (found.uad === true) === item.safari || (found.chrome === "undefined") !== item.safari) return "the page's own answers don't match";
      if ((found.fps === "com.apple.fps") !== item.safari) return `com.apple.fps: ${String(found.fps)}`;
      return /Chrome\//.test(String(found.worker)) === item.safari ? `the worker says ${String(found.worker)}` : undefined;
    });
    await step("the same tab going back and forth between them", async () => {
      const tab = await openTab(`${chrome}/who.html`);
      for (const [base, wanted] of [[safari, true], [chrome, false], [safari, true]] as const) {
        await tab.send("Page.navigate", { url: `${base}/who.html?n` });
        await Bun.sleep(1200);
        const found = await who(tab);
        if (/Chrome\//.test(String(found.ua)) === wanted) return `${base} saw ${String(found.ua)}`;
      }
      await tab.evaluate("history.back()"); await Bun.sleep(1200);
      const back = await who(tab);
      if (!/Chrome\//.test(String(back.ua))) return `going back: ${String(back.ua)}`;
      await tab.evaluate("history.forward()"); await Bun.sleep(1200);
      const forward = await who(tab);
      if (/Chrome\//.test(String(forward.ua))) return `going forward: ${String(forward.ua)}`;
      await closeTab(tab.target);
      return undefined;
    });
    for (const [name, from, to, wanted] of [["to a listed site", chrome, safari, true], ["away from one", safari, chrome, false]] as const) await step(`a page that reloads itself and is redirected ${name}`, async () => {
      await tell(`tell front window to make new tab with properties {URL:"${from}/reload-to?u=${encodeURIComponent(`${to}/who.html?after`)}&n=${Date.now()}"}`);
      const target = await waitFor(async () => (await targets()).find((t) => t.url === `${to}/who.html?after`), 10);
      if (target === undefined) return `it never got there: ${json((await targets()).map((t) => t.url))}`;
      const found = await who(await attach(target.webSocketDebuggerUrl));
      await closeTab(target);
      return /Chrome\//.test(String(found.ua)) === wanted ? `it saw ${String(found.ua)}` : undefined;
    });
    await step("two sites that redirect to each other end in an error page", async () => {
      const from = seen.length;
      await tell(`tell front window to make new tab with properties {URL:"${chrome}/loop"}`);
      await Bun.sleep(5000);
      const count = seen.slice(from).filter((r) => r.path === "/loop").length;
      say("requests", count);
      // Chromium retries an error page after 1 s, 5 s and 30 s, each time with one round of redirects.
      await Bun.sleep(10_000);
      const later = seen.slice(from).filter((r) => r.path === "/loop").length;
      say("requests after 15 s", later);
      for (const t of await targets()) if (t.url.includes("/loop")) await closeTab(t);
      return later > count * 2 || later > 45 ? "it still loops" : count < 2 ? "it didn't start" : undefined;
    });
    for (const [name, base, listed] of [["a listed site", safari, [false, true, false]], ["another site", chrome, [false, false, false]]] as const) await step(`frames in ${name} have one identity each, in requests and in scripts`, async () => {
      const from = seen.length;
      const tab = await openTab(`${base}/frames.html`);
      const found = await tab.evaluate("go()") as Record<string, unknown>[];
      const top = await tab.evaluate("navigator.userAgent");
      await closeTab(tab.target);
      if (/Chrome\//.test(String(top)) === (base === safari)) return `the page itself says ${String(top)}`;
      const wrong = found.flatMap((frame, i) => {
        const request = seen.slice(from).find((r) => r.path.includes(`frame${i}-`));
        const inRequest = !/Chrome\//.test(request?.ua ?? ""), inScript = !/Chrome\//.test(String(frame.ua));
        say(`frame ${i}`, { host: request?.host, inRequest, inScript, hints: request?.hints.slice(0, 40), fps: frame.fps });
        return inRequest === listed[i] && inScript === listed[i] && (request?.hints === "") === listed[i] ? [] : [i];
      });
      return found.length !== 3 ? "a frame didn't answer" : wrong.length > 0 ? `wrong in frame ${wrong.join(", ")}` : undefined;
    });
    await step("a pop-up from another site to a listed one", async () => {
      const tab = await openTab(`${chrome}/who.html`);
      const from = seen.length;
      await tab.evaluate(`void window.open(${json(`${safari}/who.html?pop`)})`);
      await Bun.sleep(2500);
      const request = seen.slice(from).find((r) => r.path.includes("?pop"));
      say("requests", seen.slice(from).map((r) => [r.host, r.path, /Chrome\//.test(r.ua)]));
      const last = seen.slice(from).findLast((r) => r.path.includes("?pop"));
      for (const t of await targets()) if (t.url.includes("who.html")) await closeTab(t);
      return request === undefined ? "no request" : /Chrome\//.test(request.ua) || /Chrome\//.test(last?.ua ?? "") ? "it saw Chrome" : undefined;
    });
  }
  if (wants("play")) {
    await start({ args: on });
    await step("a film's only entry in Now Playing is the app's", async () => {
      const began = Date.now(), tab = await openTab(`${safari}/fair.html`);
      const wrong = await playing(tab); await Bun.sleep(6000); // macOS wants a few seconds of it
      const state = (await probe({ do: "now playing" }))?.state; await closeTab(tab.target);
      return wrong ?? (hiddenEntry(began) ? "the hidden WebKit page has its own entry" : state === 1 ? undefined : `the app's own entry says ${String(state)}`);
    });
    for (const mode of ["sinf", "cenc", "cenc&ks=com.apple.fps.3_0"]) await step(`Axinom's protected H.264 stream plays (${mode})`, async () => {
      const before = webContent();
      const tab = await openTab(`${safari}/fair.html?mode=${mode}`);
      const wrong = await playing(tab);
      say("sound", sound()); say("WebKit processes", webContent().filter((pid) => !before.includes(pid)));
      await picture(`protected-${mode}`);
      await closeTab(tab.target);
      return wrong;
    });
    await step("a clear copy shows its picture the same way, with the page's own caption on top", async () => {
      const tab = await openTab(`${safari}/fair.html?dir=c&mode=clear`);
      const wrong = await playing(tab);
      say("caption pixels", await pixels("ff00ff"));
      await picture("clear");
      await closeTab(tab.target);
      return wrong;
    });
    await step("controls: seek, pause, rate, mute, resize, scroll", async () => {
      const tab = await openTab(`${safari}/fair.html`);
      const wrong = await playing(tab);
      if (wrong !== undefined) return wrong;
      await tab.evaluate("v.currentTime=20"); await Bun.sleep(2500);
      const s = await state(tab); say("after seek", s);
      if (s.t < 20 || s.t > 26) return `the seek landed at ${s.t}`;
      await tab.evaluate("v.currentTime=5"); await Bun.sleep(2000);
      const back = await state(tab); if (back.t < 5 || back.t > 10) return `the seek back landed at ${back.t}`;
      await tab.evaluate("v.pause()"); await Bun.sleep(700);
      const p1 = await state(tab); await Bun.sleep(1200); const p2 = await state(tab);
      say("paused", [p1.t, p2.t, "sound", sound()]);
      if (p1.t !== p2.t || !p2.paused) return "pause didn't hold";
      await tab.evaluate("v.play()");
      const again = await moves(tab); if (again !== undefined) return `after pause: ${again}`;
      await tab.evaluate("document.getElementById('box').style.cssText='width:900px;height:506px;margin:40px'"); await Bun.sleep(500);
      const sized = await moves(tab, 1); if (sized !== undefined) return `after a resize: ${sized}`;
      await tab.evaluate("scrollTo(0,300)"); await Bun.sleep(400); await picture("scrolled"); await tab.evaluate("scrollTo(0,1500)"); await Bun.sleep(1200); await tab.evaluate("scrollTo(0,0)"); await Bun.sleep(300);
      const scrolled = await moves(tab, 1); if (scrolled !== undefined) return `after scrolling: ${scrolled}`;
      await closeTab(tab.target);
      return undefined;
    });
    await step("full screen and back", async () => {
      const tab = await openTab(`${safari}/fair.html?dir=c&mode=clear`);
      const wrong = await playing(tab); if (wrong !== undefined) return wrong;
      await tab.evaluate("document.getElementById('box').requestFullscreen()"); await Bun.sleep(2500);
      say("element", await tab.evaluate("[!!document.fullscreenElement,innerWidth,innerHeight]"));
      say("windows", (await windows()).map((w) => [w.class, w.width, w.height, w.fullScreen]));
      const full = await moves(tab); await picture("fullscreen");
      await tab.evaluate("document.exitFullscreen()"); await Bun.sleep(2000);
      const after = await moves(tab, 1);
      await closeTab(tab.target);
      return full ?? after;
    });
    await step("switching tabs and back", async () => {
      const tab = await openTab(`${safari}/fair.html?dir=c&mode=clear`);
      const wrong = await playing(tab); if (wrong !== undefined) return wrong;
      const other = await openTab(`${chrome}/who.html`); await Bun.sleep(3000);
      say("hidden", (await state(tab)).t); await picture("other-tab");
      await closeTab(other.target); await Bun.sleep(1500);
      const back = await waitFor(async () => await tab.evaluate("document.visibilityState") === "visible" ? true : undefined, 5);
      if (back === undefined) return "the video's tab didn't come back";
      const again = await moves(tab); await picture("back");
      await closeTab(tab.target);
      return again;
    });
    await step("pages can't read protected frames", async () => {
      const tab = await openTab(`${safari}/fair.html`);
      const wrong = await playing(tab); if (wrong !== undefined) return wrong;
      const read = await tab.evaluate(`(async()=>{const c=document.createElement('canvas');c.width=320;c.height=180;const g=c.getContext('2d');const out={};try{g.drawImage(v,0,0,320,180);const d=g.getImageData(0,0,320,180).data;out.lit=d.filter((x,i)=>i%4<3&&x>16).length}catch(e){out.canvas=e.name}
        try{const b=await createImageBitmap(v);g.clearRect(0,0,320,180);g.drawImage(b,0,0);out.bitmap=g.getImageData(0,0,320,180).data.filter((x,i)=>i%4<3&&x>16).length}catch(e){out.bitmapError=e.name}
        try{const f=new VideoFrame(v);out.frame=[f.format,f.codedWidth];try{const buf=new Uint8Array(f.allocationSize());await f.copyTo(buf);out.copied=buf.filter(x=>x>16).length}catch(e){out.copyError=e.name}f.close()}catch(e){out.frameError=e.name}
        try{const s=v.captureStream();out.stream=s.getTracks().map(t=>t.kind+t.readyState)}catch(e){out.streamError=e.name}return out})()`);
      say("canvas", read);
      const shot = await tab.send("Page.captureScreenshot", { format: "png" });
      if (typeof shot.data === "string") await Bun.write(`${import.meta.dir}/cdp-protected.png`, Buffer.from(shot.data, "base64"));
      await closeTab(tab.target);
      return isRecord(read) && ((read.lit as number) > 0 || (read.bitmap as number) > 0 || (read.copied as number) > 0) ? "it read pixels" : undefined;
    });
    await step("what a player asks first", async () => {
      const tab = await openTab(`${safari}/fair.html?wait`);
      say("capabilities", await tab.evaluate(`navigator.mediaCapabilities.decodingInfo({type:'media-source',video:{contentType:'video/mp4; codecs="avc1.640028"',width:1920,height:1080,bitrate:6e6,framerate:24},audio:{contentType:'audio/mp4; codecs="mp4a.40.5"',channels:'2',bitrate:96000,samplerate:48000},keySystemConfiguration:{keySystem:'com.apple.fps.3_0',initDataType:'cenc',video:{robustness:''},audio:{robustness:''}}}).then(i=>[i.supported,i.smooth,i.powerEfficient,!!i.keySystemAccess],e=>String(e))`));
      await closeTab(tab.target);
      return undefined;
    });
  }
  if (wants("music") || wants("elements")) {
    const music = async (page: Page): Promise<Record<string, unknown>> => { const value = await page.evaluate("state()"); return isRecord(value) ? value : {}; };
    const time = async (page: Page): Promise<number> => Number((await music(page)).t);
    // The clock moves as it should, in this track.
    const plays = async (page: Page, track: number, seconds = 3): Promise<string | undefined> => {
      const ready = await waitFor(async () => { const s = await music(page); return s.track === track && s.paused === false && Number(s.t) > 0.5 && Number(s.ready) >= 3 ? s : undefined; }, 15);
      if (ready === undefined) { say("the engine", logged("webkit_").slice(-40)); return `track ${track} didn't start: ${json(await music(page))}`; }
      const from = await time(page); await Bun.sleep(seconds * 1000); const moved = await time(page) - from;
      say(`track ${track}`, { from, moved, keys: ready.keys, sessions: ready.sessions, duration: ready.dur });
      return moved < seconds * 0.7 || moved > seconds * 1.4 ? `track ${track} isn't playing: ${json(await music(page))}` : undefined;
    };
    const audio = async (): Promise<Record<string, unknown>> => await probe({ do: "audio", page: "music.html" }) ?? {};
    const views = async (): Promise<number> => { const answer = await probe({ do: "views", match: "ArcModStreamView" }); return Array.isArray(answer?.views) ? answer.views.length : -1; };
    const question = async () => (await windows()).find((w) => /Alert|Sheet/.test(w.class) && w.title === "");
    if (wants("music")) {
      await start({ args: sounds, settings: { ArcModFairPlay: true, ArcModStreamingTestSite: true } });
    await step("music plays as Spotify's does: its own playlist, new keys for each track", async () => {
      const tab = await openTab(`${safari}/music.html?stream`);
      for (const track of [0, 1, 2, 3]) {
        const wrong = await plays(tab, track); if (wrong !== undefined) return wrong;
        if (!/WebKit/.test(sound())) return `no sound in track ${track}`;
        // Near its end, so that the page goes on by itself.
        const end = Number((await music(tab)).dur);
        if (!(end > 600)) return `track ${track} says it lasts ${end} s`;
        await tab.evaluate(`el.currentTime = ${end - 3}`);
      }
      const next = await plays(tab, 4); const s = await music(tab); await closeTab(tab.target);
      return next ?? (Number(s.keys) < 5 || s.errors !== 0 ? `not every track got its own key: ${json(s)}` : undefined);
    });
    for (const fresh of ["", "&fresh"]) await step(`skipping quickly ends in the last track, without a question${fresh === "" ? "" : " (a new element for each)"}`, async () => {
      const tab = await openTab(`${safari}/music.html?stream${fresh}`);
      const wrong = await plays(tab, 0); if (wrong !== undefined) return wrong;
      for (const track of [1, 2, 3, 4, 5, 6]) { await tab.evaluate(`void play(${track})`); await Bun.sleep(250); }
      const last = await plays(tab, 6); if (last !== undefined) return last;
      // Longer than the engine waits for a license.
      await Bun.sleep(12_000);
      const asked = await question(), moved = await views(), still = await plays(tab, 6, 2);
      await closeTab(tab.target);
      return asked !== undefined ? "it asked" : moved !== 0 ? "it moved to the Safari view" : still;
    });
    await step("seek, pause, volume, mute, and the speaker on its tab", async () => {
      const tab = await openTab(`${safari}/music.html?stream`);
      const wrong = await plays(tab, 0); if (wrong !== undefined) return wrong;
      const loud = await waitFor(async () => (await audio()).audible === true ? true : undefined, 5);
      if (loud !== true) return `the tab shows no speaker: ${json(await audio())}`;
      await tab.evaluate("el.currentTime = 300"); await Bun.sleep(3000);
      const sought = await time(tab); if (sought < 300 || sought > 306) return `the seek landed at ${sought}`;
      await tab.evaluate("el.pause()"); await Bun.sleep(1500);
      const a = await time(tab); await Bun.sleep(1500); const b = await time(tab);
      if (a !== b) return "pause didn't hold";
      const quiet = await waitFor(async () => (await audio()).audible === false ? true : undefined, 6);
      if (quiet !== true) return "paused, the tab still shows a speaker";
      await tab.evaluate("void el.play()"); const again = await plays(tab, 0); if (again !== undefined) return `after pause: ${again}`;
      const { log, sessions } = await music(tab);
      if (sessions !== 1 || !Array.isArray(log) || log.includes("asked again")) return `more than one key request for the track: ${json(log)}`;
      await tab.evaluate("el.volume = 0"); const silent = await waitFor(async () => (await audio()).audible === false ? true : undefined, 6);
      await tab.evaluate("el.volume = 0.03"); const back = await waitFor(async () => (await audio()).audible === true ? true : undefined, 6);
      if (silent !== true || back !== true) return `volume: ${json([silent, back])}`;
      await probe({ do: "audio", page: "music.html", muted: true }); await Bun.sleep(1500);
      const muted = await audio(), going = await plays(tab, 0); say("the tab muted", muted);
      await probe({ do: "audio", page: "music.html", muted: false });
      await closeTab(tab.target);
      return muted.muted !== true ? "the tab wasn't muted" : going;
    });
    await step("a background tab goes on, into the next track too", async () => {
      const tab = await openTab(`${safari}/music.html?stream`);
      const wrong = await plays(tab, 0); if (wrong !== undefined) return wrong;
      const other = await openTab(`${chrome}/who.html`);
      const hidden = await tab.evaluate("document.visibilityState");
      const behind = await plays(tab, 0, 8);
      await tab.evaluate("el.currentTime = el.duration - 3");
      const next = await plays(tab, 1); const speaker = await audio();
      await closeTab(other.target); await closeTab(tab.target);
      return hidden !== "hidden" ? `the tab was ${String(hidden)}` : behind ?? next ?? (speaker.audible === true ? undefined : "no speaker on its tab");
    });
    // What the app tells macOS. A media key itself needs a person: nothing here may send one.
    await step("the app tells macOS which track plays, also after the next one starts", async () => {
        const began = Date.now();
      const tab = await openTab(`${safari}/music.html?stream`);
      const wrong = await plays(tab, 0); if (wrong !== undefined) return wrong;
      const shown = async (title: string): Promise<true | undefined> => (await probe({ do: "now playing" }))?.title === title ? true : undefined;
      const first = await waitFor(async () => await shown("Track 0"), 8); say("Now Playing", await probe({ do: "now playing" }));
      const others = output(["/usr/bin/log", "show", "--last", "20s", "--style", "compact", "--predicate", 'process == "mediaremoted" AND (eventMessage CONTAINS[c] "WebKit" OR eventMessage CONTAINS[c] "arcmod" OR eventMessage CONTAINS[c] "thebrowser")']);
      say("macOS's log", others.split("\n").slice(1).map((line) => line.slice(24, 420)).slice(-14));
      await tab.evaluate("void play(1)");
      const wrongNext = await plays(tab, 1), second = await waitFor(async () => await shown("Track 1"), 8);
      await closeTab(tab.target);
        if (hiddenEntry(began)) return "the hidden WebKit page has its own entry";
      return first !== true ? "it doesn't say Track 0" : wrongNext ?? (second === true ? undefined : "it doesn't say Track 1");
    });
    await step("the next track starts, ten times over, after some seconds of the one before", async () => {
      const tab = await openTab(`${safari}/music.html?stream`);
      for (let track = 0; track < 10; track += 1) {
        const wrong = await plays(tab, track, 6); if (wrong !== undefined) return wrong;
        await tab.evaluate(`void play(${track + 1})`);
      }
      await closeTab(tab.target);
      return undefined;
    });
    await step("60 skips while each track is still loading", async () => {
      const tab = await openTab(`${safari}/music.html?stream`);
      const wrong = await plays(tab, 0); if (wrong !== undefined) return wrong;
      for (let track = 1; track <= 60; track += 1) { await tab.evaluate(`void play(${track})`); await Bun.sleep(track % 3 * 90); }
      const last = await plays(tab, 60, 6), asked = await question(), moved = await views();
      await closeTab(tab.target);
      return last ?? (asked !== undefined ? "it asked" : moved !== 0 ? "it moved to the Safari view" : undefined);
    });
    await step("an unprotected playlist that the page wrote plays too", async () => {
      const tab = await openTab(`${safari}/music.html?stream&clear`);
      const wrong = await plays(tab, 0); await closeTab(tab.target); return wrong;
    });
    // Each could make the hidden WebKit page load something that the page itself may not.
    const media = (line: string, more = ""): string => `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:6\n${more}#EXTINF:6,\n${line}\n#EXT-X-ENDLIST`;
    const hostile: readonly (readonly [string, string])[] = [
      ["a file", media("file:///etc/hosts")],
      ["localhost", media(`${chrome}/hit.mp4`)],
      ["a private address", media("https://10.0.0.1/hit.mp4")],
      ["another site", media("https://example.com/hit.mp4")],
      ["a name without a dot", media("https://router/hit.mp4")],
      ["an address with a password", media("https://a:b@media.axprod.net/hit.mp4")],
      ["a key from the network", media(`${safari}/hit.mp4`, `#EXT-X-KEY:METHOD=AES-128,URI="${safari}/hit-key"\n`)],
      ["another playlist by address", `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n${safari}/hit.m3u8`],
      ["a variable", media("https://media.axprod.net/{$x}", `#EXT-X-DEFINE:NAME="x",VALUE="y"\n`)],
      ["5 MB", media(`${safari}/hit.mp4`, `${"#EXT-X-DISCONTINUITY\n".repeat(250_000)}`)],
    ];
    await start({ args: sounds, settings: { ArcModFairPlay: true, ArcModStreamingTestSite: true } });
    await step("playlists that would load anything else are refused, and nothing is asked for", async () => {
      // One that may load first, to know that a load shows up in the log.
      const good = await openTab(`${safari}/music.html?stream&clear`);
      const wrongGood = await plays(good, 0, 2); if (wrongGood !== undefined) return wrongGood;
      await closeTab(good.target);
      const loaded = (): number => logged("WebKit player relay: load").length, before = loaded();
      if (before === 0) return "the log doesn't show loads";
      const tab = await openTab(`${safari}/music.html?wait`);
      const from = seen.length;
      const wrong: string[] = [];
      for (const [name, text] of hostile) {
        const errors = Number((await music(tab)).refused ?? 0);
        await tab.evaluate(`void raw(${json(text)})`);
        const refused = await waitFor(async () => Number((await music(tab)).refused ?? 0) > errors ? true : undefined, 5);
        if (refused !== true) wrong.push(name);
      }
      const asked = seen.slice(from).filter((r) => r.path.includes("hit"));
      // What the engine said, and whether its hidden page was ever told to load one of them.
      say("the server was asked for", seen.slice(from).map((r) => `${r.host}${r.path}`));
      say("the engine", logged("WebKit playlist:").map((line) => line.slice(line.indexOf("WebKit playlist:"))));
      const loads = loaded() - before; say("loads in the hidden page", { allowed: before, refused: loads });
      await closeTab(tab.target);
      if (loads > 0) return `the hidden page loaded ${loads}`;
      return wrong.length > 0 ? `not refused: ${wrong.join(", ")}` : asked.length > 0 ? `it asked for ${asked.map((r) => r.path).join(", ")}` : undefined;
    });
    await start({ args: sounds, settings: { ArcModFairPlay: true, ArcModStreamingTestSite: true } });
    // WebKit takes any license, and fails where the protected part starts. Spotify then skips on, track after track.
    // Then it asks for the key again. Spotify's player doesn't listen any more, so the engine has to notice by itself.
    for (const [player, query] of [["one that answers each key request", "&again"], ["one that answers only the first, as Spotify's", ""], ["the same, with the key's line before everything, as Spotify writes it", "&keyfirst"]] as const) await step(`tracks that stop after a few seconds, one after another, get the question (${player})`, async () => {
      const tab = await openTab(`${safari}/music.html?stream&answer=bad${query}${query === "&keyfirst" ? "" : "&lead"}&skip`);
      const asked = await waitFor(question, 75); say("page", await music(tab).catch(() => "gone"));
      if (asked === undefined) { await closeTab(tab.target); return "no question"; }
      const pressed = await probe({ do: "button", window: "", title: "Use Safari's Engine" }); say("pressed", pressed);
      const moved = await waitFor(async () => await views() > 0 ? true : undefined, 10);
      await closeTab(tab.target);
      return moved === true ? undefined : "the Safari view never came";
    });
    await step("a track whose start isn't protected plays on into the part that is", async () => {
      const tab = await openTab(`${safari}/music.html?stream&lead`);
      const wrong = await plays(tab, 0, 16); await closeTab(tab.target); return wrong;
    });
    await start({ args: sounds, settings: { ArcModFairPlay: true, ArcModStreamingTestSite: true } }); // it asks once for a site
    await step("no license at all gets the question", async () => {
      const tab = await openTab(`${safari}/music.html?stream&answer=never`);
      const asked = await waitFor(question, 20), moved = await views();
      if (asked !== undefined) await probe({ do: "button", window: "", title: "Not Now" });
      await closeTab(tab.target);
      return asked === undefined ? "no question" : moved !== 0 ? "it moved without asking" : undefined;
    });
  }
    if (wants("elements")) {
      await start({ args: sounds, settings: { ArcModFairPlay: true, ArcModStreamingTestSite: true } });
      await step("a second element that has the next track ready doesn't stop the first", async () => {
        const tab = await openTab(`${safari}/music.html?stream`);
        const wrong = await plays(tab, 0); if (wrong !== undefined) return wrong;
        await tab.evaluate("void second(1)");
        const still = await plays(tab, 0, 8); if (still !== undefined) return `with a second element: ${still}`;
        await tab.evaluate("el.currentTime = 200"); await Bun.sleep(3000);
        const sought = await plays(tab, 0, 3); if (sought !== undefined || await time(tab) < 200) return `after a seek: ${sought ?? await time(tab)}`;
        await tab.evaluate("el.pause()");
        const other = async (): Promise<Record<string, unknown>> => { const value = await tab.evaluate("({t: el2.currentTime, ready: el2.readyState, err: el2.error && el2.error.code})"); return isRecord(value) ? value : {}; };
        const next = await waitFor(async () => Number((await other()).t) > 2 ? true : undefined, 15); say("the second", await other());
        if (next !== true) return "the second never played";
        await closeTab(tab.target);
        return undefined;
      });
      await step("a paused song goes on where it was after another element played", async () => {
        const tab = await openTab(`${safari}/music.html?stream`);
        const wrong = await plays(tab, 0); if (wrong !== undefined) return wrong;
        await tab.evaluate("el.currentTime = 100"); await Bun.sleep(3000);
        const licenses = async (): Promise<number> => { const { log } = await music(tab); return Array.isArray(log) ? log.filter((line) => line === "license 200").length : 0; };
        for (const round of [1, 2]) {
          await tab.evaluate("el.pause()"); const at = await time(tab), had = await licenses();
          await tab.evaluate(`void second(${round})`);
          const other = await waitFor(async () => Number(await tab.evaluate("el2.currentTime")) > 2 ? true : undefined, 15);
          if (other !== true) return `round ${round}: the other element never played`;
          await Bun.sleep(3000);
          const rested = await time(tab); if (Math.abs(rested - at) > 0.5 || (await music(tab)).err !== null) return `round ${round}: it didn't stay at ${at}: ${json(await music(tab))}`;
          const pressed = Date.now(); await tab.evaluate("void el.play().catch(() => 0)");
          const back = await waitFor(async () => await time(tab) > at + 0.2 ? true : undefined, 12), now = await time(tab);
          say(`round ${round}`, { at, now, after: `${Date.now() - pressed} ms`, licenses: await licenses() - had });
          if (back !== true || now > at + 2) return `round ${round}: it went on from ${now} instead of ${at}: ${json(await music(tab))}`;
          const goes = await plays(tab, 0, 12); if (goes !== undefined) return `round ${round}: ${goes}`; // longer than what is loaded without a key
          if (await licenses() - had < 2) return `round ${round}: no new license for the song`;
        }
        await closeTab(tab.target);
        return undefined;
      });
      // In Spotify's page a preview is a second element next to the song's. The page is paused where a real one would be.
      const second = async (page: Page): Promise<{ readonly t: number; readonly err: number | null }> => { const value = await page.evaluate("({t: el2.currentTime, err: el2.error && el2.error.code})"); return isRecord(value) ? { t: Number(value.t), err: typeof value.err === "number" ? value.err : null } : { t: 0, err: null }; };
      await step("a song ends by itself while another element has the next one: no error, and it plays again from its start", async () => {
        const tab = await openTab(`${safari}/music.html?stream&stay`);
        const wrong = await plays(tab, 0); if (wrong !== undefined) return wrong;
        await tab.evaluate("el.currentTime = el.duration - 8"); await Bun.sleep(1500);
        await tab.evaluate("void second(1)");
        const next = await waitFor(async () => (await second(tab)).t > 1 ? true : undefined, 25), ended = await music(tab);
        if (next !== true) return `the other never played: ${json(ended)}`;
        if (ended.err !== null || !Array.isArray(ended.events) || !ended.events.includes("ended")) return `the first didn't just end: ${json(ended)}`;
        await tab.evaluate("el2.pause()"); await Bun.sleep(1500);
        await tab.evaluate("void el.play().catch(() => 0)");
        const again = await plays(tab, 0, 12), s = await music(tab); await closeTab(tab.target);
        return again ?? (s.err !== null || Number(s.t) > 40 ? `it didn't start over: ${json(s)}` : undefined);
      });
      await step("a paused song that can't load again gets an error after 30 seconds, and the other element can go on", async () => {
        const tab = await openTab(`${safari}/music.html?stream`);
        const wrong = await plays(tab, 0); if (wrong !== undefined) return wrong;
        await tab.evaluate("el.pause()"); await tab.evaluate("void second(1)");
        if (await waitFor(async () => (await second(tab)).t > 2 ? true : undefined, 15) !== true) return "the other never played";
        await tab.evaluate("el2.pause()"); await Bun.sleep(1500);
        // Its key session is gone and its page answers no other request, so nothing can bring its key.
        await tab.evaluate("keySessions[0].close()"); const at = Date.now();
        await tab.evaluate("void el.play().catch(() => 0)");
        const told = await waitFor(async () => (await music(tab)).err !== null ? Date.now() - at : undefined, 45); say("told after", told ?? "never");
        if (told === undefined) return "its element was never told";
        const was = (await second(tab)).t; await tab.evaluate("void el2.play().catch(() => 0)");
        const goes = await waitFor(async () => (await second(tab)).t > was + 2 ? true : undefined, 15), other = await second(tab); await closeTab(tab.target);
        return told < 25_000 ? `too soon, after ${told} ms` : goes !== true ? `the other can't go on: ${json(other)}` : undefined;
      });
    }
  }
  // Whether a page's Web Audio (Spotify's levelling) reaches the sound: here, in Safari's engine, and for an ordinary file.
  if (parts.includes("levels")) for (const engine of ["Safari view", "tab"]) {
    await start(engine === "tab" ? { args: sounds } : { settings: { ArcModFairPlay: false, ArcModStreamingTestSite: true } });
    for (const query of ["gain=-40&file", "gain=-40&local", "gain=-40"]) {
      const from = seen.length;
      await tell(`tell front window to make new tab with properties {URL:"${safari}/music.html?stream&report&n=${Date.now()}&${query}"}`);
      const answer = await waitFor(async () => seen.slice(from).find((r) => r.path.startsWith("/report?")), 25);
      say(`${engine} ${query}`, answer === undefined ? "no answer" : decodeURIComponent(answer.path.slice(8)));
      for (const t of await targets()) if (t.url.includes("music.html")) await closeTab(t);
    }
  }
  if (wants("break")) {
    await start({ args: on });
    await step("closing the tab while it plays", async () => {
      for (let i = 0; i < 3; i += 1) {
        const tab = await openTab(`${safari}/fair.html`);
        const wrong = await playing(tab); if (wrong !== undefined) return wrong;
        await closeTab(tab.target); await Bun.sleep(1200);
        if (sound() !== "") { await Bun.sleep(2500); if (/WebKit/.test(sound())) return `still sounds: ${sound()}`; }
      }
      return undefined;
    });
    await step("reloading while it plays", async () => {
      const tab = await openTab(`${safari}/fair.html`);
      const wrong = await playing(tab); if (wrong !== undefined) return wrong;
      await reload(tab);
      const again = await playing(tab); await closeTab(tab.target); return again;
    });
    for (const victim of ["com.apple.WebKit.WebContent", "com.apple.WebKit.GPU"]) await step(`WebKit's process dies while it plays (${victim})`, async () => {
      const before = new Set(output(["pgrep", "-f", victim]).split("\n"));
      const tab = await openTab(`${safari}/fair.html`);
      const wrong = await playing(tab); if (wrong !== undefined) return wrong;
      // The GPU process is shared by the app's WebKit pages, so take the one that makes the sound.
      const mine = victim.endsWith("GPU") ? sound().split("\n").filter((l) => l.includes(victim)).map((l) => l.trim().split(" ")[0] ?? "") : output(["pgrep", "-f", victim]).split("\n").filter((pid) => pid !== "" && !before.has(pid));
      say("ended", mine);
      if (mine.length === 0) return "no process of its own to end";
      for (const pid of mine) process.kill(Number(pid), "SIGKILL");
      await Bun.sleep(2500);
      say("after", await state(tab).catch(String));
      await reload(tab);
      const again = await playing(tab); await closeTab(tab.target); return again === undefined ? undefined : `after a reload: ${again}`;
    });
    await step("Chromium's own GPU process dies while it plays (the sound goes on; the picture needs a reload)", async () => {
      const tab = await openTab(`${safari}/fair.html?dir=c&mode=clear`);
      const wrong = await playing(tab); if (wrong !== undefined) return wrong;
      const pids = output(["pgrep", "-f", "ArcModValidation.app.*--type=gpu-process"]).split("\n").filter(Boolean);
      for (const pid of pids) process.kill(Number(pid), "SIGKILL");
      await Bun.sleep(3500); await picture("after-gpu");
      const again = await moves(tab); await closeTab(tab.target); return again;
    });
  }
  if (wants("dock")) {
    await start({ args: on });
    await step("after a film, close the last window and click the Dock icon", async () => {
      const tab = await openTab(`${safari}/fair.html`);
      const wrong = await playing(tab); if (wrong !== undefined) return wrong;
      await tell("close front window"); await Bun.sleep(4000);
      say("windows", (await windows()).map((w) => w.class)); say("sound", sound());
      if ((await windows()).some((w) => w.class === "Arc.BrowserWindow")) return "the window didn't close";
      await tell("reopen");
      return await waitFor(async () => (await windows()).some((w) => w.class === "Arc.BrowserWindow") ? true : undefined, 8) === true ? undefined : "no window opened";
    });
  }
  // The same page in Safari's engine and in ours, to tell WebKit's own ways from our faults.
  if (parts.includes("compare")) for (const engine of ["Safari view", "tab"]) {
    await start(engine === "tab" ? { args: on } : { settings: { ArcModFairPlay: false, ArcModStreamingTestSite: true } });
    for (const query of ["script=same", "script=other", "script=newkeys", "script=same&refuse=once", "script=other&refuse=x"]) {
      const from = seen.length;
      await tell(`tell front window to make new tab with properties {URL:"${safari}/fair.html?stream&n=${Date.now()}&${query}"}`);
      const answer = await waitFor(async () => seen.slice(from).find((r) => r.path.startsWith("/report?")), 32);
      say(`${engine} ${query}`, answer === undefined ? "no answer" : decodeURIComponent(answer.path.slice(8)));
      for (const t of await targets()) if (t.url.includes("fair.html")) await closeTab(t);
    }
  }
  if (wants("next")) {
    await start({ args: on });
    // As in Safari (see "compare"): a second request for the same key gets no answer, but the ones after it do.
    for (const [name, query, wanted] of [["another key after one session closed", "script=other", []], ["the same key again, then another one", "script=blocked", []], ["the same key with new MediaKeys", "script=newkeys", ["usable"]]] as const) await step(name, async () => {
      const from = seen.length;
      const tab = await openTab(`${safari}/fair.html?${query}`);
      const answer = await waitFor(async () => seen.slice(from).find((r) => r.path.startsWith("/report?")), 32);
      await closeTab(tab.target);
      if (answer === undefined) return "the page never finished";
      const got = JSON.parse(decodeURIComponent(answer.path.slice(8))) as { asking: string; messages: number; keys: string[] };
      say("answer", got);
      return got.asking === "done" && got.messages === 1 && json(got.keys) === json(wanted) ? undefined : "the next session got no request";
    });
  }
  if (wants("ordinary")) {
    await start({ args: on });
    await step("clear video on a listed site, without keys", async () => {
      const tab = await openTab(`${safari}/fair.html?dir=c&mode=none&wait`); await tab.evaluate("void go().catch((e) => note('go failed', e && e.name))");
      const wrong = await playing(tab); await picture("ordinary-listed"); await closeTab(tab.target); return wrong;
    });
    await step("clear video on another site", async () => {
      const tab = await openTab(`${chrome}/fair.html?dir=c&mode=none&wait`); await tab.evaluate("void go().catch((e) => note('go failed', e && e.name))");
      const wrong = await playing(tab); await closeTab(tab.target); return wrong;
    });
    await step("Widevine is still offered and makes keys on another site", async () => {
      // A new profile downloads the module after launch.
      const parts = await openTab("chrome://components");
      const read = async (): Promise<string> => String(await parts.evaluate("[...document.querySelectorAll('.component')].map(c=>c.innerText.replaceAll('\\n',' ')).filter(t=>t.includes('Widevine Content')).join()"));
      await parts.evaluate("[...document.querySelectorAll('.component')].find(c=>c.innerText.includes('Widevine Content'))?.querySelector('button')?.click()");
      const there = await waitFor(async () => /Version: [1-9]/.test(await read()) ? true : undefined, 60);
      say("module", await read()); await closeTab(parts.target);
      if (there !== true) return "the module didn't download, so this says nothing";
      const tab = await openTab(`${chrome}/who.html`);
      const got = await tab.evaluate(`navigator.requestMediaKeySystemAccess('com.widevine.alpha',[{initDataTypes:['cenc'],videoCapabilities:[{contentType:'video/mp4; codecs="avc1.640028"'}]}]).then(a=>a.createMediaKeys()).then(async k=>{const s=k.createSession();return await new Promise(async(r,j)=>{s.onmessage=e=>r('message '+e.message.byteLength);setTimeout(()=>r('no message'),8000);const p=Uint8Array.from(atob('AAAAXHBzc2gAAAAA7e+LqXnWSs6jyCfc1R0h7QAAADwSEDAvgN1BHkiGvKW7H4AYoCQSEDAvgN1BHkiGvKW7H4AYoCQSEDAvgN1BHkiGvKW7H4AYoCRI88aJmwY='),c=>c.charCodeAt(0));s.generateRequest('cenc',p).catch(j)})},e=>'refused '+e)`);
      say("widevine", got); await closeTab(tab.target); return String(got).startsWith("message") ? undefined : String(got);
    });
  }
  if (wants("fallback")) {
    const views = async (): Promise<number> => { const answer = await probe({ do: "views", match: "ArcModStreamView" }); return Array.isArray(answer?.views) ? answer.views.length : -1; };
    const covered = async (): Promise<boolean> => await waitFor(async () => await views() > 0 ? true : undefined, 18) === true;
    await start({ args: on, settings: { ArcModFairPlay: true, ArcModStreamingTestSite: true } });
    await step("a listed site stays in the tab, and moves to the Safari view when WebKit's process dies", async () => {
      const before = new Set(webContent());
      const tab = await openTab(`${safari}/fair.html?stream`);
      const wrong = await playing(tab); if (wrong !== undefined) return wrong;
      if (await views() !== 0) return "it was already in the Safari view";
      const mine = webContent().filter((pid) => !before.has(pid));
      if (mine.length === 0) return "no process of its own to end";
      for (const pid of mine) process.kill(pid, "SIGKILL");
      const moved = await covered(); await picture("fallback");
      await closeTab(tab.target);
      return moved ? undefined : "the Safari view never came";
    });
    await step("a refused license moves it too", async () => {
      const tab = await openTab(`${safari}/fair.html?stream&refuse=pass`);
      const moved = await covered(); say("page", (await state(tab).catch(() => undefined))?.log ?? "gone");
      await closeTab(tab.target);
      return moved ? undefined : "the Safari view never came";
    });
    await start({ args: on, settings: { ArcModFairPlay: true, ArcModStreamingTestSite: true } }); // it asks once for a site
    await step("a player that keeps closing its sessions gets the question, and yes moves it", async () => {
      const tab = await openTab(`${safari}/fair.html?stream&refuse=close`);
      const asked = await waitFor(async () => (await windows()).find((w) => /Alert|Sheet/.test(w.class) && w.title === ""), 14);
      say("page", (await state(tab).catch(() => undefined))?.log ?? "gone");
      if (asked === undefined) { await closeTab(tab.target); return "no question"; }
      if (await views() !== 0) return "it moved without asking";
      const pressed = await probe({ do: "button", window: "", title: "Use Safari's Engine" }); say("pressed", pressed);
      const moved = await covered(); await closeTab(tab.target);
      return moved ? undefined : "the Safari view never came";
    });
    await step("after a yes, the site's next tab that fails gets the question too", async () => {
      const tab = await openTab(`${safari}/fair.html?stream&refuse=close`);
      const asked = await waitFor(async () => (await windows()).find((w) => /Alert|Sheet/.test(w.class) && w.title === ""), 14);
      say("page", (await state(tab).catch(() => undefined))?.log ?? "gone");
      if (asked !== undefined) say("pressed", await probe({ do: "button", window: "", title: "Use Safari's Engine" }));
      const moved = asked !== undefined && await covered(); await closeTab(tab.target);
      return asked === undefined ? "no question" : moved ? undefined : "the Safari view never came";
    });
    await step("a tab that fails while the question is open gets its own once it's shown", async () => {
      const question = async () => (await windows()).find((w) => /Alert|Sheet/.test(w.class) && w.title === "");
      const first = await openTab(`${safari}/fair.html?stream&refuse=close`);
      if (await waitFor(question, 14) === undefined) return "no question for the first";
      const second = await openTab(`${safari}/fair.html?stream&refuse=close`); await Bun.sleep(9000);
      say("the second", (await state(second).catch(() => undefined))?.log ?? "gone");
      say("pressed", await probe({ do: "button", window: "", title: "Use Safari's Engine" }));
      // Another tab comes and goes, so the second is shown again.
      const cover = await openTab(`${chrome}/who.html`); await Bun.sleep(1000); await closeTab(cover.target);
      const asked = await waitFor(question, 8);
      if (asked !== undefined) say("pressed", await probe({ do: "button", window: "", title: "Not Now" }));
      for (const tab of [second, first]) await closeTab(tab.target);
      return asked === undefined ? "no question for the second" : undefined;
    });
    await step("the next tab for that site tries in the tab again", async () => {
      const tab = await openTab(`${safari}/fair.html?stream`);
      const wrong = await playing(tab); const count = await views(); await closeTab(tab.target);
      return wrong ?? (count === 0 ? undefined : "it opened in the Safari view");
    });
    await start({ args: on, settings: { ArcModFairPlay: true, ArcModStreamingTestSite: true } });
    await step("the question's button does what it says, also after another way was picked in Settings meanwhile", async () => {
      const tab = await openTab(`${safari}/fair.html?stream&refuse=close`);
      if (await waitFor(async () => (await windows()).find((w) => /Alert|Sheet/.test(w.class) && w.title === ""), 14) === undefined) return "no question";
      const answer = await probe({ do: "pick way", service: "netflix.com", way: 1 });
      if (answer?.picked !== true && answer?.picked !== 1) return "nothing was picked";
      say("pressed", await probe({ do: "button", window: "", title: "Use Safari's Engine" }));
      const moved = await covered(); await closeTab(tab.target);
      return moved ? undefined : "it isn't in Safari's engine";
    });
    await start({ settings: { ArcModFairPlay: false, ArcModStreamingTestSite: true } });
    await step("switched off, the site opens in the Safari view as before", async () => {
      await tell(`tell front window to make new tab with properties {URL:"${safari}/who.html?stream"}`);
      return await covered() ? undefined : "no Safari view";
    });
  }
  // One way after another, and what someone picked (mods/local/StreamingLayers.m).
  // Each of these parts fits in one turn on the test Mac.
  const views = async (): Promise<number> => { const answer = await probe({ do: "views", match: "ArcModStreamView" }); return Array.isArray(answer?.views) ? answer.views.length : -1; };
  const alert = async () => (await windows()).find((w) => /Alert|Sheet/.test(w.class) && w.title === "");
  const picked = (layer: string): string => `{"netflix.com" = {layer = ${layer}; why = picked; engine = any;};}`;
  // The page's first request, and whether Safari's engine is over it. The page under Safari's engine is Chromium's, and says so.
  const opened = async (wantsSafari: boolean, inView: boolean): Promise<string | undefined> => {
    const from = seen.length;
    await tell(`tell front window to make new tab with properties {URL:"${safari}/who.html?stream"}`);
    const request = await waitFor(async () => seen.slice(from).find((r) => r.path.startsWith("/who.html")), 10); await Bun.sleep(2500);
    const shown = await views(); say("first request", request?.ua); say("Safari views", shown);
    return request === undefined ? "no request" : /Chrome\//.test(request.ua) === wantsSafari ? "the site saw the wrong browser" : (shown > 0) !== inView ? "it plays the wrong way" : undefined;
  };
  const listed = { ArcModFairPlay: true, ArcModStreamingTestSite: true };
  if (wants("picked")) {
    await start({ args: on, settings: { ArcModFairPlay: true } });
    // A service in the engine's list only would see Safari and have no row, no choice and no way on.
    await step("the app knows every service that the engine shows Safari", async () => {
      const lists = await probe({ do: "services" }); say("lists", lists);
      const names = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
      const engine = names(lists?.engine).filter((name) => name !== "127.0.0.1"), missing = engine.filter((name) => !names(lists?.app).includes(name));
      return engine.length === 0 ? "the engine has no list" : missing.length > 0 ? `not in the app: ${missing.join(", ")}` : undefined;
    });
    // The choice was made before this start, so the engine has to hear of it before it has a list of its own.
    for (const [layer, wantsSafari, inView] of [["safari", false, true], ["tab", false, false], ["fairplay", true, false]] as const) {
      await start({ args: sounds, settings: { ...listed, ArcModStreamingServices: picked(layer) } });
      await step(`picked by hand: ${layer}`, async () => await opened(wantsSafari, inView));
    }
  }
  if (wants("change")) {
    await start({ args: sounds, settings: listed });
    await step("a tab that plays goes on after another way is picked, and the next page follows the choice", async () => {
      const tab = await openTab(`${safari}/fair.html?stream`);
      const wrong = await playing(tab); if (wrong !== undefined) return wrong;
      const answer = await probe({ do: "pick way", service: "netflix.com", way: 1 });
      if (answer?.picked !== true && answer?.picked !== 1) return "nothing was picked";
      const stopped = await moves(tab); if (stopped !== undefined) return `the choice stopped it: ${stopped}`;
      // The next film in the same page, with a player and keys of its own.
      await tab.evaluate("(async () => { v.pause(); v.removeAttribute('src'); v.load(); await v.setMediaKeys(null); S.log = []; await go(); })().catch((e) => note('go failed', e && e.name, e && e.message))");
      const next = await playing(tab); await closeTab(tab.target);
      return next !== undefined ? `the next film: ${next}` : await opened(false, false);
    });
    await start({ args: sounds, settings: listed });
    await step("a song that plays goes on after another way is picked, and so does the next one; a reload follows the choice", async () => {
      const tab = await openTab(`${safari}/music.html?stream`);
      const at = async (): Promise<Record<string, unknown>> => { const value = await tab.evaluate("state()"); return isRecord(value) ? value : {}; };
      const plays = async (track: number): Promise<string | undefined> => {
        const ready = await waitFor(async () => { const now = await at(); return now.track === track && now.paused === false && Number(now.t) > 0.5 ? now : undefined; }, 15);
        await Bun.sleep(4000); const later = await at(); say(`track ${track}`, { from: ready?.t, to: later.t, keys: later.keys });
        return ready === undefined ? `track ${track} didn't start: ${json(later)}` : Number(later.t) - Number(ready.t) < 2.5 ? `track ${track} isn't playing: ${json(later)}` : undefined;
      };
      const wrong = await plays(0); if (wrong !== undefined) return wrong;
      await probe({ do: "pick way", service: "netflix.com", way: 3 });
      const stopped = await plays(0); if (stopped !== undefined) return `the choice stopped it: ${stopped}`;
      await tab.evaluate("void play(1)");
      const next = await plays(1); if (next !== undefined) return `the next song: ${next}`;
      if (await views() !== 0) return "it moved to Safari's engine while it played";
      await tell("tell front window to tell active tab to reload");
      const followed = await waitFor(async () => await views() > 0 ? true : undefined, 10);
      await closeTab(tab.target);
      return followed === true ? undefined : "after a reload it isn't in Safari's engine";
    });
  }
  if (wants("world")) {
    await start({ args: sounds, settings: { ...listed, ArcModStreamingServices: picked("safari") } });
    await step("pages in Safari's engine don't see that ArcMod listens", async () => {
      const from = seen.length;
      await tell(`tell front window to make new tab with properties {URL:"${safari}/who.html?stream"}`);
      if (await waitFor(async () => await views() > 0 ? true : undefined, 15) !== true) return "it isn't in Safari's engine";
      await Bun.sleep(1500); await probe({ do: "webkit", script: "fetch('/echo?webkit-' + typeof window.webkit)" });
      const answer = await waitFor(async () => seen.slice(from).find((r) => r.path.startsWith("/echo?webkit-")), 8); say("window.webkit", answer?.path);
      return answer?.path === "/echo?webkit-undefined" ? undefined : "the page sees window.webkit";
    });
    await start({ args: sounds, settings: { ...listed, ArcModStreamingServices: picked("safari") } });
    // The player says when its license was refused. After 8 s without a better one, the last way has failed.
    for (const [name, of, own] of [["another site's player in the page fails: no message about the service", chrome, false], ["the service's own player in a frame fails: it says that nothing worked", safari, true]] as const) await step(name, async () => {
      const from = seen.length;
      await tell(`tell front window to make new tab with properties {URL:"${safari}/embed.html?stream&of=${encodeURIComponent(of)}"}`);
      if (await waitFor(async () => await views() > 0 ? true : undefined, 15) !== true) return "it isn't in Safari's engine";
      if (await waitFor(async () => seen.slice(from).find((r) => r.path === "/echo?update-failed" && !r.ua.includes("Chrome/")), 25) === undefined) return "the frame's license wasn't refused, so this says nothing";
      const told = await waitFor(alert, 14); say("alert", told ?? "none");
      return (told !== undefined) === own ? undefined : own ? "no message" : "it says that nothing worked";
    });
  }
  if (wants("layers")) {
    await start({ args: sounds, settings: { ArcModFairPlay: true, ArcModStreamingTestSite: true } });
    await step("refused in the tab and in Safari's engine, it says that nothing worked, once, and Try Again starts over", async () => {
      const tab = await openTab(`${safari}/fair.html?stream&refuse=pass`);
      if (await waitFor(async () => await views() > 0 ? true : undefined, 25) !== true) return "it never went on to Safari's engine";
      const told = await waitFor(alert, 40); await picture("nothing-worked");
      if (told === undefined) return "it never said so";
      say("alert", told);
      await probe({ do: "button", window: "", title: "Try Again" });
      const back = await waitFor(async () => await views() === 0 ? true : undefined, 6), again = await waitFor(async () => await views() > 0 ? true : undefined, 25);
      await closeTab(tab.target);
      return back !== true ? "Try Again didn't go back to the tab" : again !== true ? "it didn't go through the ways again" : undefined;
    });
    await start({ args: sounds, settings: { ArcModFairPlay: true, ArcModStreamingTestSite: true } });
    await step("a tab that nobody looks at says that nothing worked once it's shown", async () => {
      const tab = await openTab(`${safari}/fair.html?stream&refuse=pass`);
      if (await waitFor(async () => await views() > 0 ? true : undefined, 25) !== true) return "it never went on to Safari's engine";
      const cover = await openTab(`${chrome}/who.html`);
      const early = await waitFor(alert, 30);
      await closeTab(cover.target);
      const told = await waitFor(alert, 5); say("alert", told ?? "none");
      await closeTab(tab.target);
      return early !== undefined ? "it said so over another tab" : told === undefined ? "it never said so" : undefined;
    });
    await start({ args: sounds, settings: { ArcModFairPlay: true, ArcModStreamingTestSite: true } });
    await step("a page that plays in Safari's engine gets no such message", async () => {
      const before = new Set(webContent());
      const tab = await openTab(`${safari}/fair.html?stream`);
      const wrong = await playing(tab); if (wrong !== undefined) return wrong;
      for (const pid of webContent().filter((one) => !before.has(one))) process.kill(pid, "SIGKILL");
      await Bun.sleep(20_000); const told = await alert(); await closeTab(tab.target);
      return told === undefined ? undefined : "it says that nothing worked";
    });
  }
  if (wants("older")) {
    // The old list knew nothing of FairPlay, which has its own switch. The test's arguments would turn it on in the engine.
    for (const fairPlay of [false, true]) {
      await start({ args: fairPlay ? sounds : [], settings: { ...listed, ArcModFairPlay: fairPlay, ArcModStreamingServicesOldLists: `{safari = ("netflix.com", "spotify.com"); kept = ();}`, ArcModSafariStreamingSites: `("spotify.com")`, ArcModChromiumStreamingSites: `("netflix.com")` } });
      await step(`taken off Safari's engine in an older version, it's in the normal tab here too, ${fairPlay ? "with FairPlay if that's switched on" : "as Chrome while FairPlay is off"}`, async () => await opened(fairPlay, false));
    }
    await start({ args: sounds, settings: { ...listed, ArcModSafariStreamingSites: `("netflix.com", "spotify.com")`, ArcModChromiumStreamingSites: `()` } });
    await step("nothing changed in an older version: FairPlay in the tab", async () => await opened(true, false));
  }
  if (wants("restore")) {
    await start({ args: on, restore: true });
    (await openTab(`${safari}/who.html`)).close();
    const again = async (name: string, args: string[], wanted: boolean): Promise<void> => {
      const quitInTime = await quit();
      const from = seen.length;
      await start({ keepData: true, restore: true, args, settings: { ArcModFairPlay: wanted } }); // on unless someone chose otherwise
      await step(name, async () => {
        if (!quitInTime) return "it didn't quit";
        const target = await waitFor(async () => (await targets()).find((t) => t.url.startsWith(`${safari}/who.html`)), 10);
        if (target === undefined) return "the tab didn't come back";
        const page = await attach(target.webSocketDebuggerUrl);
        const found = await who(page);
        const first = seen.slice(from).find((r) => r.path.startsWith("/who.html"));
        say("first request", first); say("page", found.ua);
        if (/Chrome\//.test(String(found.ua)) === wanted || (first !== undefined && /Chrome\//.test(first.ua) === wanted)) return "the wrong identity";
        await page.send("Page.navigate", { url: `${chrome}/who.html?later` }); await Bun.sleep(1500);
        const later = await who(page);
        await page.send("Page.navigate", { url: `${safari}/who.html` }); await Bun.sleep(1500);
        page.close();
        return /Chrome\//.test(String(later.ua)) ? undefined : `the next site saw ${String(later.ua)}`;
      });
    };
    await again("a restored tab is Safari from its first request", on, true);
    await again("switched off, the restored tab is Chrome again", [], false);
    await again("switched on again, it's Safari again", on, true);
  }
  if (wants("off")) {
    await start({ settings: { ArcModFairPlay: false } });
    await step("off: the listed site is Chrome, and com.apple.fps isn't there", async () => {
      const tab = await openTab(`${safari}/who.html`);
      const found = await who(tab); say("page", found); await closeTab(tab.target);
      return !/Chrome\//.test(String(found.ua)) || found.fps === "com.apple.fps" || found.wk !== "none" || found.chrome === "undefined" ? "it changed" : undefined;
    });
  }
  if (wants("netflix")) {
    await start({ args: ["--enable-features=ArcFairPlay"], settings: { ArcModFairPlay: true } });
    await step("Netflix's public pages stay in the tab, as Safari, signed out", async () => {
      await tell(`tell front window to make new tab with properties {URL:"https://www.netflix.com/"}`);
      const target = await waitFor(async () => (await targets()).find((t) => t.type === "page" && t.url.includes("netflix.com")), 15);
      if (target === undefined) return "no page";
      await Bun.sleep(6000);
      const page = await attach(target.webSocketDebuggerUrl);
      const found = await page.evaluate(`(async()=>({url:location.href,title:document.title,ua:navigator.userAgent,vendor:navigator.vendor,chrome:typeof chrome,ready:document.readyState,fps:await navigator.requestMediaKeySystemAccess('com.apple.fps.3_0',[{initDataTypes:['cenc'],videoCapabilities:[{contentType:'video/mp4; codecs="avc1.640028"'}],audioCapabilities:[{contentType:'audio/mp4; codecs="mp4a.40.5"'}]}]).then(a=>a.keySystem,e=>String(e))}))()`);
      say("page", found); await picture("netflix");
      const views = await probe({ do: "views", match: "ArcModStreamView" }); say("Safari's engine over it", views);
      return isRecord(found) && found.vendor === "Apple Computer, Inc." && String(found.fps).startsWith("com.apple.fps") ? undefined : "it isn't set up for FairPlay";
    });
  }
  if (wants("spotify")) {
    await start({ args: ["--enable-features=ArcFairPlay", "--vmodule=webkit_*=1"], settings: { ArcModFairPlay: true } });
    const site = async (url: string): Promise<Page & { readonly target: Target } | string> => {
      await tell(`tell front window to make new tab with properties {URL:"${url}"}`);
      const target = await waitFor(async () => (await targets()).find((t) => t.type === "page" && t.url.startsWith(new URL(url).origin)), 15);
      return target === undefined ? "no page" : { ...await attach(target.webSocketDebuggerUrl), target };
    };
    await step("Spotify's sign-in page shows its form, as Safari, and its reCAPTCHA loads", async () => {
      const page = await site("https://accounts.spotify.com/en/login"); if (typeof page === "string") return page;
      const look = async (): Promise<Record<string, unknown>> => { const value = await page.evaluate(`({url: location.origin + location.pathname, vendor: navigator.vendor, field: !!document.querySelector('input[type=text],input[type=email],input[id*=user]'), button: document.querySelectorAll('button').length, captcha: typeof grecaptcha, scripts: [...document.scripts].map((s) => s.src).filter((u) => u.includes('recaptcha')).map((u) => u.split('?')[0])})`); return isRecord(value) ? value : {}; };
      const there = await waitFor(async () => { const s = await look(); return s.field === true && s.captcha === "object" ? s : undefined; }, 25);
      const last = await look(); say("page", last); await picture("spotify-sign-in"); await closeTab(page.target);
      return last.vendor !== "Apple Computer, Inc." ? "it doesn't see Safari" : there === undefined ? "no form, or no reCAPTCHA" : undefined;
    });
    await step("Spotify's player page is Safari, and its playlists may only name Spotify's hosts", async () => {
      const page = await site("https://open.spotify.com/"); if (typeof page === "string") return page;
      await Bun.sleep(5000);
      const found = await page.evaluate("({vendor: navigator.vendor, keys: typeof WebKitMediaKeys, title: document.title})"); say("page", found);
      const views = await probe({ do: "views", match: "ArcModStreamView" }); await picture("spotify");
      const wrong: string[] = [];
      for (const [host, allowed] of [["audio-fa.scdn.co", true], ["audio-ak-spotify-com.akamaized.net", true], ["example.com", false], ["scdn.co.example.com", false], ["notscdn.co", false], ["10.0.0.1", false]] as const) {
        const before = logged("media from a host that isn't allowed").length;
        await page.evaluate(`new Promise((done) => { const v = document.createElement('video'), s = document.createElement('source'); v.muted = true; const end = () => done(v.error && v.error.code); v.onerror = end; s.onerror = end; setTimeout(end, 4000); s.type = 'application/vnd.apple.mpegurl'; s.src = URL.createObjectURL(new Blob(['#EXTM3U\\n#EXT-X-VERSION:6\\n#EXT-X-TARGETDURATION:6\\n#EXTINF:6,\\nhttps://${host}/arcmod-test.mp4\\n#EXT-X-ENDLIST'], { type: s.type })); v.append(s); v.load(); })`);
        const refused = logged("media from a host that isn't allowed").length > before;
        say(host, refused ? "refused" : "let through");
        if (refused === allowed) wrong.push(host);
        // The next track would be refused too, so the site has to play another way instead of just stopping.
        if (refused && await waitFor(async () => { const over = await probe({ do: "views", match: "ArcModStreamView" }); return Array.isArray(over?.views) && over.views.length > 0 ? true : undefined; }, 8) !== true) wrong.push(`${host} (no Safari view came)`);
      }
      await closeTab(page.target);
      return !isRecord(found) || found.vendor !== "Apple Computer, Inc." || found.keys !== "function" ? "it isn't set up for FairPlay" : Array.isArray(views?.views) && views.views.length > 0 ? "it opened in the Safari view" : wrong.length > 0 ? `wrong for ${wrong.join(", ")}` : undefined;
    });
  }
} finally {
  await stop();
  await cleanUp();
}
console.log(failed.length + untested.length === 0 ? "\nall passed" : `\n${failed.length} failed, ${untested.length} not tested`);
process.exit(failed.length > 0 ? 1 : untested.length > 0 ? 2 : 0);
