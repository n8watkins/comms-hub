// The manual block list: storage, and the small confirmation pages behind the signed links.
//
// A GET on a signed link only shows a confirmation page; email scanners that prefetch links therefore
// change nothing. Only a POST from that page (with the same signed fields) blocks or unblocks.

import { escapeHtml } from "./emailkit";
import { LINK_PATH, PAGE_LINK_TTL_SECONDS, buildLink, isAction, verifyLink, type LinkAction } from "./links";
import { kicker, note, outcome, ownerPage, postButton, type PageButtonTone } from "./pagekit";
import { formatPhone } from "./phone";

export async function isBlocked(db: D1Database, number: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 AS hit FROM blocked_numbers WHERE number = ?1").bind(number).first();
  return row !== null;
}

export async function addBlock(db: D1Database, number: string, note: string | null): Promise<void> {
  await db
    .prepare("INSERT OR IGNORE INTO blocked_numbers (number, note, created_at) VALUES (?1, ?2, ?3)")
    .bind(number, note, new Date().toISOString())
    .run();
}

export async function removeBlock(db: D1Database, number: string): Promise<void> {
  await db.prepare("DELETE FROM blocked_numbers WHERE number = ?1").bind(number).run();
}

// -- Pages ------------------------------------------------------------------------------------

const MAX_FORM_BYTES = 4096;
const PAGE_LABEL = "Block list";

/** A page in the shared owner style (pagekit.ts): the label, then the given body. */
function page(status: number, title: string, body: string): Response {
  return ownerPage(status, { title, body: `${kicker(PAGE_LABEL)}${body}` });
}

interface SignedFields {
  action: LinkAction;
  number: string;
  exp: number;
  sig: string;
}

function readFields(get: (name: string) => string | null): SignedFields | null {
  const action = get("action");
  const number = get("number");
  const exp = get("exp");
  const sig = get("sig");
  if (!isAction(action) || !number || !sig || !exp || !/^\d{1,12}$/.test(exp)) return null;
  return { action, number, exp: Number(exp), sig };
}

/** The POST form for a signed action. Block is red (the only red button), Unblock is the calm blue. */
function form(fields: SignedFields, label: string, tone: PageButtonTone = fields.action === "block" ? "danger" : "primary"): string {
  return postButton(LINK_PATH, label, tone, { action: fields.action, number: fields.number, exp: String(fields.exp), sig: fields.sig });
}

/** The number as the owner reads it, kept on one line. */
const num = (n: string): string => `<span class="nw">${escapeHtml(formatPhone(n) || n)}</span>`;

function invalidPage(reason: "expired" | "invalid"): Response {
  const text =
    reason === "expired"
      ? "This link has expired. Nothing was changed. Use the link in a newer call email, or make a new one with scripts/comms-block.mjs."
      : "This link is not valid. Nothing was changed.";
  return page(400, "Link not valid", `${outcome("Link not valid", "warn")}${note(text)}`);
}

async function opposite(origin: string, secret: string, fields: SignedFields): Promise<SignedFields | null> {
  const action: LinkAction = fields.action === "block" ? "unblock" : "block";
  const link = await buildLink(origin, secret, action, fields.number, PAGE_LINK_TTL_SECONDS);
  if (!link) return null;
  const url = new URL(link);
  const next = readFields((name) => url.searchParams.get(name));
  return next;
}

/** GET shows a confirmation page, POST carries the action out. Nothing else is accepted. */
export async function handleBlocklistRoute(request: Request, env: Pick<Env, "DB" | "LINK_SECRET">): Promise<Response> {
  const url = new URL(request.url);
  let fields: SignedFields | null;
  if (request.method === "GET") {
    fields = readFields((name) => url.searchParams.get(name));
  } else if (request.method === "POST") {
    const length = Number(request.headers.get("content-length") ?? "0");
    if (length > MAX_FORM_BYTES) return page(413, "Too large", `${outcome("Request too large", "warn")}${note("Nothing was changed.")}`);
    let data: FormData;
    try {
      data = await request.formData();
    } catch {
      return invalidPage("invalid");
    }
    fields = readFields((name) => {
      const value = data.get(name);
      return typeof value === "string" ? value : null;
    });
  } else {
    const res = page(405, "Not allowed", `${outcome("Not allowed", "warn")}${note("Nothing was changed.")}`);
    res.headers.set("allow", "GET, POST");
    return res;
  }
  if (!fields) return invalidPage("invalid");
  const check = await verifyLink(env.LINK_SECRET, fields.action, fields.number, fields.exp, fields.sig);
  if (check !== "ok") return invalidPage(check);

  const verb = fields.action === "block" ? "Block" : "Unblock";
  if (request.method === "GET") {
    const detail =
      fields.action === "block"
        ? "Calls from this number will be hung up on without being answered, and will cost nothing."
        : "Calls from this number will reach the assistant again.";
    return page(200, `${verb} number`, `<h1>${verb} ${num(fields.number)}?</h1><p class="note">${detail}</p>${form(fields, verb)}`);
  }

  try {
    if (fields.action === "block") await addBlock(env.DB, fields.number, "added from a signed link");
    else await removeBlock(env.DB, fields.number);
  } catch {
    return page(500, "Not saved", `${outcome("Not saved", "warn")}<p class="note">The change could not be saved, so ${num(fields.number)} is unchanged. Try again in a minute.</p>`);
  }
  const next = await opposite(url.origin, env.LINK_SECRET, fields);
  const title = fields.action === "block" ? "Blocked" : "Unblocked";
  const done =
    fields.action === "block"
      ? `${num(fields.number)} is now blocked. Calls from it are hung up on without being answered.`
      : `${num(fields.number)} is unblocked. Calls from it reach the assistant again.`;
  const undo = next ? `<p class="note">Changed your mind?</p>${form(next, next.action === "block" ? "Block again" : "Unblock", "secondary")}` : "";
  return page(200, title, `${outcome(title, "ok")}<p class="note">${done}</p>${undo}`);
}
