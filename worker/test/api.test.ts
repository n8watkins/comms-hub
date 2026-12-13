import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor } from "../src/api/history";
import { normalizeNumber } from "../src/api/blocks";
import { ORIGIN, makeHarness, seedCall, type ApiHarness } from "./api-helpers";

interface ListBody {
  calls: Array<Record<string, unknown> & { id: string; kind: string; flags: Array<{ code: string; label: string }> }>;
  nextCursor: string | null;
}

let h: ApiHarness;

const ASSISTANT_SUMMARY = {
  caller_name: "Avery Sample",
  caller_type: "recruiter",
  organization: "Example Staffing",
  gist: "A contract role building internal tools.",
  role: "Senior engineer",
  callback: "+15555550111",
  suggested_next_step: "Call back on Tuesday.",
  missing: ["pay range"],
  ended_by: "message_taken",
};

async function seedHistory(): Promise<void> {
  await seedCall({ id: "c1", route: "assistant", receivedAt: "2026-11-30T17:00:00.000Z", summary: ASSISTANT_SUMMARY, transcript: [["assistant", "Hello, this is Hazel."], ["user", "Hi, it is Avery."], ["system", "hidden"]] });
  await seedCall({ id: "c2", route: "voicemail", receivedAt: "2026-11-30T18:00:00.000Z", fallback: "daily_limit", recording: "stored", callerName: "SAMPLE CALLER" });
  await seedCall({ id: "c3", route: "voicemail", receivedAt: "2026-11-30T19:00:00.000Z", answered: false, duration: 4 });
  await seedCall({ id: "c4", route: "blocked", receivedAt: "2026-11-30T20:00:00.000Z", from: "+15555550123", answered: false, duration: 0 });
  await seedCall({
    id: "c5",
    route: "assistant",
    receivedAt: "2026-11-30T21:00:00.000Z",
    from: "+15555550124",
    summary: { caller_name: "", caller_type: "sales", gist: "Selling ads. <script>x</script>" },
    flags: ["sales_pitch", "robocall"],
  });
}

beforeEach(async () => {
  h = await makeHarness();
});

describe("authentication", () => {
  it("answers 401 with no data and no-store when there is no sign-in", async () => {
    await seedHistory();
    for (const path of ["/api/session", "/api/calls", "/api/calls/c1", "/api/calls/c2/audio", "/api/blocked", "/api/status", "/api/devices"]) {
      const res = await h.raw(path);
      expect(res.status, path).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
      const body = await res.text();
      expect(body).not.toContain("Avery");
    }
    expect((await h.raw("/api/calling/token", { method: "POST" })).status).toBe(401);
    expect(h.fetchCalls).toHaveLength(0);
  });

  it("refuses a token for another email or one that expired", async () => {
    const other = await h.raw("/api/session", { headers: { "cf-access-jwt-assertion": await h.access.sign({ email: "someone@example.test" }) } });
    expect(other.status).toBe(401);
    const past = Math.floor(Date.now() / 1000) - 600;
    const expired = await h.raw("/api/session", { headers: { "cf-access-jwt-assertion": await h.access.sign({}, { expiresIn: past }) } });
    expect(expired.status).toBe(401);
    expect(((await expired.json<{ error: { code: string } }>())).error.code).toBe("session_expired");
  });

  it("refuses everyone when Access is not configured", async () => {
    h = await makeHarness({ OWNER_EMAIL: "" });
    expect((await h.owner("/api/session")).status).toBe(401);
  });

  it("says who is signed in, the assistant's name and whether calling is set up", async () => {
    const res = await h.owner("/api/session");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.json()).toEqual({ signedInAs: { kind: "access", email: "owner@example.test" }, assistantName: "Hazel", calling: { configured: false }, businessNumber: null });
  });

  it("blocks cross-site writes from a signed-in browser", async () => {
    const token = await h.access.sign();
    const post = (headers: Record<string, string>) =>
      h.raw("/api/blocked", { method: "POST", headers: { "cf-access-jwt-assertion": token, "content-type": "application/json", ...headers }, body: JSON.stringify({ number: "+15555550142" }) });
    expect((await post({ "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post({ "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await post({ origin: "https://evil.example.test" })).status).toBe(403);
    expect((await post({})).status).toBe(403);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM blocked_numbers").first<{ n: number }>())?.n).toBe(0);
    expect((await post({ origin: ORIGIN })).status).toBe(201);
    expect((await post({ "sec-fetch-site": "same-origin" })).status).toBe(200);
  });
});

describe("calls", () => {
  it("lists newest first with the fields a row needs", async () => {
    await seedHistory();
    const res = await h.owner("/api/calls");
    expect(res.status).toBe(200);
    const body = (await res.json<ListBody>());
    expect(body.calls.map((c) => c.id)).toEqual(["c5", "c4", "c3", "c2", "c1"]);
    expect(body.nextCursor).toBeNull();
    const byId = Object.fromEntries(body.calls.map((c) => [c.id, c]));
    expect(byId.c1).toMatchObject({ kind: "assistant", name: "Avery Sample", organization: "Example Staffing", callerTypeLabel: "Recruiter", audio: "none" });
    expect(byId.c2).toMatchObject({ kind: "voicemail", name: "SAMPLE CALLER", fallbackReason: "daily_limit", audio: "ready" });
    expect(byId.c3).toMatchObject({ kind: "missed", audio: "none", name: null });
    expect(byId.c4).toMatchObject({ kind: "blocked", from: "+15555550123" });
    expect(byId.c5?.flags).toEqual([
      { code: "sales_pitch", label: "Sales pitch" },
      { code: "robocall", label: "Robocall" },
    ]);
    expect(byId.c5?.gist).toBe("Selling ads. <script>x</script>");
  });

  it("filters", async () => {
    await seedHistory();
    const ids = async (filter: string) => ((await (await h.owner(`/api/calls?filter=${filter}`)).json<ListBody>())).calls.map((c) => c.id);
    expect(await ids("missed")).toEqual(["c3", "c2"]);
    expect(await ids("voicemail")).toEqual(["c2"]);
    expect(await ids("assistant")).toEqual(["c5", "c1"]);
    // Messages: receptionist calls where the caller spoke plus recorded voicemails; c5 has no transcript, c3 no recording.
    expect(await ids("messages")).toEqual(["c2", "c1"]);
    expect(await ids("human")).toEqual([]);
    expect(await ids("blocked")).toEqual(["c4"]);
    expect(await ids("flagged")).toEqual(["c5"]);
    expect((await h.owner("/api/calls?filter=nope")).status).toBe(400);
  });

  it("lists a receptionist call in Messages only when the caller said something", async () => {
    await seedCall({ id: "m1", route: "assistant", receivedAt: "2026-11-30T10:00:00.000Z", transcript: [["assistant", "Hello, this is Hazel."], ["user", "Hi, it is Alex Example."]] });
    await seedCall({ id: "m2", route: "assistant", receivedAt: "2026-11-30T11:00:00.000Z", transcript: [["assistant", "Hello, this is Hazel."], ["system", "hidden"]] });
    await seedCall({ id: "m3", route: "assistant", receivedAt: "2026-11-30T12:00:00.000Z" });
    await seedCall({ id: "m4", route: "voicemail", receivedAt: "2026-11-30T13:00:00.000Z", recording: "stored" });
    await seedCall({ id: "m5", route: "voicemail", receivedAt: "2026-11-30T14:00:00.000Z", answered: false, duration: 3 });
    const ids = ((await (await h.owner("/api/calls?filter=messages")).json<ListBody>())).calls.map((c) => c.id);
    // m1: caller spoke. m2: only the receptionist spoke. m3: no transcript. m4: voicemail with a recording. m5: missed, no recording.
    expect(ids).toEqual(["m4", "m1"]);
    // The assistant filter still lists all three receptionist calls.
    const all = ((await (await h.owner("/api/calls?filter=assistant")).json<ListBody>())).calls.map((c) => c.id);
    expect(all).toEqual(["m3", "m2", "m1"]);
  });

  it("pages with a cursor and never repeats or skips a call", async () => {
    for (let i = 0; i < 7; i++) {
      // Two calls share a received_at to prove the id breaks the tie.
      await seedCall({ id: `p${i}`, route: "assistant", receivedAt: i < 2 ? "2026-11-29T10:00:00.000Z" : `2026-11-29T1${i}:00:00.000Z` });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = cursor ? `&cursor=${cursor}` : "";
      const body = (await (await h.owner(`/api/calls?limit=3${query}`)).json<ListBody>());
      seen.push(...body.calls.map((c) => c.id));
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(seen).toEqual(["p6", "p5", "p4", "p3", "p2", "p1", "p0"]);
    expect(pages).toBe(3);
    expect((await h.owner("/api/calls?cursor=!!")).status).toBe(400);
    expect((await h.owner("/api/calls?limit=0")).status).toBe(400);
    expect((await h.owner("/api/calls?limit=abc")).status).toBe(400);
  });

  it("round-trips a cursor", () => {
    const c = encodeCursor("2026-11-29T10:00:00.000Z", "v3:abc_123");
    expect(decodeCursor(c)).toEqual({ receivedAt: "2026-11-29T10:00:00.000Z", id: "v3:abc_123" });
    expect(decodeCursor("bm9wZQ")).toBeNull();
  });

  it("shows one call in full, with the transcript as a conversation and the block state", async () => {
    await seedHistory();
    const res = await h.owner("/api/calls/c1");
    expect(res.status).toBe(200);
    const { call } = (await res.json<{ call: Record<string, unknown> }>());
    expect(call).toMatchObject({
      id: "c1",
      kind: "assistant",
      endedBy: "message_taken",
      blocked: false,
      summary: {
        gist: "A contract role building internal tools.",
        nextStep: "Call back on Tuesday.",
        missing: ["pay range"],
        blockFirst: false,
      },
    });
    expect(call.transcript).toEqual([
      { role: "assistant", text: "Hello, this is Hazel.", at: "2026-11-30T17:00:00.000Z" },
      { role: "caller", text: "Hi, it is Avery.", at: "2026-11-30T17:00:00.000Z" },
    ]);
    const facts = (call.summary as { facts: Array<{ label: string; value: string }> }).facts;
    expect(facts.find((f) => f.label === "Role")?.value).toBe("Senior engineer");
    // The callback the caller gave comes first, labeled as in the emails.
    expect(facts[0]).toEqual({ label: "Callback", value: "(555) 555-0111" });

    const flagged = ((await (await h.owner("/api/calls/c5")).json<{ call: { summary: { blockFirst: boolean; nextStep: string } } }>())).call;
    expect(flagged.summary.blockFirst).toBe(true);
    expect(flagged.summary.nextStep).toContain("Block this number");

    await env.DB.prepare("INSERT INTO blocked_numbers (number, note, created_at) VALUES ('+15555550100', NULL, '2026-11-30T00:00:00Z')").run();
    expect(((await (await h.owner("/api/calls/c1")).json<{ call: { blocked: boolean } }>())).call.blocked).toBe(true);
  });

  it("answers 404 for a call that does not exist and for odd ids", async () => {
    expect((await h.owner("/api/calls/nope")).status).toBe(404);
    expect((await h.owner("/api/calls/..%2F..")).status).toBe(404);
    expect((await h.owner("/api/calls/c1/other")).status).toBe(404);
    expect((await h.owner("/api/calls", { method: "DELETE" })).status).toBe(405);
  });

  it("streams the audio with ranges, and only when signed in", async () => {
    await seedHistory();
    const full = await h.owner("/api/calls/c2/audio");
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("audio/mpeg");
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    expect(full.headers.get("cache-control")).toBe("private, no-store");
    expect((await full.arrayBuffer()).byteLength).toBe(1000);
    const part = await h.owner("/api/calls/c2/audio", { headers: { range: "bytes=100-199" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 100-199/1000");
    expect((await part.arrayBuffer()).byteLength).toBe(100);
    const bad = await h.owner("/api/calls/c2/audio", { headers: { range: "bytes=5000-" } });
    expect(bad.status).toBe(416);
    await bad.body?.cancel();
    const head = await h.owner("/api/calls/c2/audio", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("1000");
    const none = await h.owner("/api/calls/c1/audio");
    expect(none.status).toBe(404);
    await none.body?.cancel();
    expect((await h.raw("/api/calls/c2/audio")).status).toBe(401);
  });

  it("says a recording is still being saved and retries the copy in the background", async () => {
    await seedCall({ id: "c9", route: "voicemail", receivedAt: "2026-11-30T22:00:00.000Z", recording: "pending" });
    h.telnyx.recordingLookup = () => "https://rec.example.test/c9.mp3";
    h.telnyx.files.set("https://rec.example.test/c9.mp3", { bytes: new Uint8Array([1, 2, 3]) });
    const { call } = (await (await h.owner("/api/calls/c9")).json<{ call: { audio: string } }>());
    expect(call.audio).toBe("saving");
    const after = (await (await h.owner("/api/calls/c9")).json<{ call: { audio: string } }>());
    expect(after.call.audio).toBe("ready");
  });
});

describe("block list", () => {
  it("adds, lists and removes numbers, and the call flow sees them", async () => {
    await seedCall({ id: "b1", route: "assistant", receivedAt: "2026-11-30T10:00:00.000Z", from: "+15555550142" });
    const added = await h.owner("/api/blocked", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ number: "(555) 555-0142", note: "  pushy\nsales  " }) });
    expect(added.status).toBe(201);
    expect(await added.json()).toEqual({
      created: true,
      blocked: { number: "+15555550142", note: "pushy sales", createdAt: expect.any(String) as string, lastCallAt: "2026-11-30T10:00:00.000Z", calls: 1 },
    });
    const again = await h.owner("/api/blocked", { method: "POST", body: JSON.stringify({ number: "+15555550142" }) });
    expect(again.status).toBe(200);
    expect(((await again.json<{ created: boolean }>())).created).toBe(false);
    const list = (await (await h.owner("/api/blocked")).json<{ blocked: Array<{ number: string }> }>());
    expect(list.blocked.map((b) => b.number)).toEqual(["+15555550142"]);
    const removed = await h.owner(`/api/blocked/${encodeURIComponent("+15555550142")}`, { method: "DELETE" });
    expect(removed.status).toBe(204);
    expect((await h.owner(`/api/blocked/${encodeURIComponent("+15555550142")}`, { method: "DELETE" })).status).toBe(404);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM blocked_numbers").first<{ n: number }>())?.n).toBe(0);
  });

  it("refuses numbers that are not phone numbers and bodies that are not JSON", async () => {
    const post = (body: string) => h.owner("/api/blocked", { method: "POST", body });
    expect((await post(JSON.stringify({ number: "12" }))).status).toBe(400);
    expect((await post(JSON.stringify({ number: "+0123" }))).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
    expect((await post(JSON.stringify({ number: "+1555", note: "x".repeat(9000) }))).status).toBe(400);
    expect((await h.owner("/api/blocked/abc", { method: "DELETE" })).status).toBe(400);
  });

  it("normalizes numbers people type", () => {
    expect(normalizeNumber("555 555 0142")).toBe("+15555550142");
    expect(normalizeNumber("1-555-555-0142")).toBe("+15555550142");
    expect(normalizeNumber("+44 20 7946 0000")).toBe("+442079460000");
    expect(normalizeNumber("hello")).toBeNull();
  });
});

describe("status", () => {
  it("reports the Telnyx events, the spending and the ringing settings", async () => {
    await env.DB.prepare("INSERT INTO events (event_id, event_type, received_at, payload_keys) VALUES ('e1', 'call.hangup', ?1, '')").bind(new Date().toISOString()).run();
    h = await makeHarness({ RING_MODE: "app_then_cell", QUIET_START: "21:00", QUIET_END: "08:00", DND: "off" });
    await env.DB.prepare("INSERT INTO events (event_id, event_type, received_at, payload_keys) VALUES ('e1', 'call.hangup', ?1, '')").bind(new Date().toISOString()).run();
    const res = await h.owner("/api/status");
    expect(res.status).toBe(200);
    const { status } = (await res.json<{ status: Record<string, Record<string, unknown>> }>());
    expect(status.telnyx?.seenRecently).toBe(true);
    expect(status.spend).toMatchObject({ timeZone: "America/Los_Angeles", centsPerMinute: 5.7, limitReached: null });
    expect(status.spend?.today).toMatchObject({ calls: 0, cents: 0, limitCents: 300, over: false });
    expect(status.ringing).toEqual({ mode: "app_then_cell", quietStart: "21:00", quietEnd: "08:00", doNotDisturb: false, ownHours: false });
    expect(status.calling).toEqual({ configured: false });
  });

  it("shows the default ringing settings from wrangler.jsonc, and leaves a setting that is missing empty", async () => {
    const { status } = (await (await h.owner("/api/status")).json<{ status: { ringing: unknown; telnyx: { lastEventAt: unknown } } }>());
    expect(status.ringing).toEqual({ mode: "off", quietStart: "21:00", quietEnd: "08:00", doNotDisturb: false, ownHours: false });
    h = await makeHarness({ RING_MODE: undefined, QUIET_START: undefined, QUIET_END: undefined, DND: undefined } as unknown as Record<string, string>);
    const missing = (await (await h.owner("/api/status")).json<{ status: { ringing: unknown } }>()).status;
    expect(missing.ringing).toEqual({ mode: null, quietStart: null, quietEnd: null, doNotDisturb: null, ownHours: false });
    expect(status.telnyx.lastEventAt).toBeNull();
  });
});

describe("calling token", () => {
  it("answers 503 calling_not_configured without a credential", async () => {
    const res = await h.owner("/api/calling/token", { method: "POST" });
    expect(res.status).toBe(503);
    expect(((await res.json<{ error: { code: string } }>())).error.code).toBe("calling_not_configured");
    expect(h.fetchCalls).toHaveLength(0);
  });

  it("mints a token from the credential with the API key, and never returns the key", async () => {
    h = await makeHarness({ WEBRTC_CREDENTIAL_ID: "cred-0000-test" });
    expect(((await (await h.owner("/api/session")).json<{ calling: { configured: boolean } }>())).calling.configured).toBe(true);
    const res = await h.owner("/api/calling/token", { method: "POST" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json<{ token: string; expiresAt: string }>());
    expect(body).toEqual({ token: "aaa.eyJleHAiOjE5MDAwMDAwMDB9.ccc", expiresAt: new Date(1_900_000_000_000).toISOString() });
    expect(h.fetchCalls).toEqual([{ url: "https://api.telnyx.com/v2/telephony_credentials/cred-0000-test/token", method: "POST", authorization: "Bearer test-api-key" }]);
    expect(JSON.stringify(body)).not.toContain("test-api-key");
    expect((await h.owner("/api/calling/token")).status).toBe(405);
  });

  it("answers 502 when Telnyx refuses or sends something odd", async () => {
    h = await makeHarness({ WEBRTC_CREDENTIAL_ID: "cred-0000-test" });
    h.tokenResponse = () => new Response("{}", { status: 404 });
    expect((await h.owner("/api/calling/token", { method: "POST" })).status).toBe(502);
    h.tokenResponse = () => new Response("<html>", { status: 201 });
    expect((await h.owner("/api/calling/token", { method: "POST" })).status).toBe(502);
  });

  it("needs a same-origin request from the browser", async () => {
    h = await makeHarness({ WEBRTC_CREDENTIAL_ID: "cred-0000-test" });
    const res = await h.owner("/api/calling/token", { method: "POST", headers: { "sec-fetch-site": "cross-site" } });
    expect(res.status).toBe(403);
    expect(h.fetchCalls).toHaveLength(0);
  });
});

describe("device tokens", () => {
  async function create(name = "Test phone"): Promise<{ token: string; device: { id: string; name: string; prefix: string } }> {
    const res = await h.owner("/api/devices", { method: "POST", body: JSON.stringify({ name }) });
    expect(res.status).toBe(201);
    return (await res.json<{ token: string; device: { id: string; name: string; prefix: string } }>());
  }

  it("creates a token once, stores only its hash, and lets the device in", async () => {
    const { token, device } = await create("  Pixel\t9  ");
    expect(token).toMatch(/^chd_[A-Za-z0-9_-]{43}$/);
    expect(device.name).toBe("Pixel 9");
    expect(token.startsWith(device.prefix)).toBe(true);
    const stored = await env.DB.prepare("SELECT * FROM device_tokens").all<Record<string, string>>();
    expect(JSON.stringify(stored.results)).not.toContain(token);
    expect(stored.results[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);

    const listed = (await (await h.owner("/api/devices")).json<{ devices: Array<Record<string, unknown>> }>());
    expect(listed.devices).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(token);

    const session = await h.device(token, "/api/session");
    expect(session.status).toBe(200);
    expect(((await session.json<{ signedInAs: unknown }>())).signedInAs).toEqual({ kind: "device", id: device.id, name: "Pixel 9" });
    // Bearer writes need no browser origin check.
    expect((await h.device(token, "/api/blocked", { method: "POST", body: JSON.stringify({ number: "+15555550142" }) })).status).toBe(201);
    const last = await env.DB.prepare("SELECT last_used_at FROM device_tokens").first<{ last_used_at: string | null }>();
    expect(last?.last_used_at).not.toBeNull();
  });

  it("is revoked at once, and a revoked or made-up token gets 401", async () => {
    const { token, device } = await create();
    expect((await h.owner(`/api/devices/${device.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await h.device(token, "/api/calls")).status).toBe(401);
    expect((await h.device(`chd_${"A".repeat(43)}`, "/api/calls")).status).toBe(401);
    expect((await h.raw("/api/calls", { headers: { authorization: "Bearer something-else" } })).status).toBe(401);
    expect((await h.owner("/api/devices/unknown", { method: "DELETE" })).status).toBe(404);
  });

  it("can only be created from a web session, and a device may only revoke itself", async () => {
    const first = await create("First");
    const second = await create("Second");
    expect((await h.device(first.token, "/api/devices", { method: "POST", body: JSON.stringify({ name: "Sneaky" }) })).status).toBe(403);
    expect((await h.device(first.token, `/api/devices/${second.device.id}`, { method: "DELETE" })).status).toBe(403);
    const mine = (await (await h.device(first.token, "/api/devices")).json<{ devices: Array<{ id: string; current: boolean }> }>());
    expect(mine.devices.find((d) => d.id === first.device.id)?.current).toBe(true);
    expect((await h.device(first.token, `/api/devices/${first.device.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await h.device(first.token, "/api/session")).status).toBe(401);
    expect((await h.device(second.token, "/api/session")).status).toBe(200);
  });

  it("needs a name and stops at twenty", async () => {
    expect((await h.owner("/api/devices", { method: "POST", body: JSON.stringify({ name: "   " }) })).status).toBe(400);
    for (let i = 0; i < 20; i++) await create(`Phone ${i}`);
    expect((await h.owner("/api/devices", { method: "POST", body: JSON.stringify({ name: "One more" }) })).status).toBe(409);
  });
});

describe("routing", () => {
  it("keeps the Worker's own routes and answers unknown API paths with JSON 404", async () => {
    expect(await (await h.raw("/health")).text()).toBe("ok");
    const unknown = await h.owner("/api/nothing");
    expect(unknown.status).toBe(404);
    expect(((await unknown.json<{ error: { code: string } }>())).error.code).toBe("not_found");
  });
});
