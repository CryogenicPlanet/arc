#!/usr/bin/env bun
// End-to-end check with throwaway browsers: a test site signs up and signs in through the bridge, and verifies
// the signatures. The helper side is Chrome for Testing with a virtual authenticator, so nobody is prompted.
//   bun passkeys/bridge.live-test.ts [--arcmod-port <CDP port of an ArcMod agent build> --arcmod-data <folder>]
// --arcmod-data is where that build looks for NativeMessagingHosts: its "User Data" folder on Arc Engine. Arc's own
// engine uses ~/Library/Application Support/Google/Chrome, so start it with CFFIXED_USER_HOME set to a scratch home.
// Without --arcmod-port, a second Chrome for Testing stands in for ArcMod.
import { strict as assert } from "node:assert";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { extensionPath, install } from "../tools/passkeys";

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === "object" && value !== null;
const flag = (name: string): string | undefined => { const i = Bun.argv.indexOf(name); return i < 0 ? undefined : Bun.argv[i + 1]; };
const until = async <T>(what: string, probe: () => T | undefined | Promise<T | undefined>, ms = 15_000): Promise<T> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await Promise.resolve(probe()).catch(() => undefined);
    if (value !== undefined) return value;
    await Bun.sleep(100);
  }
  throw new Error(`timed out: ${what}`);
};

class Browser {
  private next = 1;
  private readonly calls = new Map<number, { resolve: (value: Json) => void; reject: (error: Error) => void }>();
  readonly events: ((method: string, params: Json, session: string | undefined) => void)[] = [];
  private constructor(private readonly socket: WebSocket) {
    socket.onmessage = ({ data }) => {
      const message: unknown = JSON.parse(String(data));
      if (!isJson(message)) return;
      if (typeof message.id === "number") {
        const call = this.calls.get(message.id);
        this.calls.delete(message.id);
        if (isJson(message.error)) call?.reject(new Error(String(message.error.message)));
        else call?.resolve(isJson(message.result) ? message.result : {});
      } else for (const event of this.events) event(String(message.method), isJson(message.params) ? message.params : {}, typeof message.sessionId === "string" ? message.sessionId : undefined);
    };
  }
  static async connect(port: number): Promise<Browser> {
    const url = await until(`CDP on ${port}`, async () => {
      const version: unknown = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      return isJson(version) ? String(version.webSocketDebuggerUrl) : undefined;
    });
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    return new Browser(socket);
  }
  send(method: string, params: Json = {}, sessionId?: string): Promise<Json> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      const timer = setTimeout(() => { if (this.calls.delete(id)) reject(new Error(`${method} didn't finish`)); }, 30_000);
      timer.unref();
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    });
  }
  /** Prints what the page logs, including why the bridge wasn't used. */
  async open(url: string): Promise<(expression: string) => Promise<unknown>> {
    const { targetId } = await this.send("Target.createTarget", { url });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    this.events.push((method, params, session) => {
      if (method === "Runtime.consoleAPICalled" && session === sessionId && Array.isArray(params.args)) console.log("page:", ...params.args.filter(isJson).map((arg) => arg.value));
    });
    await this.send("Runtime.enable", {}, String(sessionId));
    // ArcMod runs in the background, where its window may be covered and the page count as hidden.
    await this.send("Emulation.setFocusEmulationEnabled", { enabled: true }, String(sessionId));
    return async (expression) => {
      const { result, exceptionDetails } = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }, String(sessionId));
      if (exceptionDetails !== undefined) throw new Error(JSON.stringify(exceptionDetails));
      return isJson(result) ? result.value : undefined;
    };
  }
}

const temporary = mkdtempSync(join(tmpdir(), "amp-"));
const playwright = join(homedir(), "Library/Caches/ms-playwright");
const build = readdirSync(playwright).filter((name) => /^chromium-\d+$/.test(name)).sort((a, b) => Number(a.slice(9)) - Number(b.slice(9))).at(-1);
if (build === undefined) throw new Error("install Chrome for Testing first: bunx playwright install chromium");
const chromium = join(playwright, build, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const arcmodPort = flag("--arcmod-port");
const layout = {
  directory: join(temporary, "bridge"),
  userData: [join(temporary, "chrome"), flag("--arcmod-data") ?? join(temporary, "arcmod")] as const,
  background: true,
};
const processes: Bun.Subprocess[] = [];
const launch = (data: string, port: number, extension: string): void => {
  processes.push(Bun.spawn([chromium, "--headless=new", "--no-first-run", "--use-mock-keychain", `--user-data-dir=${data}`, `--remote-debugging-port=${port}`,
    "--disable-features=DisableLoadExtensionCommandLineSwitch", "--enable-unsafe-extension-debugging", `--load-extension=${extension}`, "about:blank"],
    { stdout: "ignore", stderr: "ignore" }));
};

// The test site. Its robots.txt is a 404, the usual case for small sites.
const site = Bun.serve({ port: 0, hostname: "localhost", fetch: (request) => new URL(request.url).pathname === "/login"
  ? new Response("<!doctype html><title>test site</title><h1>Test site</h1>", { headers: { "content-type": "text/html" } })
  : new Response("not found", { status: 404 }) });
const origin = `http://localhost:${site.port}`;
const passed = (what: string): void => console.log(`ok   ${what}`);

try {
  await install(layout);
  launch(layout.userData[0], 19_471, extensionPath(layout, "chrome"));
  const helper = await Browser.connect(19_471);
  // Every helper window gets an authenticator holding the passkeys created so far.
  const passkeys: Json[] = [];
  let approve = true;
  const windows = { opened: 0, open: new Set<string>() };
  helper.events.push((method, params, session) => {
    if (method === "Target.attachedToTarget" && isJson(params.targetInfo)) {
      const child = String(params.sessionId);
      const isPage = params.targetInfo.type === "page";
      if (isPage) { windows.opened++; windows.open.add(child); }
      void (async () => {
        if (isPage) {
          await helper.send("WebAuthn.enable", {}, child);
          const { authenticatorId } = await helper.send("WebAuthn.addVirtualAuthenticator", { options: {
            protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: approve,
          } }, child);
          for (const credential of passkeys) await helper.send("WebAuthn.addCredential", { authenticatorId, credential }, child);
        }
        await helper.send("Runtime.runIfWaitingForDebugger", {}, child);
      })().catch((error: unknown) => console.error("helper window setup:", error));
    }
    if (method === "Target.detachedFromTarget") windows.open.delete(String(params.sessionId));
    if (method === "WebAuthn.credentialAdded" && isJson(params.credential) && session !== undefined) passkeys.push(params.credential);
  });
  await helper.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  // Forget the tab Chrome started with; only helper windows count.
  await Bun.sleep(500);
  windows.opened = 0;
  windows.open.clear();

  if (arcmodPort === undefined) launch(layout.userData[1], 19_472, extensionPath(layout, "arcmod"));
  const arcmod = await Browser.connect(Number(arcmodPort ?? 19_472));
  if (arcmodPort !== undefined) await arcmod.send("Extensions.loadUnpacked", { path: extensionPath(layout, "arcmod") });
  await until("helper socket", () => Bun.file(join(layout.directory, "helper-installed")).exists().then((yes) => yes || undefined));

  const page = await arcmod.open(`${origin}/login`);
  await until("the page's passkey functions", async () => (await page(`document.title === "test site" && !String(navigator.credentials.get).includes("native code")`)) === true || undefined);
  assert.equal(await page(`PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()`), true);
  passed("the site sees that passkeys are available");

  const signUp = `(async () => {
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const made = await navigator.credentials.create({ publicKey: { challenge, rp: { name: "Test site" }, user: { id: new Uint8Array([7, 3, 250]), name: "fixture", displayName: "Fixture" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { residentKey: "required", userVerification: "required" } } });
    window.publicKey = made.response.getPublicKey();
    window.credentialId = made.rawId;
    const client = JSON.parse(new TextDecoder().decode(made.response.clientDataJSON));
    return { real: made instanceof PublicKeyCredential, inner: made.response instanceof AuthenticatorAttestationResponse, origin: client.origin, type: client.type, crossOrigin: client.crossOrigin,
      challenge: client.challenge === btoa(String.fromCharCode(...challenge)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,""), alg: made.response.getPublicKeyAlgorithm(),
      transports: made.response.getTransports(), json: made.toJSON().id === made.id };
  })()`;
  assert.deepEqual(await page(signUp), { real: true, inner: true, origin, type: "webauthn.create", crossOrigin: false, challenge: true, alg: -7, transports: ["internal"], json: true });
  passed("sign-up creates a passkey for the right site and challenge");

  const signIn = (extra = "") => `(async () => {
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const got = await navigator.credentials.get({ publicKey: { challenge, userVerification: "required" } ${extra} });
    const { clientDataJSON, authenticatorData, signature, userHandle } = got.response;
    const client = JSON.parse(new TextDecoder().decode(clientDataJSON));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", clientDataJSON));
    const signed = new Uint8Array([...new Uint8Array(authenticatorData), ...hash]);
    const der = new Uint8Array(signature); // SEQUENCE { INTEGER r, INTEGER s } → r || s
    const integer = (at) => { const bytes = der.slice(at + 2, at + 2 + der[at + 1]); const raw = new Uint8Array(32); const trimmed = bytes.slice(Math.max(0, bytes.length - 32)); raw.set(trimmed, 32 - trimmed.length); return raw; };
    const raw = new Uint8Array([...integer(2), ...integer(4 + der[3])]);
    const key = await crypto.subtle.importKey("spki", window.publicKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return { valid: await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, raw, signed), origin: client.origin, type: client.type,
      challenge: client.challenge === btoa(String.fromCharCode(...challenge)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,""), user: [...new Uint8Array(userHandle)], verified: (new Uint8Array(authenticatorData)[32] & 4) === 4 };
  })()`;
  const good = { valid: true, origin, type: "webauthn.get", challenge: true, user: [7, 3, 250], verified: true };
  const started = performance.now();
  assert.deepEqual(await page(signIn()), good);
  passed(`sign-in returns a signature the site verifies (${Math.round(performance.now() - started)} ms with instant approval)`);

  await page(`window.autofill = ${signIn(`, mediation: "conditional"`)}; window.autofillDone = false; window.autofill.then(() => { window.autofillDone = true; }, (e) => { window.autofillDone = String(e); }); 1`);
  await Bun.sleep(700);
  const before = windows.opened;
  assert.equal(await page("window.autofillDone"), false);
  await page(`window.dispatchEvent(new CustomEvent("arcmod-passkeys-answer", { detail: JSON.stringify({ type: "trigger" }) })); 1`);
  assert.deepEqual(await page("window.autofill"), good);
  assert.equal(windows.opened, before + 1);
  passed("an autofill passkey request waits without opening Chrome, then the toolbar action completes it");

  const failure = (expression: string) => page(`(async () => { try { await ${expression}; return "no error"; } catch (e) { return e.name; } })()`);
  assert.equal(await failure(`navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), rpId: "example.com" } })`), "SecurityError");
  passed("a site can't ask for another site's passkeys");

  assert.equal(await failure(`navigator.credentials.create({ publicKey: { challenge: new Uint8Array(32), rp: { name: "Test site" }, user: { id: new Uint8Array([7]), name: "x", displayName: "x" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }], excludeCredentials: [{ type: "public-key", id: window.credentialId }] } })`), "InvalidStateError");
  passed("creating a second passkey for the same account reports the site's normal error");

  approve = false;
  assert.equal(await failure(`(() => { const stop = new AbortController(); setTimeout(() => stop.abort(), 1500); return navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32) }, signal: stop.signal }); })()`), "AbortError");
  await until("the cancelled window to close", () => (windows.open.size === 0 ? true : undefined), 5000);
  passed("when the site gives up, Chrome's window closes");

  const abandoned = failure(`navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32) } })`);
  const { targetInfos } = await until("the window to close by hand", async () => (windows.open.size === 1 ? helper.send("Target.getTargets") : undefined));
  await Bun.sleep(800);
  const popup = Array.isArray(targetInfos) ? targetInfos.filter(isJson).find((target) => target.type === "page" && String(target.url).startsWith(origin)) : undefined;
  assert.notEqual(popup, undefined);
  await helper.send("Target.closeTarget", { targetId: popup?.targetId });
  assert.equal(await abandoned, "NotAllowedError");
  passed("closing Chrome's window counts as cancelling");
  approve = true;
  assert.deepEqual(await page(signIn()), good);
  passed("signing in still works after a cancel");
  console.log("passkey bridge: all checks passed");
} finally {
  for (const child of processes) child.kill("SIGKILL");
  await Promise.all(processes.map((child) => child.exited));
  site.stop(true);
  rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
}
