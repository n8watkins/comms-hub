// The contacts routes the Android app reads, with a device token like the call history. Every name and
// number here is made up.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { groupContacts, idOf } from "../src/api/contacts";
import { makeHarness, seedCall, type ApiHarness } from "./api-helpers";

let h: ApiHarness;

interface ContactBody {
  id: string;
  name: string;
  organization: string | null;
  personal: boolean;
  numbers: string[];
  blockedNumbers?: string[];
  recentCalls?: Array<{ id: string; kind: string; startedAt: string }>;
}

async function addContact(phone: string, resource: string, name: string, organization = "", personal = 0): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES (?1, ?2, ?3, ?4, ?5, 'private@example.test', ?6, '2026-01-01T00:00:00.000Z')",
  )
    .bind(phone, resource, name, name.split(" ")[0] ?? "", organization, personal)
    .run();
}

async function deviceToken(): Promise<string> {
  const res = await h.owner("/api/devices", { method: "POST", body: JSON.stringify({ name: "Pixel" }), headers: { "content-type": "application/json" } });
  return (await res.json<{ token: string }>()).token;
}

beforeEach(async () => {
  h = await makeHarness();
});

describe("groupContacts", () => {
  const row = (phone: string, resource: string, name: string, org = "", personal = 0) => ({ phone, resource_name: resource, display_name: name, organization: org, is_personal: personal });

  it("joins the numbers of one person, sorts by name and drops unsafe ids", () => {
    const out = groupContacts([
      row("+15555550102", "people/c2", "Zed Sample"),
      row("+15555550101", "people/c1", "avery Sample", "Example Staffing"),
      row("+15555550103", "people/c1", "avery Sample", "Example Staffing"),
      row("+15555550104", "people/bad id!", "Nope"),
      row("+15555550105", "people/c3", "", "Only Org"),
    ]);
    expect(out.map((c) => c.id)).toEqual(["c1", "c3", "c2"]);
    expect(out[0]?.numbers).toEqual(["+15555550101", "+15555550103"]);
    expect(out[1]?.name).toBe("Only Org");
  });

  it("reads ids with and without the people/ prefix", () => {
    expect(idOf("people/c123")).toBe("c123");
    expect(idOf("c123")).toBe("c123");
    expect(idOf("people/")).toBeNull();
    expect(idOf("people/a/b")).toBeNull();
  });
});

describe("GET /api/contacts", () => {
  it("needs a sign-in and answers a device token, without the email address", async () => {
    expect((await h.raw("/api/contacts")).status).toBe(401);
    await addContact("+15555550101", "people/c1", "Avery Sample", "Example Staffing");
    await addContact("+15555550103", "people/c1", "Avery Sample", "Example Staffing");
    await addContact("+15555550102", "people/c2", "Blake Sample", "", 1);
    const token = await deviceToken();
    const res = await h.device(token, "/api/contacts");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("private@example.test");
    const body = JSON.parse(text) as { contacts: ContactBody[]; total: number };
    expect(body.total).toBe(2);
    expect(body.contacts).toEqual([
      { id: "c1", name: "Avery Sample", organization: "Example Staffing", personal: false, numbers: ["+15555550101", "+15555550103"] },
      { id: "c2", name: "Blake Sample", organization: null, personal: true, numbers: ["+15555550102"] },
    ]);
  });

  it("searches by name, organization or number, treats wildcards as text, and honors the limit", async () => {
    await addContact("+15555550101", "people/c1", "Avery Sample", "Example Staffing");
    await addContact("+15555550102", "people/c2", "Blake 50% Sample");
    await addContact("+15555550103", "people/c3", "Casey Sample");
    const names = async (query: string): Promise<string[]> =>
      (await (await h.owner(`/api/contacts${query}`)).json<{ contacts: ContactBody[] }>()).contacts.map((c) => c.name);
    expect(await names("?q=staffing")).toEqual(["Avery Sample"]);
    expect(await names("?q=555550102")).toEqual(["Blake 50% Sample"]);
    expect(await names("?q=50%25")).toEqual(["Blake 50% Sample"]);
    expect(await names("?q=%25")).toEqual(["Blake 50% Sample"]);
    expect(await names("?q=nobody")).toEqual([]);
    const limited = await (await h.owner("/api/contacts?limit=2")).json<{ contacts: ContactBody[]; total: number }>();
    expect(limited.contacts).toHaveLength(2);
    expect(limited.total).toBe(3);
    expect((await h.owner("/api/contacts?limit=0")).status).toBe(400);
    expect((await h.owner("/api/contacts?limit=5000")).status).toBe(400);
  });

  it("only reads on the other routes", async () => {
    expect((await h.owner("/api/contacts", { method: "DELETE" })).status).toBe(405);
    expect((await h.owner("/api/contacts/c1", { method: "POST" })).status).toBe(405);
    expect((await h.owner("/api/contacts/c1", { method: "DELETE" })).status).toBe(405);
  });
});

describe("GET /api/contacts/:id", () => {
  it("shows the numbers, which of them are blocked and the latest calls from any of them", async () => {
    await addContact("+15555550101", "people/c1", "Avery Sample", "Example Staffing");
    await addContact("+15555550103", "people/c1", "Avery Sample", "Example Staffing");
    await seedCall({ id: "call-a", route: "voicemail", receivedAt: "2026-03-01T10:00:00.000Z", from: "+15555550101", recording: "stored" });
    await seedCall({ id: "call-b", route: "human", receivedAt: "2026-03-02T10:00:00.000Z", from: "+15555550103" });
    await seedCall({ id: "call-c", route: "assistant", receivedAt: "2026-03-03T10:00:00.000Z", from: "+15555550199" });
    await h.owner("/api/blocked", { method: "POST", body: JSON.stringify({ number: "+15555550103" }), headers: { "content-type": "application/json" } });
    const token = await deviceToken();
    const res = await h.device(token, "/api/contacts/c1");
    expect(res.status).toBe(200);
    const { contact } = await res.json<{ contact: ContactBody }>();
    expect(contact.name).toBe("Avery Sample");
    expect(contact.numbers).toEqual(["+15555550101", "+15555550103"]);
    expect(contact.blockedNumbers).toEqual(["+15555550103"]);
    expect(contact.recentCalls?.map((c) => [c.id, c.kind])).toEqual([
      ["call-b", "human"],
      ["call-a", "voicemail"],
    ]);
    expect(JSON.stringify(contact)).not.toContain("private@example.test");
  });

  it("answers 404 for an unknown or malformed id", async () => {
    expect((await h.owner("/api/contacts/nope")).status).toBe(404);
    expect((await h.owner("/api/contacts/bad%20id")).status).toBe(404);
    expect((await h.owner("/api/contacts/c1/extra")).status).toBe(404);
  });
});

describe("what the app uses for voicemail and blocking", () => {
  it("lists voicemails with their words, marks one heard and blocks and unblocks its number, all with a device token", async () => {
    await seedCall({ id: "vm1", route: "voicemail", receivedAt: "2026-03-01T10:00:00.000Z", from: "+15555550101", recording: "stored" });
    await seedCall({ id: "plain", route: "assistant", receivedAt: "2026-03-01T11:00:00.000Z", from: "+15555550102" });
    const token = await deviceToken();
    const list = await (await h.device(token, "/api/calls?filter=voicemail")).json<{ calls: Array<{ id: string; seen: boolean; audio: string }> }>();
    expect(list.calls.map((c) => c.id)).toEqual(["vm1"]);
    expect(list.calls[0]?.seen).toBe(false);
    expect((await h.device(token, "/api/calls/vm1/seen", { method: "POST" })).status).toBe(204);
    const after = await (await h.device(token, "/api/calls?filter=voicemail")).json<{ calls: Array<{ seen: boolean }> }>();
    expect(after.calls[0]?.seen).toBe(true);
    expect((await h.device(token, "/api/blocked", { method: "POST", body: JSON.stringify({ number: "+15555550101" }) })).status).toBe(201);
    expect((await (await h.device(token, "/api/calls/vm1")).json<{ call: { blocked: boolean } }>()).call.blocked).toBe(true);
    expect((await h.device(token, `/api/blocked/${encodeURIComponent("+15555550101")}`, { method: "DELETE" })).status).toBe(204);
    expect((await (await h.device(token, "/api/calls/vm1")).json<{ call: { blocked: boolean } }>()).call.blocked).toBe(false);
  });
});
