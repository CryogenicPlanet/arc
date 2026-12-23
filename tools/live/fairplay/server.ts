import { join } from "node:path";
// The FairPlay test pages on 127.0.0.1 and localhost, with the headers each request came with.
export const seen: { host: string; path: string; ua: string; hints: string }[] = [];
export const serve = (port: number) => Bun.serve({
  port, hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    const hints = [...request.headers].filter(([name]) => name.startsWith("sec-ch-ua")).map(([name, value]) => `${name}=${value}`).join("; ");
    const record = { host: request.headers.get("host") ?? "", path: url.pathname + url.search, ua: request.headers.get("user-agent") ?? "", hints };
    seen.push(record);
    if (url.pathname === "/echo") return Response.json(record);
    // The first visit is a page that reloads itself; the second is sent on to ?u=.
    if (url.pathname === "/reload-to") {
      const again = seen.filter((r) => r.path === record.path).length > 1;
      return again ? new Response(null, { status: 302, headers: { location: url.searchParams.get("u") ?? "/" } })
        : new Response("<!doctype html><title>reloads</title><script>setTimeout(() => location.reload(), 300)</script>", { headers: { "content-type": "text/html" } });
    }
    // Two sites that send the browser back and forth.
    if (url.pathname === "/loop") return new Response(null, { status: 302, headers: { location: `http://${url.hostname === "localhost" ? "127.0.0.1" : "localhost"}:${url.port}/loop` } });
    if (url.pathname === "/to") return new Response(null, { status: 302, headers: { location: url.searchParams.get("u") ?? "/" } });
    const file = Bun.file(url.pathname.startsWith("/vectors/") ? join(import.meta.dir, "../../../build/fairplay-vectors", url.pathname.slice("/vectors/".length)) : `${import.meta.dir}${url.pathname}`);
    return await file.exists() ? new Response(file) : new Response("no", { status: 404 });
  },
});
