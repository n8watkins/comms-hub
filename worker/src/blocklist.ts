// The two number lists, their storage, and the small pages behind their signed links.
//
//   Block list      (blocked_numbers)   the call is rejected before anyone answers: no voicemail, no cost.
//   Voicemail list  (voicemail_numbers) the call skips the assistant and goes straight to voicemail.
//
// Both are enforced by the Worker on call.initiated (events.ts), never by the assistant. The block list
// is checked first, so a number on both lists is blocked. A signed link moves a number onto one list
// and off the other, so the two normally never overlap.
//
// A GET on a signed link only shows a confirmation page; email scanners that prefetch links therefore
// change nothing. Only a POST from that page (with the same signed fields) changes a list. The lists
// page (GET /lists/<expiry>/<signature>) shows both lists, each number with its undo.

import { assistantNameCapitalized } from "./assistant";
import { BLOCK_EXPLAIN, BLOCK_SHORT, dollars, escapeHtml, formatLocalTime, type NumberAction } from "./emailkit";
import {
  LINK_PATH,
  PAGE_LINK_TTL_SECONDS,
  buildLink,
  buildListsLink,
  hubListsUrl,
  isAction,
  verifyLink,
  verifyListsLink,
  type LinkAction,
} from "./links";
import { NUMBER_ACTION_ICON, svgIcon } from "./icons";
import { defaultLine, loadLines, type Line } from "./lines";
import { kicker, note, outcome, ownerPage, postButton, type PageButtonTone } from "./pagekit";
import { formatPhone } from "./phone";

// -- Storage ----------------------------------------------------------------------------------

export async function isBlocked(db: D1Database, number: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 AS hit FROM blocked_numbers WHERE number = ?1").bind(number).first();
  return row !== null;
}

export async function isVoicemailListed(db: D1Database, number: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 AS hit FROM voicemail_numbers WHERE number = ?1").bind(number).first();
  return row !== null;
}

/** Where a number stands on the two lists. */
export interface ListState {
  blocked: boolean;
  voicemail: boolean;
}

/** Both lists for one number; a list that cannot be read counts as "not on it". */
export async function listState(db: D1Database, number: string | null): Promise<ListState> {
  if (!number) return { blocked: false, voicemail: false };
  const [blocked, voicemail] = await Promise.all([isBlocked(db, number).catch(() => false), isVoicemailListed(db, number).catch(() => false)]);
  return { blocked, voicemail };
}

/** Blocks a number and takes it off the voicemail list (that second step is best effort: the block wins anyway). */
export async function addBlock(db: D1Database, number: string, note: string | null): Promise<void> {
  await db
    .prepare("INSERT OR IGNORE INTO blocked_numbers (number, note, created_at) VALUES (?1, ?2, ?3)")
    .bind(number, note, new Date().toISOString())
    .run();
  await db.prepare("DELETE FROM voicemail_numbers WHERE number = ?1").bind(number).run().catch(() => undefined);
}

export async function removeBlock(db: D1Database, number: string): Promise<void> {
  await db.prepare("DELETE FROM blocked_numbers WHERE number = ?1").bind(number).run();
}

/** Puts a number on the voicemail list and takes it off the block list, in one batch. */
export async function addVoicemail(db: D1Database, number: string, note: string | null): Promise<void> {
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO voicemail_numbers (number, note, created_at) VALUES (?1, ?2, ?3)").bind(number, note, new Date().toISOString()),
    db.prepare("DELETE FROM blocked_numbers WHERE number = ?1").bind(number),
  ]);
}

export async function removeVoicemail(db: D1Database, number: string): Promise<void> {
  await db.prepare("DELETE FROM voicemail_numbers WHERE number = ?1").bind(number).run();
}

export interface ListedNumber {
  number: string;
  createdAt: string;
}

const LIST_LIMIT = 200;

export async function listNumbers(db: D1Database, list: "blocked" | "voicemail"): Promise<ListedNumber[]> {
  const table = list === "blocked" ? "blocked_numbers" : "voicemail_numbers";
  const rows = await db.prepare(`SELECT number, created_at FROM ${table} ORDER BY created_at DESC, number LIMIT ${LIST_LIMIT}`).all<{ number: string; created_at: string }>();
  return rows.results.map((r) => ({ number: r.number, createdAt: r.created_at }));
}

// -- The two actions, as every email and page offers them -------------------------------------------

/** What one voicemail call costs, roughly: a short answered call with a greeting and a recording. */
export const VOICEMAIL_CALL_CENTS = 1;

/** The label and plain line of each action. */
export function actionWords(kind: LinkAction, assistantVar?: string): { label: string; explain: string; short: string } {
  const name = assistantNameCapitalized(assistantVar);
  switch (kind) {
    case "block":
      return { label: "Block", explain: BLOCK_EXPLAIN, short: BLOCK_SHORT };
    case "unblock":
      return { label: "Unblock", explain: `Unblock lets calls from this number reach ${name} again.`, short: `Unblock: ${name} answers again.` };
    case "voicemail":
      return {
        label: "Send to voicemail",
        explain: `Send to voicemail skips ${name} from now on, about ${dollars(VOICEMAIL_CALL_CENTS)} a call.`,
        short: `Voicemail: skips ${name}, about ${dollars(VOICEMAIL_CALL_CENTS)} a call.`,
      };
    case "unvoicemail":
      return { label: `Let ${name} answer`, explain: `Let ${name} answer takes this number off your voicemail list.`, short: "Takes it off your voicemail list." };
  }
}

/**
 * The two actions for a number: Block (or Unblock), then Send to voicemail (or its undo). Empty when
 * the number cannot be acted on (no number, or LINK_SECRET is not usable).
 */
export async function numberActions(origin: string, secret: string, number: string | null, state: ListState, ttlSeconds: number, assistantVar?: string): Promise<NumberAction[]> {
  if (!number) return [];
  const kinds: LinkAction[] = [state.blocked ? "unblock" : "block", state.voicemail ? "unvoicemail" : "voicemail"];
  const out: NumberAction[] = [];
  for (const kind of kinds) {
    const href = await buildLink(origin, secret, kind, number, ttlSeconds);
    if (href) out.push({ kind, href, ...actionWords(kind, assistantVar) });
  }
  return out;
}

// -- Pages ------------------------------------------------------------------------------------

const MAX_FORM_BYTES = 4096;

const PAGE_LABEL: Record<LinkAction, string> = { block: "Block list", unblock: "Block list", voicemail: "Voicemail list", unvoicemail: "Voicemail list" };

type PageEnv = Pick<Env, "DB" | "LINK_SECRET"> & Partial<Pick<Env, "ASSISTANT_NAME" | "HUB_URL">>;

/** The line these pages show: the lists cover every line, so it is the default one. */
const pageLine = async (env: PageEnv): Promise<Line> => defaultLine(await loadLines(env.DB));

/** A page in the shared owner style (pagekit.ts): the label, then the given body. */
function page(line: Line, status: number, title: string, body: string, label = "Block list"): Response {
  return ownerPage(status, { line, title, body: `${kicker(label)}${body}` });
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

/** The POST form for a signed action. Block is red (the only red button); the others are the calm blue. */
function form(fields: SignedFields, label: string, tone: PageButtonTone = fields.action === "block" ? "danger" : "primary"): string {
  return postButton(LINK_PATH, label, tone, { action: fields.action, number: fields.number, exp: String(fields.exp), sig: fields.sig }, NUMBER_ACTION_ICON[fields.action]);
}

/** The number as the owner reads it, kept on one line. */
const num = (n: string): string => `<span class="nw">${escapeHtml(formatPhone(n) || n)}</span>`;

function invalidPage(line: Line, reason: "expired" | "invalid"): Response {
  const text =
    reason === "expired"
      ? "This link has expired. Nothing was changed. Use the link in a newer call email, or make a new one with scripts/comms-block.mjs."
      : "This link is not valid. Nothing was changed.";
  return page(line, 400, "Link not valid", `${outcome("Link not valid", "warn")}${note(text)}`);
}

async function signedFields(origin: string, secret: string, action: LinkAction, number: string): Promise<SignedFields | null> {
  const link = await buildLink(origin, secret, action, number, PAGE_LINK_TTL_SECONDS);
  if (!link) return null;
  const url = new URL(link);
  return readFields((name) => url.searchParams.get(name));
}

const OPPOSITE: Record<LinkAction, LinkAction> = { block: "unblock", unblock: "block", voicemail: "unvoicemail", unvoicemail: "voicemail" };

/** The link to the lists page from a result page: the Hub's when there is one, else the signed page. */
async function listsLink(origin: string, env: PageEnv): Promise<string> {
  const href = hubListsUrl(env.HUB_URL) ?? (await buildListsLink(origin, env.LINK_SECRET, PAGE_LINK_TTL_SECONDS));
  return href ? `<p><a class="textlink" href="${escapeHtml(href)}">See your block and voicemail lists</a></p>` : "";
}

/** GET shows a confirmation page, POST carries the action out. Nothing else is accepted. */
export async function handleBlocklistRoute(request: Request, env: PageEnv): Promise<Response> {
  const url = new URL(request.url);
  const line = await pageLine(env);
  let fields: SignedFields | null;
  if (request.method === "GET") {
    fields = readFields((name) => url.searchParams.get(name));
  } else if (request.method === "POST") {
    const length = Number(request.headers.get("content-length") ?? "0");
    if (length > MAX_FORM_BYTES) return page(line, 413, "Too large", `${outcome("Request too large", "warn")}${note("Nothing was changed.")}`);
    let data: FormData;
    try {
      data = await request.formData();
    } catch {
      return invalidPage(line, "invalid");
    }
    fields = readFields((name) => {
      const value = data.get(name);
      return typeof value === "string" ? value : null;
    });
  } else {
    const res = page(line, 405, "Not allowed", `${outcome("Not allowed", "warn")}${note("Nothing was changed.")}`);
    res.headers.set("allow", "GET, POST");
    return res;
  }
  if (!fields) return invalidPage(line, "invalid");
  const check = await verifyLink(env.LINK_SECRET, fields.action, fields.number, fields.exp, fields.sig);
  if (check !== "ok") return invalidPage(line, check);

  const name = assistantNameCapitalized(env.ASSISTANT_NAME);
  const label = PAGE_LABEL[fields.action];
  const words = actionWords(fields.action, env.ASSISTANT_NAME);
  if (request.method === "GET") {
    const state = await listState(env.DB, fields.number);
    const n = num(fields.number);
    const confirm: Record<LinkAction, { title: string; heading: string; detail: string }> = {
      block: {
        title: "Block number",
        heading: `Block ${n}?`,
        detail: `Calls from this number will be rejected before anyone answers. They cannot leave a voicemail, and they cost nothing.${state.voicemail ? " It also comes off your voicemail list." : ""}`,
      },
      unblock: { title: "Unblock number", heading: `Unblock ${n}?`, detail: `Calls from this number will reach ${name} again.` },
      voicemail: {
        title: "Send to voicemail",
        heading: `Send ${n} to voicemail?`,
        detail: `From now on, calls from this number skip ${name} and go straight to voicemail. You still get an email for each message. About ${dollars(VOICEMAIL_CALL_CENTS)} a call.${state.blocked ? " It also comes off your block list." : ""}`,
      },
      unvoicemail: { title: `Let ${name} answer`, heading: `Let ${name} answer ${n}?`, detail: `Calls from this number will reach ${name} again instead of going straight to voicemail.` },
    };
    const c = confirm[fields.action];
    return page(line, 200, c.title, `<h1>${c.heading}</h1><p class="note">${escapeHtml(c.detail)}</p>${form(fields, words.label)}`, label);
  }

  try {
    if (fields.action === "block") await addBlock(env.DB, fields.number, "added from a signed link");
    else if (fields.action === "unblock") await removeBlock(env.DB, fields.number);
    else if (fields.action === "voicemail") await addVoicemail(env.DB, fields.number, "added from a signed link");
    else await removeVoicemail(env.DB, fields.number);
  } catch {
    return page(line, 500, "Not saved", `${outcome("Not saved", "warn")}<p class="note">The change could not be saved, so ${num(fields.number)} is unchanged. Try again in a minute.</p>`, label);
  }
  const next = await signedFields(url.origin, env.LINK_SECRET, OPPOSITE[fields.action], fields.number);
  const n = num(fields.number);
  const done: Record<LinkAction, { title: string; text: string; undo: string }> = {
    block: { title: "Blocked", text: `${n} is now blocked. Calls from it are rejected before anyone answers.`, undo: "Unblock" },
    unblock: { title: "Unblocked", text: `${n} is unblocked. Calls from it reach ${escapeHtml(name)} again.`, undo: "Block again" },
    voicemail: { title: "Sent to voicemail", text: `${n} now goes straight to voicemail. ${escapeHtml(name)} will not answer it.`, undo: `Let ${escapeHtml(name)} answer` },
    unvoicemail: { title: `${name} answers again`, text: `${n} is off your voicemail list. Calls from it reach ${escapeHtml(name)} again.`, undo: "Send to voicemail again" },
  };
  const d = done[fields.action];
  const undo = next ? `<p class="note">Changed your mind?</p>${form(next, d.undo, next.action === "block" ? "danger" : "secondary")}` : "";
  return page(line, 200, d.title, `${outcome(d.title, "ok")}<p class="note">${d.text}</p>${undo}${await listsLink(url.origin, env)}`, label);
}

// -- The lists page ---------------------------------------------------------------------------------

/** Reads `/lists/<expiry>/<signature>`; null for any other shape. */
function readListsPath(pathname: string): { exp: number; sig: string } | null {
  const m = /^\/lists\/(\d{1,12})\/([A-Za-z0-9_-]{1,100})$/.exec(pathname);
  return m?.[1] && m[2] ? { exp: Number(m[1]), sig: m[2] } : null;
}

/** "Added Tue, Dec 1": the day a number went on a list. */
function addedOn(iso: string): string {
  const full = formatLocalTime(iso);
  const day = full.replace(/, \d{1,2}:\d{2} [AP]M .*$/, "");
  return day ? `Added ${day}` : "";
}

/**
 * GET /lists/<expiry>/<signature>: both lists, each number with its undo button (a signed POST, as on
 * the confirmation pages). Listing changes nothing.
 */
export async function handleListsRoute(request: Request, env: PageEnv): Promise<Response> {
  const line = await pageLine(env);
  if (request.method !== "GET" && request.method !== "HEAD") {
    const res = page(line, 405, "Not allowed", `${outcome("Not allowed", "warn")}${note("Nothing was changed.")}`, "Your lists");
    res.headers.set("allow", "GET");
    return res;
  }
  const url = new URL(request.url);
  const parsed = readListsPath(url.pathname);
  const check = parsed ? await verifyListsLink(env.LINK_SECRET, parsed.exp, parsed.sig) : "invalid";
  if (check !== "ok") {
    const text = check === "expired" ? "This link has expired. Open the lists again from a newer call email or call page." : "This link is not valid.";
    return page(line, 400, "Link not valid", `${outcome("Link not valid", "warn")}${note(text)}`, "Your lists");
  }
  let blocked: ListedNumber[];
  let voicemail: ListedNumber[];
  try {
    [blocked, voicemail] = await Promise.all([listNumbers(env.DB, "blocked"), listNumbers(env.DB, "voicemail")]);
  } catch {
    return page(line, 500, "Not available", `${outcome("Lists not available", "warn")}${note("The lists could not be read. Try again in a minute.")}`, "Your lists");
  }
  const name = assistantNameCapitalized(env.ASSISTANT_NAME);
  const rows = async (items: ListedNumber[], action: LinkAction, label: string): Promise<string> => {
    const out: string[] = [];
    for (const item of items) {
      const fields = await signedFields(url.origin, env.LINK_SECRET, action, item.number);
      const when = addedOn(item.createdAt);
      out.push(`<li><span><span class="num">${escapeHtml(formatPhone(item.number) || item.number)}</span>${when ? `<span class="when">${escapeHtml(when)}</span>` : ""}</span>${fields ? form(fields, label, "secondary") : ""}</li>`);
    }
    return `<ul class="rows">${out.join("")}</ul>`;
  };
  const section = async (title: string, explain: string, items: ListedNumber[], action: LinkAction, label: string, empty: string): Promise<string> =>
    `<h2 class="ih">${svgIcon(action === "unblock" ? "block" : "voicemail")}${escapeHtml(title)} <span class="count">${items.length}</span></h2><p class="note">${escapeHtml(explain)}</p>${items.length > 0 ? await rows(items, action, label) : `<p class="empty">${escapeHtml(empty)}</p>`}`;
  const body = [
    `<h1>Block and voicemail lists</h1>`,
    await section("Blocked", "Rejected before anyone answers. No voicemail, no cost.", blocked, "unblock", "Unblock", "No numbers are blocked."),
    await section("Straight to voicemail", `Skip ${name} and go straight to voicemail. About ${dollars(VOICEMAIL_CALL_CENTS)} a call.`, voicemail, "unvoicemail", `Let ${name} answer`, "No numbers go straight to voicemail."),
  ].join("");
  return page(line, 200, "Block and voicemail lists", body, "Your lists");
}
