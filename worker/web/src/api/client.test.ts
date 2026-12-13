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

  it("shows the number called as the other person on a call the owner placed", async () => {
    const outgoing = { id: "o", kind: "outgoing", from: "+12025550100", to: "+12125550123" };
    const incoming = { id: "i", kind: "human", from: "+13105550123", to: "+12025550100" };
    stub(new Response(JSON.stringify({ calls: [outgoing, incoming], nextCursor: null }), { status: 200 }));
    const page = await httpApi.calls("all");
    expect(page.calls[0]).toMatchObject({ from: "+12125550123", to: "+12025550100" });
    expect(page.calls[1]).toMatchObject({ from: "+13105550123", to: "+12025550100" });
    stub(new Response(JSON.stringify({ call: outgoing }), { status: 200 }));
    expect(await httpApi.call("o")).toMatchObject({ from: "+12125550123" });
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

  it("reads a planned endpoint the Worker does not have yet as not available", async () => {
    stub(new Response(JSON.stringify({ error: { code: "not_found", message: "x" } }), { status: 404 }));
    await expect(httpApi.bookings()).resolves.toBeNull();
    stub(new Response("", { status: 404 }));
    await expect(httpApi.voicemailList()).resolves.toBeNull();
    stub(new Response("", { status: 404 }));
    await expect(httpApi.addToVoicemailList("+15555550142")).rejects.toMatchObject({ code: "not_supported" });
    stub(new Response("", { status: 404 }));
    await expect(httpApi.markSeen("abc")).resolves.toBeUndefined();
  });

  it("reads retention and storage, and a server without them as not available", async () => {
    let f = stub(new Response(JSON.stringify({ retention: { recordings: "forever", transcripts: "forever", chosen: false } }), { status: 200 }));
    await expect(httpApi.retention()).resolves.toMatchObject({ chosen: false });
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe("/api/settings/retention");
    f = stub(new Response(JSON.stringify({ retention: { recordings: "90d", transcripts: "1y", chosen: true } }), { status: 200 }));
    await httpApi.saveRetention("90d", "1y");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/settings/retention");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ recordings: "90d", transcripts: "1y" });
    f = stub(new Response(JSON.stringify({ preview: { recordings: { count: 2 }, transcripts: { count: 0 } } }), { status: 200 }));
    await expect(httpApi.retentionPreview("30d", "forever")).resolves.toMatchObject({ recordings: { count: 2 } });
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe("/api/settings/retention/preview?recordings=30d&transcripts=forever");
    stub(new Response("", { status: 404 }));
    await expect(httpApi.storage()).resolves.toBeNull();
    stub(new Response("", { status: 404 }));
    await expect(httpApi.retention()).resolves.toBeNull();
    stub(new Response("", { status: 404 }));
    await expect(httpApi.saveRetention("90d", "1y")).rejects.toMatchObject({ code: "not_supported" });
  });

  it("turns a write to a planned endpoint into a sentence that says nothing changed", async () => {
    stub(new Response("", { status: 404 }));
    await expect(httpApi.decideBooking("bk1", "confirm")).rejects.toMatchObject({ code: "not_supported", message: expect.stringMatching(/Nothing was changed/) as unknown });
    stub(new Response("", { status: 404 }));
    await expect(httpApi.saveContact("call1")).rejects.toMatchObject({ code: "not_supported" });
  });

  it("shows the Worker's own sentence when the route exists but the thing does not", async () => {
    stub(new Response(JSON.stringify({ error: { code: "no_booking", message: "This meeting does not exist. Nothing was changed." } }), { status: 404 }));
    await expect(httpApi.decideBooking("bk1", "confirm")).rejects.toMatchObject({ code: "no_booking", message: "This meeting does not exist. Nothing was changed." });
  });

  it("calls the planned endpoints at their paths", async () => {
    const f = stub(new Response(JSON.stringify({ booking: { id: "bk1" } }), { status: 200 }));
    await httpApi.decideBooking("bk1", "decline");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/bookings/bk1/decline");
    expect(init.method).toBe("POST");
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
