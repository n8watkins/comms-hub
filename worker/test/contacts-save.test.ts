// POST /api/contacts: saving a caller to Google Contacts from the app. Fake Google, made-up numbers and names only.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { isScopeMissing, parseNewContact } from "../src/api/contacts";
import { GoogleError } from "../src/google/client";
import { makeHarness, type ApiHarness } from "./api-helpers";
import { FakeGoogle } from "./googlefake";

let google: FakeGoogle;
let h: ApiHarness;

const post = (body: unknown, harness: ApiHarness = h): Promise<Response> =>
  harness.owner("/api/contacts", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

async function cached(phone: string): Promise<{ display_name: string; organization: string } | null> {
  return env.DB.prepare("SELECT display_name, organization FROM contacts_cache WHERE phone = ?1").bind(phone).first();
}

beforeEach(async () => {
  google = new FakeGoogle();
  h = await makeHarness({}, { google });
});

describe("parseNewContact", () => {
  it("accepts a name, an E.164 number and an optional company", () => {
    expect(parseNewContact({ name: "  Alex   Example ", number: "+15555550123", company: " Example Co " })).toEqual({
      ok: true,
      value: { name: "Alex Example", number: "+15555550123", company: "Example Co" },
    });
    expect(parseNewContact({ name: "Alex", number: "+15555550123", company: "" })).toMatchObject({ ok: true, value: { company: null } });
  });

  it("refuses a missing or long name, a number that is not E.164 and a bad company", () => {
    expect(parseNewContact({ number: "+15555550123" })).toMatchObject({ ok: false, code: "bad_name" });
    expect(parseNewContact({ name: "   ", number: "+15555550123" })).toMatchObject({ ok: false, code: "bad_name" });
    expect(parseNewContact({ name: "x".repeat(101), number: "+15555550123" })).toMatchObject({ ok: false, code: "bad_name" });
    expect(parseNewContact({ name: "See https://example.test now", number: "+15555550123" })).toMatchObject({ ok: false, code: "bad_name" });
    for (const number of ["5555550123", "(555) 555-0123", "+0555550123", "+1555", "+15555550123456789", 15555550123, null]) {
      expect(parseNewContact({ name: "Alex", number })).toMatchObject({ ok: false, code: "bad_number" });
    }
    expect(parseNewContact({ name: "Alex", number: "+15555550123", company: 7 })).toMatchObject({ ok: false, code: "bad_company" });
    expect(parseNewContact({ name: "Alex", number: "+15555550123", company: "c".repeat(101) })).toMatchObject({ ok: false, code: "bad_company" });
  });
});

describe("isScopeMissing", () => {
  it("is true only for a 403 about permissions or scopes", () => {
    expect(isScopeMissing(new GoogleError("x", 403, "insufficientPermissions"))).toBe(true);
    expect(isScopeMissing(new GoogleError("x", 403, "ACCESS_TOKEN_SCOPE_INSUFFICIENT"))).toBe(true);
    expect(isScopeMissing(new GoogleError("x", 403, "PERMISSION_DENIED"))).toBe(true);
    expect(isScopeMissing(new GoogleError("x", 500, "insufficientPermissions"))).toBe(false);
    expect(isScopeMissing(new GoogleError("x", 403, "rateLimitExceeded"))).toBe(false);
    expect(isScopeMissing(new Error("boom"))).toBe(false);
  });
});

describe("POST /api/contacts", () => {
  it("needs a sign-in", async () => {
    const res = await h.raw("/api/contacts", { method: "POST", body: JSON.stringify({ name: "Alex Example", number: "+15555550123" }), headers: { "content-type": "application/json" } });
    expect(res.status).toBe(401);
    expect(google.createdContacts).toHaveLength(0);
  });

  it("creates the contact in Google, with the N8 Builds label, and caches it at once", async () => {
    const res = await post({ name: "Alex Example", number: "+15555550123", company: "Example Co" });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ contact: { name: "Alex Example", organization: "Example Co", personal: false }, created: true });
    expect(google.createdContacts).toHaveLength(1);
    expect(google.createdContacts[0]).toMatchObject({
      names: [{ givenName: "Alex", familyName: "Example" }],
      phoneNumbers: [{ value: "+15555550123" }],
      organizations: [{ name: "Example Co" }],
      memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/n8" } }],
    });
    expect(await cached("+15555550123")).toEqual({ display_name: "Alex Example", organization: "Example Co" });
    // The list the app reads shows the new contact.
    const list = await (await h.owner("/api/contacts")).json<{ contacts: Array<{ name: string }> }>();
    expect(list.contacts.map((c) => c.name)).toEqual(["Alex Example"]);
  });

  it("does not save a number twice: the existing contact comes back and Google is not called", async () => {
    await env.DB.prepare(
      "INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES ('+15555550124', 'people/c1', 'Blake Sample', 'Blake', '', NULL, 1, '2026-01-01T00:00:00.000Z')",
    ).run();
    const res = await post({ name: "Someone Else", number: "+15555550124" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ contact: { name: "Blake Sample", organization: null, personal: true }, created: false });
    expect(google.createdContacts).toHaveLength(0);
    expect(google.requests).toHaveLength(0);
    // A second save of a new number is also a no-op the second time.
    expect((await post({ name: "Alex Example", number: "+15555550123" })).status).toBe(201);
    expect((await post({ name: "Alex Example", number: "+15555550123" })).status).toBe(200);
    expect(google.createdContacts).toHaveLength(1);
  });

  it("answers plainly and saves nothing when the token has no contacts write permission", async () => {
    google.contactsWriteForbidden = true;
    const res = await post({ name: "Alex Example", number: "+15555550123" });
    expect(res.status).toBe(403);
    const { error } = await res.json<{ error: { code: string; message: string } }>();
    expect(error.code).toBe("needs_contacts_write");
    expect(error.message).toContain("Needs contacts write permission");
    expect(await cached("+15555550123")).toBeNull();
    expect(google.createdContacts).toHaveLength(0);
  });

  it("says so when Google is not connected", async () => {
    const bare = await makeHarness();
    const res = await post({ name: "Alex Example", number: "+15555550123" }, bare);
    expect(res.status).toBe(503);
    expect((await res.json<{ error: { code: string } }>()).error.code).toBe("google_not_connected");
    expect(await cached("+15555550123")).toBeNull();
  });

  it("refuses bad input with 400 before asking Google", async () => {
    for (const body of [{ number: "+15555550123" }, { name: "Alex" }, { name: "Alex", number: "555-0123" }, { name: "Alex", number: "+15555550123", company: ["x"] }]) {
      expect((await post(body)).status).toBe(400);
    }
    expect((await h.owner("/api/contacts", { method: "POST", body: "not json", headers: { "content-type": "application/json" } })).status).toBe(400);
    expect(google.requests).toHaveLength(0);
  });
});
