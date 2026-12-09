// Google Contacts (People API): phone normalization, the D1 cache, the refresh job, and creating or
// updating one contact. The assistant only ever sees the privacy-filtered variables (see variables.ts);
// the email address stays on this side.

import { isE164 } from "../links";
import { GoogleError, type GoogleClient } from "./client";
import type { ContactSettings } from "./config";

const PEOPLE = "https://people.googleapis.com/v1";
const PAGE_SIZE = 1000;
/** A hard stop on paging so a runaway token loop cannot run forever (1000 contacts per page). */
const MAX_PAGES = 30;
const CHUNK = 50;
const CLAIM_TTL_MS = 5 * 60 * 1000;

// -- Phone numbers --------------------------------------------------------------------------------

/**
 * A phone number as E.164, or null. A leading "+" is trusted; otherwise a US number is assumed:
 * ten digits, or eleven starting with 1. Anything after an extension marker is dropped.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const main = raw.split(/\s*(?:ext\.?|x|#)\s*\d+\s*$/i)[0] ?? "";
  const digits = main.replace(/\D/g, "");
  if (digits === "") return null;
  let e164: string;
  if (main.trim().startsWith("+")) e164 = `+${digits}`;
  else if (digits.length === 10) e164 = `+1${digits}`;
  else if (digits.length === 11 && digits.startsWith("1")) e164 = `+${digits}`;
  else return null;
  return isE164(e164) ? e164 : null;
}

// -- People API shapes -----------------------------------------------------------------------------

interface Person {
  resourceName?: string;
  etag?: string;
  names?: Array<{ displayName?: string; givenName?: string; familyName?: string }>;
  phoneNumbers?: Array<{ value?: string; canonicalForm?: string }>;
  emailAddresses?: Array<{ value?: string; metadata?: { primary?: boolean } }>;
  organizations?: Array<{ name?: string }>;
  memberships?: Array<{ contactGroupMembership?: { contactGroupResourceName?: string } }>;
  metadata?: { sources?: Array<{ type?: string; id?: string; etag?: string }> };
}

export interface ContactRow {
  phone: string;
  resource_name: string;
  display_name: string;
  first_name: string;
  organization: string;
  email: string | null;
  is_personal: 0 | 1;
}

const text = (value: unknown, max = 120): string =>
  typeof value === "string"
    ? // eslint-disable-next-line no-control-regex
      value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max)
    : "";

/** The cache rows for one person: one per phone number. Pure, so tests need no network. */
export function rowsForPerson(person: Person, personalGroups: ReadonlySet<string>): ContactRow[] {
  const resource = text(person.resourceName, 80);
  if (!resource) return [];
  const name = person.names?.[0];
  const org = text(person.organizations?.[0]?.name);
  const display = text(name?.displayName) || org;
  const first = text(name?.givenName) || text(name?.displayName).split(" ")[0] || "";
  const primary = person.emailAddresses?.find((e) => e.metadata?.primary) ?? person.emailAddresses?.[0];
  const email = text(primary?.value, 200) || null;
  const personal = (person.memberships ?? []).some((m) => personalGroups.has(m.contactGroupMembership?.contactGroupResourceName ?? ""));
  const seen = new Set<string>();
  const rows: ContactRow[] = [];
  for (const p of person.phoneNumbers ?? []) {
    const phone = normalizePhone(p.canonicalForm) ?? normalizePhone(p.value);
    if (!phone || seen.has(phone)) continue;
    seen.add(phone);
    rows.push({ phone, resource_name: resource, display_name: display, first_name: first, organization: org, email, is_personal: personal ? 1 : 0 });
  }
  return rows;
}

// -- Reading from Google --------------------------------------------------------------------------

interface GroupList {
  contactGroups?: Array<{ resourceName?: string; name?: string; formattedName?: string; groupType?: string }>;
  nextPageToken?: string;
}

/** Resource name by label name (case-insensitive), user labels only. */
export async function listGroups(google: GoogleClient): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let token: string | undefined;
  for (let page = 0; page < 5; page++) {
    const query = new URLSearchParams({ pageSize: "1000", groupFields: "name,groupType" });
    if (token) query.set("pageToken", token);
    const data = await google.json<GroupList>("GET", `${PEOPLE}/contactGroups?${query.toString()}`);
    for (const g of data?.contactGroups ?? []) {
      if (g.groupType === "USER_CONTACT_GROUP" && g.resourceName && g.name) out.set(g.name.trim().toLowerCase(), g.resourceName);
    }
    token = data?.nextPageToken;
    if (!token) break;
  }
  return out;
}

interface ConnectionList {
  connections?: Person[];
  nextPageToken?: string;
}

// -- The cache --------------------------------------------------------------------------------------

export interface CachedContact {
  phone: string;
  resource_name: string;
  display_name: string;
  first_name: string;
  organization: string;
  email: string | null;
  is_personal: number;
  refreshed_at: string;
}

export async function lookupContact(db: D1Database, phone: string): Promise<CachedContact | null> {
  return db
    .prepare("SELECT phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at FROM contacts_cache WHERE phone = ?1")
    .bind(phone)
    .first<CachedContact>();
}

async function getState(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM google_state WHERE key = ?1").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

/** When the cache was last refreshed completely, as ms, or null when it never was. */
export async function lastRefreshMs(db: D1Database): Promise<number | null> {
  const value = await getState(db, "contacts_refreshed_at");
  const ms = value ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? null : ms;
}

export async function cacheIsStale(db: D1Database, staleMs: number, nowMs = Date.now()): Promise<boolean> {
  const last = await lastRefreshMs(db);
  return last === null || nowMs - last > staleMs;
}

/** Only one refresh runs at a time; a claim older than five minutes is assumed abandoned. */
async function claimRefresh(db: D1Database, nowMs: number): Promise<boolean> {
  const now = new Date(nowMs).toISOString();
  const stale = new Date(nowMs - CLAIM_TTL_MS).toISOString();
  const result = await db
    .prepare(
      `INSERT INTO google_state (key, value) VALUES ('contacts_claimed_at', ?1)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE google_state.value < ?2`,
    )
    .bind(now, stale)
    .run();
  return result.meta.changes === 1;
}

async function releaseRefresh(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM google_state WHERE key = 'contacts_claimed_at'").run();
}

export type RefreshOutcome = { ok: true; contacts: number; numbers: number } | { ok: false; reason: "busy" | "error"; message?: string };

/**
 * Pulls every contact through the People API (paged) and replaces the cache. Rows are written as the
 * pages arrive and rows that were not seen are deleted only after the last page succeeded, so a failure
 * halfway leaves the old cache in place.
 */
export async function refreshContacts(db: D1Database, google: GoogleClient, settings: ContactSettings, nowMs = Date.now()): Promise<RefreshOutcome> {
  if (!(await claimRefresh(db, nowMs))) return { ok: false, reason: "busy" };
  const stamp = new Date(nowMs).toISOString();
  try {
    const groups = await listGroups(google);
    const personalGroup = groups.get(settings.labelPersonal.toLowerCase());
    const personalGroups = new Set(personalGroup ? [personalGroup] : []);
    let contacts = 0;
    let numbers = 0;
    let token: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({
        personFields: "names,phoneNumbers,emailAddresses,organizations,memberships",
        pageSize: String(PAGE_SIZE),
      });
      if (token) query.set("pageToken", token);
      const data = await google.json<ConnectionList>("GET", `${PEOPLE}/people/me/connections?${query.toString()}`);
      const rows = (data?.connections ?? []).flatMap((p) => rowsForPerson(p, personalGroups));
      contacts += data?.connections?.length ?? 0;
      numbers += rows.length;
      for (let i = 0; i < rows.length; i += CHUNK) {
        await db.batch(
          rows.slice(i, i + CHUNK).map((r) =>
            db
              .prepare(
                `INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(phone) DO UPDATE SET resource_name = excluded.resource_name, display_name = excluded.display_name,
                   first_name = excluded.first_name, organization = excluded.organization, email = excluded.email,
                   is_personal = excluded.is_personal, refreshed_at = excluded.refreshed_at`,
              )
              .bind(r.phone, r.resource_name, r.display_name, r.first_name, r.organization, r.email, r.is_personal, stamp),
          ),
        );
      }
      token = data?.nextPageToken;
      if (!token) break;
    }
    if (token) throw new GoogleError("too many contact pages", null);
    await db.batch([
      db.prepare("DELETE FROM contacts_cache WHERE refreshed_at < ?1").bind(stamp),
      db
        .prepare("INSERT INTO google_state (key, value) VALUES ('contacts_refreshed_at', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(stamp),
    ]);
    return { ok: true, contacts, numbers };
  } catch (error) {
    return { ok: false, reason: "error", message: error instanceof GoogleError ? error.message : "unexpected error" };
  } finally {
    await releaseRefresh(db);
  }
}

// -- Creating and updating a contact -----------------------------------------------------------------

async function groupResource(google: GoogleClient, label: string): Promise<string> {
  const existing = (await listGroups(google)).get(label.toLowerCase());
  if (existing) return existing;
  const created = await google.json<{ resourceName?: string }>("POST", `${PEOPLE}/contactGroups`, { contactGroup: { name: label } });
  if (!created?.resourceName) throw new GoogleError("the label could not be created", null);
  return created.resourceName;
}

function nameParts(full: string): { givenName: string; familyName?: string } {
  const parts = full.trim().split(/\s+/);
  const givenName = parts[0] ?? full;
  const rest = parts.slice(1).join(" ");
  return rest ? { givenName, familyName: rest } : { givenName };
}

/**
 * Creates a contact with everything known: the name, the number they called from, a different callback
 * number (typed "Callback"), the company and job title (one `organizations` entry, which the People API
 * gives a `name` and a `title`), the email and the label.
 */
export async function createContact(
  google: GoogleClient,
  contact: {
    phone: string;
    name: string;
    organization?: string | null;
    jobTitle?: string | null;
    email?: string | null;
    callbackPhone?: string | null;
    label: string;
  },
): Promise<string> {
  const group = await groupResource(google, contact.label);
  const phones: Array<Record<string, string>> = [{ value: contact.phone }];
  if (contact.callbackPhone && contact.callbackPhone !== contact.phone) phones.push({ value: contact.callbackPhone, type: "Callback" });
  const body: Record<string, unknown> = {
    names: [nameParts(contact.name)],
    phoneNumbers: phones,
    memberships: [{ contactGroupMembership: { contactGroupResourceName: group } }],
  };
  if (contact.email) body.emailAddresses = [{ value: contact.email }];
  if (contact.organization || contact.jobTitle) {
    body.organizations = [{ ...(contact.organization ? { name: contact.organization } : {}), ...(contact.jobTitle ? { title: contact.jobTitle } : {}) }];
  }
  const created = await google.json<Person>("POST", `${PEOPLE}/people:createContact?personFields=names`, body);
  if (!created?.resourceName) throw new GoogleError("the contact could not be created", null);
  return created.resourceName;
}

/** Adds an email address to an existing contact (read first for its current etag, then patch). */
export async function addEmailToContact(google: GoogleClient, resourceName: string, email: string): Promise<void> {
  if (!/^people\/[A-Za-z0-9_-]+$/.test(resourceName)) throw new GoogleError("bad contact id", null);
  const current = await google.json<Person>("GET", `${PEOPLE}/${resourceName}?personFields=emailAddresses,metadata`);
  if (!current) throw new GoogleError("the contact was not found", 404);
  const emails = current.emailAddresses ?? [];
  if (emails.some((e) => e.value?.toLowerCase() === email.toLowerCase())) return;
  const sources = current.metadata?.sources ?? [];
  await google.json<Person>("PATCH", `${PEOPLE}/${resourceName}:updateContact?updatePersonFields=emailAddresses&personFields=emailAddresses`, {
    metadata: { sources },
    emailAddresses: [...emails.map((e) => ({ value: e.value })), { value: email }],
  });
}
