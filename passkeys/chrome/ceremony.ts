// Runs inside the helper window, on the asking site's own origin, so Chrome applies its normal rules: the
// passkey must belong to this site, and the signed answer names it. chrome.scripting copies this function's
// source into the page, so it can't use anything outside its own body.
import type { Kind, Outcome } from "../protocol";

export type Attempt = Outcome | { readonly tag: "wrong-page" };

export const ceremony = async (kind: Kind, optionsText: string, origin: string): Promise<Attempt> => {
  const feature = kind === "get" ? "publickey-credentials-get" : "publickey-credentials-create";
  const policy: unknown = Reflect.get(document, "featurePolicy");
  const allows: unknown = typeof policy === "object" && policy !== null ? Reflect.get(policy, "allowsFeature") : undefined;
  if (self.origin !== origin || !window.isSecureContext || (typeof allows === "function" && allows.call(policy, feature) === false)) return { tag: "wrong-page" };

  const cover = document.createElement("div");
  const root = cover.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    :host { all: initial; position: fixed; inset: 0; z-index: 2147483647; }
    main { box-sizing: border-box; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; padding: 32px;
      font: 400 14px/1.45 -apple-system, system-ui, sans-serif; color: #1d1b2e; -webkit-font-smoothing: antialiased; user-select: none;
      background: radial-gradient(120% 70% at 0% 0%, #ffd3e0 0%, transparent 60%), radial-gradient(120% 80% at 100% 10%, #cfd4ff 0%, transparent 60%), #f6f3fb; }
    h1 { margin: 0 0 6px; font-size: 22px; line-height: 1.2; font-weight: 650; letter-spacing: -0.02em; overflow-wrap: anywhere; }
    p { margin: 0; opacity: .68; }
    @media (prefers-color-scheme: dark) { main { color: #f3f0ff;
      background: radial-gradient(120% 70% at 0% 0%, #5b2947 0%, transparent 60%), radial-gradient(120% 80% at 100% 10%, #2c3170 0%, transparent 60%), #17151f; } }`);
  root.adoptedStyleSheets = [sheet];
  const main = document.createElement("main");
  const title = document.createElement("h1");
  const note = document.createElement("p");
  title.textContent = new URL(origin).host;
  note.textContent = kind === "get" ? "Signing you in for ArcMod. This window closes by itself." : "Creating a passkey for ArcMod. This window closes by itself.";
  main.append(title, note);
  root.append(main);
  document.documentElement.append(cover);
  document.title = kind === "get" ? "Sign in with a passkey" : "Create a passkey";

  for (let i = 0; i < 20 && !document.hasFocus(); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  try {
    const json: unknown = JSON.parse(optionsText);
    const parse: unknown = Reflect.get(PublicKeyCredential, kind === "get" ? "parseRequestOptionsFromJSON" : "parseCreationOptionsFromJSON");
    if (typeof parse !== "function") return { tag: "unavailable", reason: "this Chrome is too old" };
    const publicKey = parse.call(PublicKeyCredential, json);
    const credential = kind === "get" ? await navigator.credentials.get({ publicKey }) : await navigator.credentials.create({ publicKey });
    return { tag: "credential", json: JSON.stringify(credential) };
  } catch (error) {
    return error instanceof Error || error instanceof DOMException
      ? { tag: "error", name: error.name, message: error.message } : { tag: "error", name: "UnknownError", message: String(error) };
  }
};
