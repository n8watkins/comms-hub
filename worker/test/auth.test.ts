import { describe, expect, it } from "vitest";
import { authenticateSignedOnly, authenticateTelnyx, safeEqual, verifySignature } from "../src/auth";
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

describe("safeEqual", () => {
  it("compares strings of different lengths", async () => {
    expect(await safeEqual("abc", "abc")).toBe(true);
    expect(await safeEqual("abc", "abcd")).toBe(false);
    expect(await safeEqual("", "x")).toBe(false);
  });
});

describe("authenticateTelnyx", () => {
  const envFor = async () => {
    const keys = await makeKeys();
    return { keys, env: { TELNYX_PUBLIC_KEY: keys.publicKeyBase64, WEBHOOK_TOKEN: "secret-token" } };
  };

  it("accepts the shared token when there are no signature headers", async () => {
    const { env } = await envFor();
    const r = await authenticateTelnyx(new Request("https://x.test/telnyx/voice?k=secret-token", { method: "POST" }), "", env);
    expect(r).toEqual({ ok: true, method: "token" });
  });

  it("rejects a wrong or missing token", async () => {
    const { env } = await envFor();
    expect((await authenticateTelnyx(new Request("https://x.test/a?k=nope", { method: "POST" }), "", env)).ok).toBe(false);
    expect((await authenticateTelnyx(new Request("https://x.test/a", { method: "POST" }), "", env)).ok).toBe(false);
  });

  it("accepts a valid signature without a token", async () => {
    const { keys, env } = await envFor();
    const ts = String(NOW);
    const request = new Request("https://x.test/a", {
      method: "POST",
      headers: { "telnyx-signature-ed25519": await keys.sign(ts, "a=b"), "telnyx-timestamp": ts },
    });
    expect(await authenticateTelnyx(request, "a=b", env, NOW)).toEqual({ ok: true, method: "signature" });
  });

  it("rejects bad signature headers even when the token is right", async () => {
    const { env } = await envFor();
    const request = new Request("https://x.test/a?k=secret-token", {
      method: "POST",
      headers: { "telnyx-signature-ed25519": "AAAA", "telnyx-timestamp": String(NOW) },
    });
    expect((await authenticateTelnyx(request, "a=b", env, NOW)).ok).toBe(false);
  });
});

describe("authenticateSignedOnly", () => {
  it("never accepts a token", async () => {
    const keys = await makeKeys();
    const r = await authenticateSignedOnly(new Request("https://x.test/a?k=secret-token", { method: "POST" }), "{}", {
      TELNYX_PUBLIC_KEY: keys.publicKeyBase64,
    });
    expect(r.ok).toBe(false);
  });
});
