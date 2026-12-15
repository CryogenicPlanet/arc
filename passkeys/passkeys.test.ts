import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extensionId, extensionPath, install, uninstall } from "../tools/passkeys";
import { encodeNative, lineDecoder, nativeDecoder } from "./host";
import { parseFromChrome, parseToChrome, passkeyOrigin } from "./protocol";
import { credentialFromJSON, fromBase64url, optionsToJSON, toBase64url } from "./webauthn-json";

const bytes = (value: unknown): number[] => (value instanceof ArrayBuffer ? [...new Uint8Array(value)] : []);

test("only secure, exact origins can ask", () => {
  expect(passkeyOrigin("https://github.com")).toBe("https://github.com");
  expect(passkeyOrigin("http://localhost:3000")).toBe("http://localhost:3000");
  for (const bad of ["http://github.com", "https://github.com/login", "https://user@github.com", "null", "chrome-extension://abc", "file:///", "http://localhost.evil.com", undefined])
    expect(passkeyOrigin(bad)).toBeUndefined();
});

test("malformed messages are dropped", () => {
  const request = { type: "request", id: "a-1", kind: "get", origin: "https://a.com", path: "/login", options: "{}", anchor: { x: 1, y: 2, width: 3, height: 4 } };
  expect(parseToChrome(request)).toEqual({ ...request, type: "request", kind: "get" });
  expect(parseToChrome({ ...request, anchor: { x: "1" } })).toMatchObject({ anchor: null });
  for (const bad of [null, [], "x", { ...request, id: "a b" }, { ...request, kind: "delete" }, { ...request, path: "//evil.com".slice(2) }, { ...request, options: {} }, { ...request, origin: "http://a.com" }])
    expect(parseToChrome(bad)).toBeUndefined();
  expect(parseFromChrome({ type: "result", id: "a", outcome: { tag: "credential" } })).toBeUndefined();
  expect(parseFromChrome({ type: "result", id: "a", outcome: { tag: "error", name: "NotAllowedError", message: "no", extra: 1 } }))
    .toEqual({ type: "result", id: "a", outcome: { tag: "error", name: "NotAllowedError", message: "no" } });
});

test("options become base64url JSON, at any depth and for any buffer type", () => {
  const padded = new Uint8Array([9, 251, 255, 254, 9]).subarray(1, 4);
  const options = { challenge: padded, timeout: 5, rpId: undefined, allowCredentials: [{ type: "public-key", id: padded.slice().buffer }], extensions: { prf: { eval: { first: new DataView(padded.slice().buffer) } } } };
  expect(JSON.parse(optionsToJSON(options))).toEqual({ challenge: "-__-", timeout: 5, allowCredentials: [{ type: "public-key", id: "-__-" }], extensions: { prf: { eval: { first: "-__-" } } } });
  for (let length = 0; length < 6; length++) expect(bytes(fromBase64url(toBase64url(new Uint8Array(length).fill(250))))).toEqual(Array(length).fill(250));
});

test("credentials come back with buffers, prototypes and extension results", () => {
  class Credential {}
  class Attestation {}
  class Assertion {}
  const prototypes = { credential: Credential.prototype, attestation: Attestation.prototype, assertion: Assertion.prototype };
  const signedIn = credentialFromJSON(JSON.stringify({ id: "AQI", rawId: "AQI", type: "public-key", authenticatorAttachment: "platform",
    response: { clientDataJSON: "Aw", authenticatorData: "BA", signature: "BQ" }, clientExtensionResults: { prf: { results: { first: "Bg" } }, appid: true } }), prototypes);
  expect(signedIn).toBeInstanceOf(Credential);
  expect(Reflect.get(signedIn, "response")).toBeInstanceOf(Assertion);
  expect(bytes(Reflect.get(signedIn, "rawId"))).toEqual([1, 2]);
  expect(Reflect.get(signedIn, "response")).toMatchObject({ userHandle: null });
  const results: unknown = Reflect.get(signedIn, "getClientExtensionResults")();
  expect(results).toEqual({ appid: true, prf: { results: { first: new Uint8Array([6]).buffer } } });
  const made = credentialFromJSON(JSON.stringify({ id: "AQ", rawId: "AQ", response: { clientDataJSON: "Aw", attestationObject: "BA", authenticatorData: "BQ", publicKey: "Bg", publicKeyAlgorithm: -7, transports: ["internal"] }, clientExtensionResults: {} }), prototypes);
  expect(Reflect.get(made, "response")).toBeInstanceOf(Attestation);
  expect(() => credentialFromJSON("{}", prototypes)).toThrow();
});

test("host framing survives split and joined chunks, and refuses oversized messages", () => {
  const stream = Buffer.concat([encodeNative({ a: "é" }), encodeNative({ b: 2 })]);
  const native = nativeDecoder();
  expect([...stream].flatMap((byte) => native(Uint8Array.of(byte)))).toEqual([{ a: "é" }, { b: 2 }]);
  expect(() => nativeDecoder(4)(encodeNative({ long: "message" }))).toThrow();
  const lines = lineDecoder();
  expect([...Buffer.from('{"a":"é"}\nnot json\n{"b":2}\n')].flatMap((byte) => lines(Uint8Array.of(byte)))).toEqual([{ a: "é" }, { b: 2 }]);
  expect(() => lineDecoder(4)(Buffer.from("too long"))).toThrow();
});

test("install writes private, matching files and uninstall removes them", async () => {
  const root = mkdtempSync(join(tmpdir(), "passkeys-"));
  const layout = { directory: join(root, "it's here"), userData: [join(root, "chrome"), join(root, "arcmod")] };
  try {
    await install(layout);
    expect(statSync(layout.directory).mode & 0o777).toBe(0o700);
    const manifests = layout.userData.map((folder) => join(folder, "NativeMessagingHosts/wtf.cryo.arcmod.passkeys.json"));
    for (const path of manifests) expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
      path: join(layout.directory, "host"), allowed_origins: ["chrome-extension://gcpppgfmidaliakkoiapilbekoolbpci/", "chrome-extension://jkjopaoiblhfpjlmgbjkhpdnfeilfpnn/"],
    });
    expect(extensionId("arcmod")).toBe("gcpppgfmidaliakkoiapilbekoolbpci");
    for (const file of ["page.js", "content.js", "worker.js"]) expect(existsSync(join(extensionPath(layout, "arcmod"), file))).toBe(true);
    // The launcher quotes its paths, and the host refuses anyone but the two extensions.
    const refused = Bun.spawnSync([join(layout.directory, "host"), "chrome-extension://other/"], { stderr: "pipe" });
    expect(refused.stderr.toString()).toContain("started by the browsers");
    // With no helper in Chrome, ArcMod's side says so instead of waiting.
    const status = Bun.spawnSync([join(layout.directory, "host"), `chrome-extension://${extensionId("arcmod")}/`], { stdin: encodeNative({ type: "status", id: "s" }) });
    expect(status.exitCode).toBe(0);
    uninstall(layout);
    for (const path of [...manifests, layout.directory]) expect(existsSync(path)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
