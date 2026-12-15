#!/usr/bin/env bun
// Sets up the passkey bridge: ArcMod's passkey requests are answered by Google Chrome, which has Apple's
// passkey entitlement. See "Passkeys" in README.md and passkeys/.
//   bun tools/passkeys.ts install | uninstall
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

const source = join(import.meta.dir, "../passkeys");
const HOST_NAME = "wtf.cryo.arcmod.passkeys";
const support = join(homedir(), "Library/Application Support");
export type Role = "arcmod" | "chrome";
export interface Layout {
  /** Extensions, host and socket. */
  readonly directory: string;
  /** User data folders whose NativeMessagingHosts the two browsers read. */
  readonly userData: readonly string[];
  /** Tests run browsers in the background, so the host must not bring them forward. */
  readonly background?: boolean;
}
export const defaultLayout: Layout = {
  directory: join(support, "ArcModPasskeys"),
  // Arc's own engine looks for hosts in Chrome's folder; Arc Engine looks in ArcMod's.
  userData: [join(support, "Google/Chrome"), join(support, "ArcMod/User Data")],
};
const roles = ["arcmod", "chrome"] as const;
const scripts = { arcmod: ["page", "content", "worker"], chrome: ["worker"] } as const;

/** An unpacked extension's ID comes from the public key in its manifest. */
export const extensionId = (role: Role): string => {
  const manifest: unknown = JSON.parse(readFileSync(join(source, role, "manifest.json"), "utf8"));
  if (typeof manifest !== "object" || manifest === null || !("key" in manifest) || typeof manifest.key !== "string") throw new Error(`${role} manifest has no key`);
  const digest = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32);
  return Array.from(digest, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");
};
const manifestPaths = (layout: Layout): readonly string[] => layout.userData.map((folder) => join(folder, "NativeMessagingHosts", `${HOST_NAME}.json`));
export const extensionPath = (layout: Layout, role: Role): string => join(layout.directory, "extensions", role);
const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

const bundle = async (entry: string, outfile: string, target: "browser" | "bun"): Promise<void> => {
  const result = await Bun.build({ entrypoints: [entry], target, format: target === "browser" ? "iife" : "esm" });
  const [output] = result.outputs;
  if (!result.success || output === undefined) throw new Error(`couldn't build ${entry}`);
  writeFileSync(outfile, await output.text());
};

export const install = async (layout: Layout): Promise<void> => {
  mkdirSync(layout.directory, { recursive: true, mode: 0o700 });
  chmodSync(layout.directory, 0o700);
  await bundle(join(source, "host.ts"), join(layout.directory, "host.js"), "bun");
  for (const role of roles) {
    const extension = extensionPath(layout, role);
    mkdirSync(extension, { recursive: true });
    copyFileSync(join(source, role, "manifest.json"), join(extension, "manifest.json"));
    for (const script of scripts[role]) await bundle(join(source, role, `${script}.ts`), join(extension, `${script}.js`), "browser");
  }
  // The browser passes the calling extension's origin, which tells the host which side it's on.
  const launcher = join(layout.directory, "host");
  const flags = ["--dir", layout.directory, "--arcmod", extensionId("arcmod"), "--chrome", extensionId("chrome"), ...(layout.background === true ? ["--background"] : [])];
  writeFileSync(launcher, `#!/bin/sh\nexec ${[process.execPath, join(layout.directory, "host.js"), ...flags].map(quoted).join(" ")} "$@"\n`);
  chmodSync(launcher, 0o700);
  for (const manifest of manifestPaths(layout)) {
    mkdirSync(join(manifest, ".."), { recursive: true });
    writeFileSync(manifest, `${JSON.stringify({
      name: HOST_NAME, description: "ArcMod passkeys", path: launcher, type: "stdio", allowed_origins: roles.map((role) => `chrome-extension://${extensionId(role)}/`),
    }, null, 2)}\n`);
  }
};

export const uninstall = (layout: Layout): void => {
  for (const manifest of manifestPaths(layout)) rmSync(manifest, { force: true });
  rmSync(layout.directory, { recursive: true, force: true });
};

if (import.meta.main) {
  const command = Bun.argv[2];
  if (command === "install") {
    if (!existsSync("/Applications/Google Chrome.app")) throw new Error("the passkey bridge needs Google Chrome in /Applications");
    await install(defaultLayout);
    console.log(`Installed. Now add one extension to each browser (once):

  1. In Google Chrome, open chrome://extensions, turn on Developer mode, choose Load unpacked, and pick
       ${extensionPath(defaultLayout, "chrome")}
  2. In ArcMod, open arc://extensions, do the same, and pick
       ${extensionPath(defaultLayout, "arcmod")}

Then try a passkey at https://webauthn.io in ArcMod. To undo: bun tools/passkeys.ts uninstall, and remove both extensions.`);
  } else if (command === "uninstall") {
    uninstall(defaultLayout);
    console.log("Removed the passkey host. Remove the two extensions from chrome://extensions and arc://extensions.");
  } else throw new Error("usage: bun tools/passkeys.ts install | uninstall");
}
