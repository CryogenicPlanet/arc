// Runs in the page's world: answers navigator.credentials.get/create for passkeys from Chrome, and leaves
// everything else, and every case where Chrome can't help, to the browser.
import type { Kind, Outcome } from "../protocol";
import { parseFromChrome } from "../protocol";
import { credentialFromJSON, optionsToJSON } from "../webauthn-json";
import { receive, send, TO_EXTENSION, TO_PAGE } from "./page-events";

const install = (): void => {
  const container = CredentialsContainer.prototype;
  const native = { get: container.get, create: container.create };
  const nativeUvpaa = PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable;
  const prototypes = {
    credential: PublicKeyCredential.prototype,
    attestation: AuthenticatorAttestationResponse.prototype,
    assertion: AuthenticatorAssertionResponse.prototype,
  };
  const waiting = new Map<string, (outcome: Outcome) => void>();
  const statuses = new Map<string, (available: boolean) => void>();
  const held = new Set<() => void>();

  receive(TO_PAGE, (message) => {
    if (typeof message === "object" && message !== null && "type" in message && message.type === "trigger") {
      [...held].at(-1)?.();
      return;
    }
    const answer = parseFromChrome(message);
    if (answer?.type === "result") { waiting.get(answer.id)?.(answer.outcome); waiting.delete(answer.id); }
    if (answer?.type === "status") { statuses.get(answer.id)?.(answer.available); statuses.delete(answer.id); }
  });

  const ask = (kind: Kind, options: object, signal: AbortSignal | undefined): Promise<Outcome> =>
    new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const abort = (): void => {
        waiting.delete(id);
        send(TO_EXTENSION, { type: "cancel", id });
        reject(signal?.reason);
      };
      waiting.set(id, (outcome) => {
        signal?.removeEventListener("abort", abort);
        if (outcome.tag === "unavailable") console.info(`ArcMod passkeys: not using Chrome (${outcome.reason})`);
        resolve(outcome);
      });
      signal?.addEventListener("abort", abort, { once: true });
      send(TO_EXTENSION, {
        type: "request", id, kind, options: optionsToJSON(options),
        anchor: { x: window.screenX, y: window.screenY, width: window.outerWidth, height: window.outerHeight },
      });
    });

  const credential = (outcome: Exclude<Outcome, { tag: "unavailable" }>): Credential => {
    if (outcome.tag === "error") throw outcome.name === "TypeError" ? new TypeError(outcome.message) : new DOMException(outcome.message, outcome.name);
    // The object has Credential's prototype chain and members; see webauthn-json.ts.
    return credentialFromJSON(outcome.json, prototypes) as Credential;
  };

  // Passkeys offered through autofill wait quietly until the user picks one. Chrome's passkeys can't appear in
  // this browser's autofill, so the request stays with the browser and the toolbar button can send it to Chrome.
  const hold = (options: CredentialRequestOptions, publicKey: object): Promise<Credential | null> => {
    const ours = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, ours.signal]) : ours.signal;
    let trigger = (): void => {};
    const fromChrome = new Promise<Credential>((resolve, reject) => {
      let running = false;
      trigger = () => {
        if (running) return;
        running = true;
        ask("get", publicKey, options.signal ?? undefined).then((outcome) => {
          running = false;
          // Cancelled or unavailable: keep holding, like dismissing the autofill list.
          if (outcome.tag === "credential") { resolve(credential(outcome)); ours.abort(); }
        }).catch(reject);
      };
    });
    held.add(trigger);
    return Promise.race([native.get.call(navigator.credentials, { ...options, signal }), fromChrome]).finally(() => held.delete(trigger));
  };

  const get = async function (this: CredentialsContainer, options?: CredentialRequestOptions): Promise<Credential | null> {
    const publicKey = options?.publicKey;
    if (options === undefined || publicKey === undefined) return native.get.call(this, options);
    if (options.mediation === "conditional") return hold(options, publicKey);
    if (options.mediation !== undefined && options.mediation !== "optional" && options.mediation !== "required") return native.get.call(this, options);
    options.signal?.throwIfAborted();
    const outcome = await ask("get", publicKey, options.signal ?? undefined);
    return outcome.tag === "unavailable" ? native.get.call(this, options) : credential(outcome);
  };
  const create = async function (this: CredentialsContainer, options?: CredentialCreationOptions): Promise<Credential | null> {
    const publicKey = options?.publicKey;
    const automatic = options !== undefined && "mediation" in options && options.mediation === "conditional";
    if (options === undefined || publicKey === undefined || automatic) return native.create.call(this, options);
    options.signal?.throwIfAborted();
    const outcome = await ask("create", publicKey, options.signal ?? undefined);
    return outcome.tag === "unavailable" ? native.create.call(this, options) : credential(outcome);
  };

  const available = (): Promise<boolean> =>
    new Promise((resolve) => {
      const id = crypto.randomUUID();
      statuses.set(id, resolve);
      setTimeout(() => { statuses.delete(id); resolve(false); }, 3000);
      send(TO_EXTENSION, { type: "status", id });
    });

  Object.defineProperty(container, "get", { value: get, writable: true, enumerable: true, configurable: true });
  Object.defineProperty(container, "create", { value: create, writable: true, enumerable: true, configurable: true });
  // Sites hide "create a passkey" and sometimes sign-in when this says no.
  Object.defineProperty(PublicKeyCredential, "isUserVerifyingPlatformAuthenticatorAvailable", {
    value: async () => (await available()) || nativeUvpaa.call(PublicKeyCredential), writable: true, enumerable: true, configurable: true,
  });
  if ("getClientCapabilities" in PublicKeyCredential && typeof PublicKeyCredential.getClientCapabilities === "function") {
    const nativeCapabilities: unknown = PublicKeyCredential.getClientCapabilities;
    Object.defineProperty(PublicKeyCredential, "getClientCapabilities", {
      value: async () => {
        const capabilities: unknown = typeof nativeCapabilities === "function" ? await nativeCapabilities.call(PublicKeyCredential) : {};
        const base = typeof capabilities === "object" ? capabilities : {};
        return (await available()) ? { ...base, passkeyPlatformAuthenticator: true, userVerifyingPlatformAuthenticator: true } : base;
      },
      writable: true, enumerable: true, configurable: true,
    });
  }
};

if (window.isSecureContext && "PublicKeyCredential" in window && "CredentialsContainer" in window) install();
