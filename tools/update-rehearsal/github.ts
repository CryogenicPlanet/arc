// Preloaded into the real update scripts: what they ask GitHub goes to the rehearsal's stand-in, or nowhere.
const real = globalThis.fetch;
const standIn = process.env["REHEARSAL_GITHUB"] ?? "http://127.0.0.1:9";
const redirected = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  return url.hostname === "api.github.com" || url.hostname === "github.com" ? real(`${standIn}/${url.hostname}${url.pathname}`, init) : real(input, init);
};
globalThis.fetch = Object.assign(redirected, { preconnect: real.preconnect });

export {};
