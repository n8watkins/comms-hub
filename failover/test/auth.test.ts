import { describe, expect, it } from "vitest";
import { authenticateTelnyx, verifySignature } from "../src/auth";
import { makeKeys } from "./helpers";

const NOW = 1_800_000_000;

describe("verifySignature", () => {
  it("accepts a valid signature over timestamp|body", async () => {
    const keys = await makeKeys();
    const sig = await keys.sign(String(NOW), "hello=1");
    expect(await verifySignature(keys.publicKeyBase64, "hello=1", sig, String(NOW), NOW)).toEqual({ ok: true });
  });

  it("rejects a changed body", async () => {
    const keys = await makeKeys();
    const sig = await keys.sign(String(NOW), "hello=1");
    const result = await verifySignature(keys.publicKeyBase64, "hello=2", sig, String(NOW), NOW);
    expect(result).toEqual({ ok: false, reason: "signature mismatch" });
  });

  it("rejects a signature from another key", async () => {
    const [a, b] = [await makeKeys(), await makeKeys()];
    const sig = await a.sign(String(NOW), "x");
    expect((await verifySignature(b.publicKeyBase64, "x", sig, String(NOW), NOW)).ok).toBe(false);
  });

  it("rejects stale and future timestamps beyond five minutes", async () => {
    const keys = await makeKeys();
    for (const ts of [NOW - 301, NOW + 301]) {
      const sig = await keys.sign(String(ts), "x");
      expect(await verifySignature(keys.publicKeyBase64, "x", sig, String(ts), NOW)).toEqual({
        ok: false,
        reason: "stale timestamp",
      });
    }
    const edge = await keys.sign(String(NOW - 300), "x");
    expect((await verifySignature(keys.publicKeyBase64, "x", edge, String(NOW - 300), NOW)).ok).toBe(true);
  });

  it("rejects missing headers, bad encodings and a bad configured key", async () => {
    const keys = await makeKeys();
    const sig = await keys.sign(String(NOW), "x");
    expect((await verifySignature(keys.publicKeyBase64, "x", null, String(NOW), NOW)).ok).toBe(false);
    expect((await verifySignature(keys.publicKeyBase64, "x", sig, null, NOW)).ok).toBe(false);
    expect((await verifySignature(keys.publicKeyBase64, "x", sig, "12abc", NOW)).ok).toBe(false);
    expect((await verifySignature(keys.publicKeyBase64, "x", "not base64!", String(NOW), NOW)).ok).toBe(false);
    expect((await verifySignature(keys.publicKeyBase64, "x", "AAAA", String(NOW), NOW)).ok).toBe(false);
    expect((await verifySignature("", "x", sig, String(NOW), NOW)).ok).toBe(false);
  });
});

describe("authenticateTelnyx", () => {
  it("accepts a valid signature", async () => {
    const keys = await makeKeys();
    const ts = String(NOW);
    const request = new Request("https://x.test/a", {
      method: "POST",
      headers: { "telnyx-signature-ed25519": await keys.sign(ts, "{}"), "telnyx-timestamp": ts },
    });
    expect(await authenticateTelnyx(request, "{}", { TELNYX_PUBLIC_KEY: keys.publicKeyBase64 }, NOW)).toEqual({ ok: true });
  });

  it("has no token path: a query parameter never authenticates", async () => {
    const keys = await makeKeys();
    for (const url of ["https://x.test/a?k=anything", "https://x.test/a?token=anything", "https://x.test/a"]) {
      const result = await authenticateTelnyx(new Request(url, { method: "POST" }), "{}", { TELNYX_PUBLIC_KEY: keys.publicKeyBase64 });
      expect(result.ok).toBe(false);
    }
  });
});
