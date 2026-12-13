// The owner's Google contacts as the clients show them, read from contacts_cache (google/contacts.ts).
// The cache has one row per phone number; here the rows of one person are put back together. The email
// address stays on the server, as in the call list.

import { GoogleError, type GoogleClient } from "../google/client";
import { createContact, lookupContact } from "../google/contacts";
import { clean } from "../summary";

/** A contact in the list. */
export interface ContactListItem {
  /** The Google resource name without its "people/" prefix, safe in a URL. */
  id: string;
  name: string;
  organization: string | null;
  /** In the owner's personal contact label, not a business contact. */
  personal: boolean;
  /** E.164 numbers, in a stable order. */
  numbers: string[];
}

export interface ContactCall {
  id: string;
  startedAt: string;
  kind: "assistant" | "human" | "voicemail" | "missed" | "blocked";
  durationSecs: number | null;
}

export interface ContactDetail extends ContactListItem {
  /** The contact's numbers that are on the block list now. */
  blockedNumbers: string[];
  /** The latest calls from any of the numbers, newest first. */
  recentCalls: ContactCall[];
}

export const DEFAULT_CONTACT_LIMIT = 500;
export const MAX_CONTACT_LIMIT = 1000;
export const RECENT_CALLS = 10;

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isContactId(value: string): boolean {
  return ID.test(value);
}

interface Row {
  phone: string;
  resource_name: string;
  display_name: string;
  organization: string;
  is_personal: number;
}

const orNull = (value: string): string | null => (value === "" ? null : value);

/** "people/c123" to "c123"; null for a resource name that is not a safe id. */
export function idOf(resourceName: string): string | null {
  const id = resourceName.startsWith("people/") ? resourceName.slice("people/".length) : resourceName;
  return ID.test(id) ? id : null;
}

/** Puts the per-number rows of one or more people together, sorted by name. Pure. */
export function groupContacts(rows: readonly Row[]): ContactListItem[] {
  const byId = new Map<string, ContactListItem>();
  for (const row of rows) {
    const id = idOf(row.resource_name);
    if (!id) continue;
    const existing = byId.get(id);
    if (existing) {
      if (!existing.numbers.includes(row.phone)) existing.numbers.push(row.phone);
      continue;
    }
    const organization = orNull(clean(row.organization, 100));
    const name = clean(row.display_name, 100) || organization || row.phone;
    byId.set(id, { id, name, organization, personal: row.is_personal === 1, numbers: [row.phone] });
  }
  const out = [...byId.values()];
  for (const c of out) c.numbers.sort();
  return out.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id));
}

/** Escapes LIKE wildcards so a search for "50%" finds the text, not everything. */
function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export async function listContacts(db: D1Database, opts: { query: string; limit: number }): Promise<{ contacts: ContactListItem[]; total: number }> {
  const query = opts.query.trim().slice(0, 60);
  const where = query === "" ? "" : "WHERE display_name LIKE ?1 ESCAPE '\\' OR organization LIKE ?1 ESCAPE '\\' OR phone LIKE ?1 ESCAPE '\\'";
  const statement = db.prepare(`SELECT phone, resource_name, display_name, organization, is_personal FROM contacts_cache ${where}`);
  const { results } = await (query === "" ? statement : statement.bind(likePattern(query))).all<Row>();
  const all = groupContacts(results);
  const limit = Math.max(1, Math.min(MAX_CONTACT_LIMIT, Math.floor(opts.limit)));
  return { contacts: all.slice(0, limit), total: all.length };
}

export async function getContact(db: D1Database, id: string): Promise<ContactDetail | null> {
  const { results } = await db
    .prepare("SELECT phone, resource_name, display_name, organization, is_personal FROM contacts_cache WHERE resource_name = ?1 OR resource_name = ?2")
    .bind(`people/${id}`, id)
    .all<Row>();
  const [contact] = groupContacts(results);
  if (!contact) return null;
  const marks = contact.numbers.map((_, i) => `?${i + 1}`).join(", ");
  const [blocked, calls] = await Promise.all([
    db
      .prepare(`SELECT number FROM blocked_numbers WHERE number IN (${marks}) ORDER BY number`)
      .bind(...contact.numbers)
      .all<{ number: string }>(),
    db
      .prepare(
        `SELECT c.call_session_id AS id, COALESCE(c.started_at, c.received_at) AS started_at, c.duration_secs, c.route,
                EXISTS (SELECT 1 FROM call_recordings r WHERE r.call_session_id = c.call_session_id) AS has_recording
         FROM calls c WHERE c.from_number IN (${marks})
         ORDER BY c.received_at DESC, c.call_session_id DESC LIMIT ${RECENT_CALLS}`,
      )
      .bind(...contact.numbers)
      .all<{ id: string; started_at: string; duration_secs: number | null; route: string | null; has_recording: number }>(),
  ]);
  return {
    ...contact,
    blockedNumbers: blocked.results.map((r) => r.number),
    recentCalls: calls.results.map((r) => ({
      id: r.id,
      startedAt: r.started_at,
      kind: r.route === "blocked" || r.route === "human" || r.route === "assistant" ? r.route : r.has_recording === 1 ? "voicemail" : "missed",
      durationSecs: r.duration_secs,
    })),
  };
}

// -- Saving a contact from the app ----------------------------------------------------------------------

export const MAX_NAME_LENGTH = 100;

export interface NewContactInput {
  name: string;
  number: string;
  company: string | null;
}

export type NewContactParse = { ok: true; value: NewContactInput } | { ok: false; code: "bad_name" | "bad_number" | "bad_company"; message: string };

const E164_STRICT = /^\+[1-9]\d{6,14}$/;

/** Strict: the number must already be E.164 (the app sends it that way), the name and company plain text. Pure. */
export function parseNewContact(body: Record<string, unknown>): NewContactParse {
  const name = typeof body.name === "string" ? clean(body.name, MAX_NAME_LENGTH + 1) : "";
  if (name === "" || name.length > MAX_NAME_LENGTH || name.includes("[link removed]")) {
    return { ok: false, code: "bad_name", message: "Give the contact a name of up to 100 characters." };
  }
  if (typeof body.number !== "string" || !E164_STRICT.test(body.number)) {
    return { ok: false, code: "bad_number", message: "The number must be in international form, such as +15555550100." };
  }
  let company: string | null = null;
  if (body.company !== undefined && body.company !== null) {
    if (typeof body.company !== "string") return { ok: false, code: "bad_company", message: "The company must be text." };
    const text = clean(body.company, MAX_NAME_LENGTH + 1);
    if (text.length > MAX_NAME_LENGTH || text.includes("[link removed]")) return { ok: false, code: "bad_company", message: "The company can be up to 100 characters." };
    company = text === "" ? null : text;
  }
  return { ok: true, value: { name, number: body.number, company } };
}

/** Google refused because the stored token was not granted the contacts scope (read-only or missing). */
export function isScopeMissing(error: unknown): boolean {
  if (!(error instanceof GoogleError) || error.status !== 403) return false;
  const reason = error.reason ?? "";
  return /insufficient|scope|permission_denied/i.test(reason) || /insufficient|scope/i.test(error.message);
}

export type SaveContactResult =
  | { ok: true; created: boolean; contact: { name: string; organization: string | null; personal: boolean } }
  | { ok: false; reason: "no_google" | "needs_write_permission" | "failed" };

/**
 * Creates the contact in Google Contacts (label from the settings) and puts it in contacts_cache, so it is known at once.
 * A number that already belongs to a contact is not saved again: the existing contact comes back with `created: false`.
 */
export async function saveNewContact(
  deps: { db: D1Database; google: GoogleClient | null; labelName: string; log: (event: string, data?: Record<string, unknown>) => void },
  input: NewContactInput,
): Promise<SaveContactResult> {
  const existing = await lookupContact(deps.db, input.number);
  if (existing) {
    return { ok: true, created: false, contact: { name: existing.display_name, organization: existing.organization || null, personal: existing.is_personal === 1 } };
  }
  if (!deps.google) return { ok: false, reason: "no_google" };
  let resource: string;
  try {
    resource = await createContact(deps.google, { phone: input.number, name: input.name, organization: input.company, label: deps.labelName });
  } catch (error) {
    if (isScopeMissing(error)) return { ok: false, reason: "needs_write_permission" };
    deps.log("contact_save_failed", { message: String(error) });
    return { ok: false, reason: "failed" };
  }
  await deps.db
    .prepare(
      `INSERT OR REPLACE INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at)
       VALUES (?1, ?2, ?3, ?4, ?5, NULL, 0, ?6)`,
    )
    .bind(input.number, resource, input.name, input.name.split(" ")[0] ?? input.name, input.company ?? "", new Date().toISOString())
    .run();
  return { ok: true, created: true, contact: { name: input.name, organization: input.company, personal: false } };
}
