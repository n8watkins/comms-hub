import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { isBlocked } from "../src/blocklist";
import { buildLink, signLink, verifyLink } from "../src/links";
import { FakeTelnyx, makeEnv, makeKeys, makeWorker, resetDb, TEST_LINK_SECRET } from "./helpers";

const NUMBER = "+15555550100";
const ORIGIN = "https://hub.example.test";
let testEnv: Env;
const worker = makeWorker(new FakeTelnyx());

beforeEach(async () => {
  await resetDb();
  testEnv = makeEnv(await makeKeys(), []);
});

describe("signed links", () => {
  it("matches the known test vector that scripts/comms-block.mjs also produces", async () => {
    expect(await signLink(TEST_LINK_SECRET, "block", NUMBER, 1_900_000_000)).toBe("0jgEW3yhehz8wjxG2aMgIICWV6llVQFiGU5vSrVOgXU");
  });

  it("verifies, and rejects a changed action, number, expiry or signature", async () => {
    const sig = (await signLink(TEST_LINK_SECRET, "block", NUMBER, 2_000_000_000))!;
    const now = 1_900_000_000;
    expect(await verifyLink(TEST_LINK_SECRET, "block", NUMBER, 2_000_000_000, sig, now)).toBe("ok");
    expect(await verifyLink(TEST_LINK_SECRET, "unblock", NUMBER, 2_000_000_000, sig, now)).toBe("invalid");
    expect(await verifyLink(TEST_LINK_SECRET, "block", "+15555550101", 2_000_000_000, sig, now)).toBe("invalid");
    expect(await verifyLink(TEST_LINK_SECRET, "block", NUMBER, 2_000_000_001, sig, now)).toBe("invalid");
    expect(await verifyLink(TEST_LINK_SECRET, "block", NUMBER, 2_000_000_000, `${sig.slice(0, -2)}AA`, now)).toBe("invalid");
    expect(await verifyLink(TEST_LINK_SECRET, "block", NUMBER, 2_000_000_000, "not*base64", now)).toBe("invalid");
    expect(await verifyLink("another-secret-0123456789", "block", NUMBER, 2_000_000_000, sig, now)).toBe("invalid");
    expect(await verifyLink(TEST_LINK_SECRET, "block", NUMBER, 2_000_000_000, sig, 2_000_000_001)).toBe("expired");
  });

  it("refuses to sign with a missing or short secret, or for something that is not an E.164 number", async () => {
    expect(await signLink("", "block", NUMBER, 1)).toBeNull();
    expect(await signLink("short", "block", NUMBER, 1)).toBeNull();
    expect(await buildLink(ORIGIN, TEST_LINK_SECRET, "block", "555-0100", 60)).toBeNull();
  });
});

async function link(action: "block" | "unblock", number = NUMBER, ttl = 3600): Promise<URL> {
  return new URL((await buildLink(ORIGIN, TEST_LINK_SECRET, action, number, ttl))!);
}

async function get(url: URL): Promise<Response> {
  return worker.fetch(new Request(url), testEnv);
}

function postForm(url: URL, overrides: Record<string, string> = {}): Request {
  const params = new URLSearchParams(url.searchParams);
  for (const [k, v] of Object.entries(overrides)) params.set(k, v);
  return new Request(`${ORIGIN}/blocklist`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: params,
  });
}

describe("GET /blocklist", () => {
  it("shows a confirmation and changes nothing", async () => {
    const res = await get(await link("block"));
    expect(res.status).toBe(200);
    const html = await res.text();
    // The number reads as the owner writes it; the form still carries the E.164 value.
    expect(html).toContain('Block <span class="nw">(555) 555-0100</span>?');
    expect(html).toContain('<form method="post" action="/blocklist">');
    expect(html).toContain('<input type="hidden" name="number" value="+15555550100">');
    // Block is the one red button; the page uses the shared tokens, light and dark.
    expect(html).toContain('<button class="btn danger" type="submit">Block</button>');
    expect(html).toContain("@media (prefers-color-scheme:dark)");
    expect(html).toContain('<meta name="viewport"');
    expect(await isBlocked(env.DB, NUMBER)).toBe(false);
  });

  it("sets no-store, a strict content security policy and no outside scripts", async () => {
    const res = await get(await link("block"));
    expect(res.headers.get("cache-control")).toBe("no-store");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("script-src");
    expect(csp).not.toContain("'unsafe-inline'");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).not.toContain("<script");
    expect(html).not.toMatch(/(?:src|href)="https?:/);
    const nonce = /style-src 'nonce-([^']+)'/.exec(csp)?.[1];
    expect(html).toContain(`<style nonce="${nonce}">`);
  });

  it("uses a fresh nonce on every response", async () => {
    const url = await link("block");
    const a = (await get(url)).headers.get("content-security-policy");
    const b = (await get(url)).headers.get("content-security-policy");
    expect(a).not.toBe(b);
  });

  it("rejects a link with a bad signature, a changed number, a missing field or a past expiry", async () => {
    const good = await link("block");
    const tampered = new URL(good);
    tampered.searchParams.set("number", "+15555550199");
    const missing = new URL(good);
    missing.searchParams.delete("sig");
    const expired = new URL((await buildLink(ORIGIN, TEST_LINK_SECRET, "block", NUMBER, -10))!);
    for (const url of [tampered, missing]) {
      const res = await get(url);
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.text()).toContain("not valid");
    }
    const old = await get(expired);
    expect(old.status).toBe(400);
    expect(await old.text()).toContain("expired");
  });

  it("escapes the number in the page", async () => {
    // Not a valid E.164 number, so it is refused before it is ever shown.
    const url = new URL(await link("block"));
    url.searchParams.set("number", "+1<script>alert(1)</script>");
    const html = await (await get(url)).text();
    expect(html).not.toContain("<script>alert");
  });
});

describe("POST /blocklist", () => {
  it("blocks the number and offers Unblock", async () => {
    const res = await worker.fetch(postForm(await link("block")), testEnv);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain("(555) 555-0100</span> is now blocked");
    expect(html).toContain(">Unblock</button>");
    expect(await isBlocked(env.DB, NUMBER)).toBe(true);
    const stored = await env.DB.prepare("SELECT number, note, created_at FROM blocked_numbers").first<Record<string, string>>();
    expect(stored?.number).toBe(NUMBER);
    expect(stored?.created_at).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it("is safe to repeat", async () => {
    const url = await link("block");
    await worker.fetch(postForm(url), testEnv);
    expect((await worker.fetch(postForm(url), testEnv)).status).toBe(200);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM blocked_numbers").first<{ n: number }>())?.n).toBe(1);
  });

  it("unblocks with the link the page offered", async () => {
    await worker.fetch(postForm(await link("block")), testEnv);
    const html = await (await worker.fetch(postForm(await link("block")), testEnv)).text();
    const fields = new URLSearchParams();
    for (const m of html.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)) fields.set(m[1]!, m[2]!);
    expect(fields.get("action")).toBe("unblock");
    const res = await worker.fetch(
      new Request(`${ORIGIN}/blocklist`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: fields }),
      testEnv,
    );
    expect(await res.text()).toContain("is unblocked");
    expect(await isBlocked(env.DB, NUMBER)).toBe(false);
  });

  it("changes nothing for a bad or expired signature", async () => {
    const url = await link("block");
    expect((await worker.fetch(postForm(url, { sig: "AAAA" }), testEnv)).status).toBe(400);
    expect((await worker.fetch(postForm(url, { action: "unblock" }), testEnv)).status).toBe(400);
    const expired = new URL((await buildLink(ORIGIN, TEST_LINK_SECRET, "block", NUMBER, -10))!);
    expect((await worker.fetch(postForm(expired), testEnv)).status).toBe(400);
    expect(await isBlocked(env.DB, NUMBER)).toBe(false);
  });

  it("says nothing changed when the database fails", async () => {
    const broken = { ...testEnv, DB: { prepare: () => { throw new Error("d1 down"); } } as unknown as D1Database };
    const res = await worker.fetch(postForm(await link("block")), broken);
    expect(res.status).toBe(500);
    expect(await res.text()).toContain("unchanged");
  });

  it("refuses other methods", async () => {
    const res = await worker.fetch(new Request(`${ORIGIN}/blocklist`, { method: "PUT" }), testEnv);
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, POST");
  });
});
