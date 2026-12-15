// WebAuthn options and credentials to and from the standard JSON forms (base64url for every buffer).
export const toBase64url = (buffer: ArrayBuffer | ArrayBufferView): string => {
  const bytes = ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer);
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};
export const fromBase64url = (text: string): ArrayBuffer =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0)).buffer;

/** Options as JSON. Every buffer WebAuthn options can hold, extensions included, is base64url in the JSON form. */
export const optionsToJSON = (options: object): string => {
  const plain = (value: unknown): unknown => {
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return toBase64url(value);
    if (Array.isArray(value)) return value.map(plain);
    if (typeof value !== "object" || value === null) return value;
    const entries: [string, unknown][] = [];
    for (const key in value) entries.push([key, plain(Reflect.get(value, key))]);
    return Object.fromEntries(entries);
  };
  return JSON.stringify(plain(options));
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : {};
const buffer = (value: unknown): ArrayBuffer | null => (typeof value === "string" ? fromBase64url(value) : null);

const extensionResults = (value: unknown): Record<string, unknown> => {
  const results = record(value);
  const prf = record(results.prf);
  const values = record(prf.results);
  const blob = record(results.largeBlob);
  return {
    ...results,
    ...("prf" in results ? { prf: { ...prf, ...("results" in prf ? { results: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, buffer(v)])) } : {}) } } : {}),
    ...("largeBlob" in results ? { largeBlob: { ...blob, ...("blob" in blob ? { blob: buffer(blob.blob) } : {}) } } : {}),
  };
};

// Scripts can't construct a PublicKeyCredential. An object with the right prototype and its own copies of
// the properties passes `instanceof` and reads the same; password-manager extensions do this too.
const withPrototype = (prototype: object, properties: Record<string, unknown>): object =>
  Object.create(prototype, Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, { value, enumerable: true, configurable: true }])));

export interface Prototypes { readonly credential: object; readonly attestation: object; readonly assertion: object }

export const credentialFromJSON = (text: string, prototypes: Prototypes): object => {
  const parsed: unknown = JSON.parse(text);
  const json = record(parsed);
  const response = record(json.response);
  const clientDataJSON = buffer(response.clientDataJSON);
  const authenticatorData = buffer(response.authenticatorData);
  const rawId = buffer(json.rawId ?? json.id);
  if (typeof json.id !== "string" || rawId === null || clientDataJSON === null) throw new Error("Chrome returned an incomplete passkey response");
  const transports = Array.isArray(response.transports) ? response.transports.map(String) : [];
  const inner = typeof response.attestationObject === "string"
    ? withPrototype(prototypes.attestation, {
        clientDataJSON,
        attestationObject: buffer(response.attestationObject),
        getTransports: () => [...transports],
        getAuthenticatorData: () => authenticatorData,
        getPublicKey: () => buffer(response.publicKey),
        getPublicKeyAlgorithm: () => response.publicKeyAlgorithm,
      })
    : withPrototype(prototypes.assertion, { clientDataJSON, authenticatorData, signature: buffer(response.signature), userHandle: buffer(response.userHandle) });
  const extensions = extensionResults(json.clientExtensionResults);
  return withPrototype(prototypes.credential, {
    id: json.id, rawId, type: "public-key", authenticatorAttachment: json.authenticatorAttachment ?? null, response: inner,
    getClientExtensionResults: () => extensions,
    toJSON: () => structuredClone(parsed),
  });
};
