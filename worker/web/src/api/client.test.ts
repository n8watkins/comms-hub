import { afterEach, describe, expect, it, vi } from "vitest";
import { httpApi } from "./client";
import { ApiError } from "./types";

afterEach(() => vi.unstubAllGlobals());

function stub(response: Response | Error) {
  const fetchMock = vi.fn(() => (response instanceof Error ? Promise.reject(response) : Promise.resolve(response)));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("httpApi", () => {
  it("asks for JSON on the same origin and never follows redirects", async () => {
    const f = stub(new Response(JSON.stringify({ calls: [], nextCursor: null }), { status: 200 }));
    await httpApi.calls("missed", "abc");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/calls?filter=missed&cursor=abc");
    expect(init.redirect).toBe("manual");
    expect(init.credentials).toBe("same-origin");
  });

  it("treats an Access redirect as signed out", async () => {
    stub(Response.redirect("https://team.cloudflareaccess.com/cdn-cgi/access/login", 302));
    await expect(httpApi.session()).rejects.toMatchObject({ status: 401, code: "signed_out" });
  });

  it("passes the server's error code and sentence through", async () => {
    stub(new Response(JSON.stringify({ error: { code: "calling_not_configured", message: "Not set up." } }), { status: 503 }));
    const error = (await httpApi.callingToken().catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("calling_not_configured");
    expect(error.message).toBe("Not set up.");
    expect(error.signedOut).toBe(false);
  });

  it("names a network failure", async () => {
    stub(new TypeError("Failed to fetch"));
    await expect(httpApi.blocked()).rejects.toMatchObject({ status: 0, code: "network" });
  });

  it("treats an unblock of a number that is no longer blocked as done", async () => {
    stub(new Response(JSON.stringify({ error: { code: "not_found", message: "x" } }), { status: 404 }));
    await expect(httpApi.unblock("+15555550142")).resolves.toBeUndefined();
  });

  it("sends JSON bodies for writes", async () => {
    const f = stub(new Response(JSON.stringify({ blocked: null, created: true }), { status: 201 }));
    await httpApi.block("+15555550142", "note");
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ number: "+15555550142", note: "note" }));
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
  });
});
