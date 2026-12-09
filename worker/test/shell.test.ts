import { describe, expect, it } from "vitest";
import { isAppRoute, serveApp } from "../src/api/shell";

const files: Record<string, { body: string; type: string }> = {
  "/": { body: "<!doctype html><title>Hub</title>", type: "text/html" },
  "/manifest.webmanifest": { body: "{}", type: "application/manifest+json" },
  "/sw.js": { body: "// sw", type: "text/javascript" },
  "/icons/icon-192.png": { body: "png", type: "image/png" },
};

const assets = {
  fetch: (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const file = files[url.pathname];
    return Promise.resolve(file ? new Response(file.body, { headers: { "content-type": file.type } }) : new Response("missing", { status: 404 }));
  },
} as unknown as Fetcher;

const get = (path: string, method = "GET") => serveApp(new Request(`https://hub.example.test${path}`, { method }), assets);

describe("the app shell", () => {
  it("knows the app's routes", () => {
    const app = ["/", "/voicemail", "/meetings", "/blocked", "/keypad", "/settings", "/settings/", "/settings/google", "/settings/devices", "/settings/app", "/call/3f6c2a10-0d7a-11ef-abc1", "/call/abc/"];
    for (const p of app) expect(isAppRoute(p), p).toBe(true);
    for (const p of ["/calls/abc", "/call/", "/call/a/b", "/settings/nope", "/settings/line/x", "/nope"]) expect(isAppRoute(p), p).toBe(false);
  });

  it("serves the HTML for app routes with a strict policy and no caching", async () => {
    const res = await get("/call/abc");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>Hub</title>");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-eval");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("answers an unknown path with the app's HTML and a real 404", async () => {
    const res = await get("/definitely/not/here");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
  });

  it("serves static files as they are, with the service worker always fresh", async () => {
    const icon = await get("/icons/icon-192.png");
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/png");
    const sw = await get("/sw.js");
    expect(sw.headers.get("cache-control")).toBe("no-cache");
  });

  it("refuses other methods", async () => {
    expect((await get("/", "POST")).status).toBe(405);
    expect((await get("/nope", "POST")).status).toBe(404);
  });
});
