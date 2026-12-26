#!/usr/bin/env bun
// Live check: signing in to Google on the web survives quitting and reopening. Runs the test build
// (build/ArcModValidation.app) twice against a fake Google server on this Mac; no real account is involved.
// Make the build first: bun tools/build-mod.ts --validation --engine <ArcCore.framework or release>
// Arc's app gives Chromium a Google login client, and Chromium then logged out every Google account at launch.
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { finalApp, runningAt } from "./build-paths";
import { marked, takeTurn } from "./live/turn";

const app = finalApp("ArcModValidation");
const bundleId = "company.thebrowser.Browser.mod.validation";
const data = join(homedir(), "Library/Application Support/ArcModValidation");
const cookie = "SID=fake";

const output = (command: readonly string[]): string => Bun.spawnSync([...command], { stderr: "ignore" }).stdout.toString().trim();
const waitUntil = async (condition: () => boolean, seconds: number): Promise<boolean> => {
  const deadline = Date.now() + seconds * 1000;
  while (!condition() && Date.now() < deadline) await Bun.sleep(250);
  return condition();
};

export const checkGoogleSignIn = async (): Promise<void> => {
  if (!existsSync(app)) throw new Error(`no test build at ${app}`);
  await takeTurn();

  // What Chromium's ListAccounts answers (google_apis/gaia/list_accounts_response.proto), with one signed-in account.
  const text = (tag: number, value: string): readonly number[] => [tag, value.length, ...Buffer.from(value)];
  const account = [...text(0x1a, "one@example.com"), 0x48, 1, ...text(0x52, "1111111111"), 0x70, 0, 0x78, 1];
  const accounts = Buffer.from([0x0a, account.length, ...account]).toString("base64");

  const requests: { readonly path: string; readonly signedIn: boolean }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const path = new URL(request.url).pathname;
      requests.push({ path, signedIn: (request.headers.get("cookie") ?? "").includes(cookie) });
      if (path === "/login") return new Response("signed in", { headers: { "set-cookie": `${cookie}; Max-Age=864000; Path=/` } });
      if (path === "/Logout") return new Response("signed out", { headers: { "set-cookie": "SID=; Max-Age=0; Path=/" } });
      return new Response(path === "/ListAccounts" ? accounts : "ok");
    },
  });
  const google = `http://127.0.0.1:${server.port}`;
  const resolverRules = output(["/usr/libexec/PlistBuddy", "-c", "Print :ArcModHostResolverRules", join(app, "Contents/Info.plist")]);

  const quit = async (): Promise<void> => {
    output(["osascript", "-e", `tell application id "${bundleId}" to quit`]);
    if (await waitUntil(() => runningAt(app).length === 0, 10)) return;
    runningAt(app).forEach((line) => process.kill(Number(line.trim().split(/\s+/)[0])));
    await waitUntil(() => runningAt(app).length === 0, 5);
  };
  // Opens the test build, loads one page and quits. Chromium saves cookies every 30 seconds.
  const visit = async (path: string): Promise<void> => {
    output(["open", "-g", app, "--args", marked, "--use-mock-keychain", "--no-default-browser-check", "--disable-sync", `--host-resolver-rules=${resolverRules}`, `--gaia-url=${google}`]);
    if (!(await waitUntil(() => runningAt(app).length > 0, 15))) throw new Error("the test build didn't start");
    await Bun.sleep(8000);
    output(["open", "-g", "-a", app, `${google}${path}`]);
    if (!(await waitUntil(() => requests.some((request) => request.path === path), 20))) throw new Error(`the test build never loaded ${path}`);
    await Bun.sleep(35_000);
    await quit();
  };

  try {
    rmSync(data, { recursive: true, force: true });
    output(["defaults", "delete", bundleId]);
    await visit("/login");
    await visit("/check");
  } finally {
    await quit();
    await server.stop(true);
  }

  const logouts = requests.filter((request) => request.path === "/Logout").length;
  const kept = requests.some((request) => request.path === "/check" && request.signedIn);
  console.log(`logout requests: ${logouts}; still signed in after a restart: ${kept ? "yes" : "no"}`);
  if (logouts > 0 || !kept) throw new Error("restarting signs out of Google");
  console.log("google sign-in check passed");
};

if (import.meta.main) await checkGoogleSignIn();
