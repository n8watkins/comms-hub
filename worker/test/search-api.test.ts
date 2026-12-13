// GET /api/search: every match source, wildcards, number formats, paging and what never leaves. All names and
// numbers are made up (555-01xx).

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { likePattern, numberDigits, parseQuery, snippetAround } from "../src/api/search";
import { makeHarness, seedCall, type ApiHarness } from "./api-helpers";

let h: ApiHarness;

interface Hit {
  id: string;
  who: string;
  when: string;
  kind: string;
  matched: string;
  snippet: { text: string; start: number; end: number };
}
interface Body {
  results: Hit[];
  nextCursor: string | null;
}

async function search(query: string): Promise<Body> {
  const res = await h.owner(`/api/search?${query}`);
  expect(res.status).toBe(200);
  return res.json<Body>();
}
const q = (text: string, extra = ""): string => `q=${encodeURIComponent(text)}${extra}`;
const marked = (hit: Hit): string => hit.snippet.text.slice(hit.snippet.start, hit.snippet.end);

async function addContact(phone: string, name: string, organization = ""): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES (?1, ?2, ?3, 'X', ?4, 'private@example.test', 0, '2026-01-01T00:00:00.000Z')",
  )
    .bind(phone, `people/${phone.slice(-4)}`, name, organization)
    .run();
}

beforeEach(async () => {
  h = await makeHarness();
});

describe("query rules", () => {
  it("parses, trims and bounds the text", () => {
    expect(parseQuery("  kitchen   quote ")).toEqual({ ok: true, text: "kitchen quote" });
    expect(parseQuery(null)).toEqual({ ok: false, code: "query_too_short" });
    expect(parseQuery("a")).toEqual({ ok: false, code: "query_too_short" });
    expect(parseQuery(" a ")).toEqual({ ok: false, code: "query_too_short" });
    expect(parseQuery("ab")).toEqual({ ok: true, text: "ab" });
    expect(parseQuery("x".repeat(101))).toEqual({ ok: false, code: "query_too_long" });
    expect(parseQuery("x".repeat(100)).ok).toBe(true);
    expect(parseQuery("ab\u0000cd")).toEqual({ ok: false, code: "bad_query" });
  });

  it("escapes LIKE wildcards and reads only phone-like text as a number", () => {
    expect(likePattern("50%_off\\")).toBe("%50\\%\\_off\\\\%");
    expect(numberDigits("(555) 010-0123")).toBe("5550100123");
    expect(numberDigits("+1 555.010.0123")).toBe("15550100123");
    expect(numberDigits("room 101")).toBe("");
    expect(numberDigits("55")).toBe("");
  });

  it("cuts a snippet around the first match, case-insensitively, with offsets", () => {
    const text = `${"word ".repeat(30)}Kitchen quote ${"tail ".repeat(30)}`;
    const snippet = snippetAround(text, "kitchen quote");
    expect(snippet).not.toBeNull();
    expect(snippet?.text.slice(snippet.start, snippet.end)).toBe("Kitchen quote");
    expect(snippet?.text.startsWith("...")).toBe(true);
    expect(snippet?.text.endsWith("...")).toBe(true);
    expect(snippetAround("nothing here", "kitchen")).toBeNull();
  });
});

describe("GET /api/search", () => {
  it("needs a sign-in", async () => {
    expect((await h.raw("/api/search?q=kitchen")).status).toBe(401);
  });

  it("answers 400 for a short, missing or long query, a bad limit and a bad cursor", async () => {
    const code = async (query: string): Promise<[number, string]> => {
      const res = await h.owner(`/api/search?${query}`);
      return [res.status, (await res.json<{ error: { code: string } }>()).error.code];
    };
    expect(await code("")).toEqual([400, "query_too_short"]);
    expect(await code("q=a")).toEqual([400, "query_too_short"]);
    expect(await code(q("x".repeat(101)))).toEqual([400, "query_too_long"]);
    expect(await code(q("kitchen", "&limit=0"))).toEqual([400, "bad_limit"]);
    expect(await code(q("kitchen", "&limit=51"))).toEqual([400, "bad_limit"]);
    expect(await code(q("kitchen", "&cursor=%21%21"))).toEqual([400, "bad_cursor"]);
    expect((await h.owner(`/api/search?${q("kitchen")}`, { method: "POST" })).status).toBe(405);
  });

  it("finds a contact by name and organization", async () => {
    await addContact("+15555550101", "Alex Example", "Example Cabinets");
    await seedCall({ id: "c1", from: "+15555550101", route: "human", receivedAt: "2026-03-01T10:00:00.000Z" });
    await seedCall({ id: "c2", from: "+15555550102", route: "human", receivedAt: "2026-03-01T11:00:00.000Z" });
    const byName = await search(q("alex ex"));
    expect(byName.results).toHaveLength(1);
    expect(byName.results[0]).toMatchObject({ id: "c1", who: "Alex Example", kind: "answered", matched: "name" });
    expect(marked(byName.results[0] as Hit)).toBe("Alex Ex");
    const byOrg = await search(q("cabinets"));
    expect(byOrg.results[0]).toMatchObject({ id: "c1", matched: "name" });
    expect(marked(byOrg.results[0] as Hit)).toBe("Cabinets");
  });

  it("finds the name the caller gave and the caller id name", async () => {
    await seedCall({ id: "c1", route: "assistant", receivedAt: "2026-03-01T10:00:00.000Z", summary: { caller_name: "Jamie Sample", organization: "Sample Roofing", gist: "Wants a roof estimate." } });
    await seedCall({ id: "c2", from: "+15555550102", route: "voicemail", receivedAt: "2026-03-01T11:00:00.000Z", callerName: "PAT SAMPLE" });
    expect((await search(q("jamie"))).results[0]).toMatchObject({ id: "c1", who: "Jamie Sample", matched: "name", kind: "receptionist" });
    expect((await search(q("roofing"))).results[0]).toMatchObject({ id: "c1", matched: "name" });
    expect((await search(q("pat sam"))).results[0]).toMatchObject({ id: "c2", matched: "name", kind: "missed" });
  });

  it("finds a number typed in any format", async () => {
    await seedCall({ id: "c1", from: "+15555550123", route: "assistant", receivedAt: "2026-03-01T10:00:00.000Z" });
    await seedCall({ id: "c2", from: "+15555550177", route: "assistant", receivedAt: "2026-03-01T11:00:00.000Z" });
    for (const typed of ["5555550123", "(555) 555-0123", "+1 555 555 0123", "555.555.0123", "+15555550123", "555-0123"]) {
      const out = await search(q(typed));
      expect(out.results.map((r) => r.id), typed).toEqual(["c1"]);
      expect(out.results[0]).toMatchObject({ matched: "number", who: "(555) 555-0123" });
    }
    const hit = (await search(q("555-0123"))).results[0] as Hit;
    expect(hit.snippet.text).toBe("(555) 555-0123");
    expect(marked(hit)).toBe("555-0123");
    // Fewer than three digits never searches the numbers.
    expect((await search(q("55"))).results).toEqual([]);
  });

  it("finds the summary and its details", async () => {
    await seedCall({
      id: "c1",
      route: "assistant",
      receivedAt: "2026-03-01T10:00:00.000Z",
      summary: { caller_name: "Jamie Sample", gist: "Asked for a kitchen quote for a small remodel.", wants: "A walkthrough on Friday", suggested_next_step: "Call back with a price" },
    });
    const gist = (await search(q("Kitchen Quote"))).results[0] as Hit;
    expect(gist).toMatchObject({ id: "c1", matched: "summary", who: "Jamie Sample" });
    expect(marked(gist)).toBe("kitchen quote");
    expect((await search(q("walkthrough"))).results[0]).toMatchObject({ matched: "summary" });
    expect((await search(q("with a price"))).results[0]).toMatchObject({ matched: "summary" });
  });

  it("finds conversation lines of both sides but not system or tool lines", async () => {
    await seedCall({
      id: "c1",
      route: "assistant",
      receivedAt: "2026-03-01T10:00:00.000Z",
      transcript: [
        ["system", "Secret instruction about unicorns"],
        ["assistant", "Hello, how can I help?"],
        ["user", "I need a quote for my kitchen cabinets."],
        ["tool", "lookup pinecone"],
      ],
    });
    const hit = (await search(q("quote for my kitchen"))).results[0] as Hit;
    expect(hit).toMatchObject({ id: "c1", matched: "conversation" });
    expect(marked(hit)).toBe("quote for my kitchen");
    expect((await search(q("how can I help"))).results[0]).toMatchObject({ matched: "conversation" });
    expect((await search(q("unicorns"))).results).toEqual([]);
    expect((await search(q("pinecone"))).results).toEqual([]);
  });

  it("finds voicemail words only when the transcript is ready", async () => {
    await seedCall({ id: "c1", route: "voicemail", receivedAt: "2026-03-01T10:00:00.000Z", recording: "stored" });
    await seedCall({ id: "c2", route: "voicemail", receivedAt: "2026-03-01T11:00:00.000Z", recording: "stored" });
    await env.DB.batch([
      env.DB.prepare("UPDATE calls SET voicemail_transcript = 'Hi, it is about the fence estimate.', voicemail_transcript_status = 'ready' WHERE call_session_id = 'c1'"),
      env.DB.prepare("UPDATE calls SET voicemail_transcript = 'Pending fence words', voicemail_transcript_status = 'pending' WHERE call_session_id = 'c2'"),
    ]);
    const out = await search(q("fence"));
    expect(out.results.map((r) => r.id)).toEqual(["c1"]);
    expect(out.results[0]).toMatchObject({ kind: "voicemail", matched: "voicemail" });
    expect(marked(out.results[0] as Hit)).toBe("fence");
  });

  it("marks outgoing calls by the number called", async () => {
    await env.DB.prepare(
      "INSERT INTO calls (call_session_id, from_number, to_number, direction, started_at, received_at, status, updated_at) VALUES ('o1', '+15555550199', '+15555550150', 'outgoing', '2026-03-01T12:00:00.000Z', '2026-03-01T12:00:00.000Z', 'completed', '2026-03-01T12:00:00.000Z')",
    ).run();
    await addContact("+15555550150", "Robin Example");
    expect((await search(q("robin"))).results[0]).toMatchObject({ id: "o1", kind: "outgoing", who: "Robin Example" });
    expect((await search(q("555-0150"))).results[0]).toMatchObject({ id: "o1", matched: "number", who: "Robin Example" });
    expect((await search(q("555-0199"))).results).toEqual([]);
  });

  it("treats % and _ as plain text", async () => {
    await seedCall({ id: "c1", route: "assistant", receivedAt: "2026-03-01T10:00:00.000Z", summary: { gist: "Asked about 50% off and a_b model." } });
    await seedCall({ id: "c2", route: "assistant", receivedAt: "2026-03-01T11:00:00.000Z", summary: { gist: "Asked about 500 dollars and axb model." } });
    expect((await search(q("50%"))).results.map((r) => r.id)).toEqual(["c1"]);
    expect((await search(q("%%"))).results).toEqual([]);
    expect((await search(q("a_b"))).results.map((r) => r.id)).toEqual(["c1"]);
    expect((await search(q("__"))).results).toEqual([]);
    expect((await search(q("\\\\"))).results).toEqual([]);
  });

  it("answers newest first, pages with the cursor and honors the limit", async () => {
    for (let i = 1; i <= 5; i += 1) {
      await seedCall({ id: `c${i}`, route: "assistant", receivedAt: `2026-03-0${i}T10:00:00.000Z`, summary: { gist: `Kitchen quote number ${i}` } });
    }
    const first = await search(q("kitchen quote", "&limit=2"));
    expect(first.results.map((r) => r.id)).toEqual(["c5", "c4"]);
    expect(first.nextCursor).not.toBeNull();
    const second = await search(q("kitchen quote", `&limit=2&cursor=${first.nextCursor}`));
    expect(second.results.map((r) => r.id)).toEqual(["c3", "c2"]);
    const third = await search(q("kitchen quote", `&limit=2&cursor=${second.nextCursor}`));
    expect(third.results.map((r) => r.id)).toEqual(["c1"]);
    expect(third.nextCursor).toBeNull();
    expect((await search(q("kitchen quote"))).results).toHaveLength(5);
  });

  it("reports the first source that holds the text, name before summary before conversation", async () => {
    await seedCall({
      id: "c1",
      route: "assistant",
      receivedAt: "2026-03-01T10:00:00.000Z",
      summary: { caller_name: "Casey Cabinet", gist: "Cabinet repair" },
      transcript: [["user", "my cabinet door is loose"]],
    });
    expect((await search(q("cabinet"))).results[0]).toMatchObject({ matched: "name" });
    expect((await search(q("repair"))).results[0]).toMatchObject({ matched: "summary" });
    expect((await search(q("door is loose"))).results[0]).toMatchObject({ matched: "conversation" });
  });

  it("never sends an email address, not from the contact and not from the words", async () => {
    await addContact("+15555550101", "Alex Example");
    await seedCall({
      id: "c1",
      from: "+15555550101",
      route: "assistant",
      receivedAt: "2026-03-01T10:00:00.000Z",
      summary: { gist: "Wants a quote", email_given: "alex@example.test" },
      transcript: [["user", "my email is alex.private@example.test please send the quote"]],
    });
    for (const query of ["alex", "quote", "send the quote", "private", "example.test"]) {
      const text = await (await h.owner(`/api/search?${q(query)}`)).text();
      expect(text, query).not.toContain("private@example.test");
      expect(text, query).not.toContain("alex@example.test");
      expect(text, query).not.toContain("alex.private@");
    }
    const hit = (await search(q("please send"))).results[0] as Hit;
    expect(hit.snippet.text).toContain("[email hidden]");
  });

  it("answers an empty list for no match", async () => {
    await seedCall({ id: "c1", route: "assistant", receivedAt: "2026-03-01T10:00:00.000Z", summary: { gist: "Wants a quote" } });
    expect(await search(q("zebra"))).toEqual({ results: [], nextCursor: null });
  });
});
