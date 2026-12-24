// The line named at the top of the owner's small pages (src/pagekit.ts): the item's own line, or the default line on
// a page about no single line. The lines here have names and icons of their own, unlike the stand-in that serves
// while the lines cannot be read, so a page that forgot its line fails.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { buildGoogleLink, buildLink, buildListsLink, type GoogleLinkAction } from "../src/links";
import { FakeGoogle } from "./googlefake";
import { FakeTelnyx, makeEnv, makeKeys, makeWorker, resetDb, tamperSignature, TEST_LINK_SECRET } from "./helpers";

const ORIGIN = "https://hub.example.test";
const NUMBER = "+15555550142";

const header = (set: string, name: string): string =>
  `<div class="top"><span class="brand"><img src="/brand/${set}-tile-24.png" srcset="/brand/${set}-tile-24.png 1x, /brand/${set}-tile-48.png 2x, /brand/${set}-tile-72.png 3x" width="24" height="24" alt=""><span>${name}</span></span></div>`;
const FIRST = header("first", "first.example");
const OTHER = header("other", "Other Shop");

let google: FakeGoogle | null;
let testEnv: Env;
let worker: ReturnType<typeof makeWorker>;

beforeEach(async () => {
  await resetDb();
  const t = new Date().toISOString();
  const add = "INSERT INTO lines (id, name, is_default, position, icon, chip_bg, chip_fg, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, '#0b5e5a', '#ffffff', ?6, ?6)";
  await env.DB.batch([env.DB.prepare(add).bind("first-id", "first.example", 1, 0, "first", t), env.DB.prepare(add).bind("other-id", "Other Shop", 0, 1, "other", t)]);
  google = new FakeGoogle();
  worker = makeWorker(new FakeTelnyx(), { makeGoogle: () => google?.client() ?? null });
  testEnv = makeEnv(await makeKeys(), [], {}, { GOOGLE_CLIENT_ID: "client-id", GOOGLE_CLIENT_SECRET: "client-secret", GOOGLE_REFRESH_TOKEN: "refresh-token" });
});

/** Opens a page and checks its status and the line at its top. */
async function expectPage(url: string | null, status: number, top: string, init: RequestInit = {}, vars: Partial<Env> = {}): Promise<void> {
  expect(url).not.toBeNull();
  const res = await worker.fetch(new Request(url!, init), { ...testEnv, ...vars });
  expect(res.status).toBe(status);
  const html = await res.text();
  expect(/<div class="top">.*?<\/div>/.exec(html)?.[0]).toBe(top);
}

const POST = { method: "POST" };
const googleLink = (action: GoogleLinkAction, id: string, ttl = 3600): Promise<string | null> => buildGoogleLink(ORIGIN, TEST_LINK_SECRET, action, id, ttl);

describe("a page about no single line shows the default line", () => {
  it("block and unblock", async () => {
    const url = (await buildLink(ORIGIN, TEST_LINK_SECRET, "block", NUMBER, 3600))!;
    await expectPage(url, 200, FIRST);
    await expectPage(`${ORIGIN}/blocklist`, 200, FIRST, { method: "POST", body: new URL(url).searchParams });
    await expectPage(`${ORIGIN}/blocklist`, 400, FIRST);
    await expectPage(`${ORIGIN}/blocklist`, 405, FIRST, { method: "PUT" });
  });

  it("the block and voicemail lists", async () => {
    const url = (await buildListsLink(ORIGIN, TEST_LINK_SECRET, 3600))!;
    await expectPage(url, 200, FIRST);
    await expectPage(tamperSignature(url), 400, FIRST);
    await expectPage(url, 405, FIRST, POST);
  });

  it("a Google link that is wrong, expired or used with another method", async () => {
    await expectPage(`${ORIGIN}/google/nothing`, 404, FIRST);
    await expectPage(await googleLink("confirm", "gone", -10), 400, FIRST);
    await expectPage(await googleLink("confirm", "gone"), 404, FIRST);
    await expectPage(await googleLink("save-contact", "gone"), 404, FIRST);
    await expectPage(await googleLink("confirm", "gone"), 405, FIRST, { method: "PUT" });
  });

  it("connecting Google", async () => {
    await expectPage(tamperSignature((await googleLink("connect", "owner"))!), 400, FIRST);
    await expectPage(await googleLink("connect", "owner"), 503, FIRST, {}, { GOOGLE_CLIENT_ID: "" });
    await expectPage(await googleLink("connect", "owner"), 405, FIRST, POST);
    await expectPage(`${ORIGIN}/google/callback?error=access_denied`, 400, FIRST);
    await expectPage(`${ORIGIN}/google/callback`, 405, FIRST, POST);
  });
});

describe("a page about one item shows the item's line", () => {
  async function booking(id: string, lineId: string | null, status = "pending"): Promise<void> {
    await env.DB.prepare(
      `INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, guest_name, guest_email, email_is_new, reason, event_id, calendar_id, created_at, line_id)
       VALUES (?1, ?2, 'call', '2027-01-05T17:00:00.000Z', '2027-01-05T17:30:00.000Z', ?3, 'Sam Example', NULL, 0, 'A website quote', NULL, 'primary', ?4, ?5)`,
    )
      .bind(id, status, NUMBER, new Date().toISOString(), lineId)
      .run();
  }

  it("a proposed time: asking, refusing, deciding and what was decided before", async () => {
    await booking("b-other", "other-id");
    await expectPage(await googleLink("confirm", "b-other"), 200, OTHER);
    // Without an email address or an event there is nothing to confirm.
    await expectPage(await googleLink("confirm", "b-other"), 409, OTHER, POST);
    await expectPage(await googleLink("decline", "b-other"), 200, OTHER, POST);
    await expectPage(await googleLink("confirm", "b-other"), 200, OTHER);
  });

  it("a proposed time while Google is not connected, and an interview request", async () => {
    await booking("b-other", "other-id");
    await booking("b-interview", "other-id", "interview");
    google = null;
    await expectPage(await googleLink("confirm", "b-other"), 503, OTHER, POST);
    await expectPage(await googleLink("confirm", "b-interview"), 404, OTHER);
  });

  it("the default line for an item stored without a line, or with one that is gone", async () => {
    await booking("b-none", null);
    await booking("b-gone", "gone-id");
    await expectPage(await googleLink("confirm", "b-none"), 200, FIRST);
    await expectPage(await googleLink("confirm", "b-gone"), 200, FIRST);
  });

  it("a contact to save: asking, saving and saving again", async () => {
    await env.DB.prepare("INSERT INTO contact_suggestions (id, kind, phone, name, organization, email, status, created_at, line_id) VALUES ('c-other', 'new', ?1, 'Robin New', 'New Co', 'robin@example.test', 'open', ?2, 'other-id')")
      .bind(NUMBER, new Date().toISOString())
      .run();
    const url = await googleLink("save-contact", "c-other");
    await expectPage(url, 200, OTHER);
    await expectPage(url, 200, OTHER, POST);
    await expectPage(url, 200, OTHER, POST);
  });
});
