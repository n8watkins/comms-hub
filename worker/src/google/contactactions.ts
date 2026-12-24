// "Save contact" and "Add this email to <name>": two buttons in the summary email, never automatic.
//
// The suggestion (name, number, email) is stored in D1 and the link carries only its random id, so an
// email address never travels in a URL. GET shows a page, POST does it, once.

import { escapeHtml } from "../emailkit";
import { lineById, type Line } from "../lines";
import { EMAIL_LINK_TTL_SECONDS, buildGoogleLink } from "../links";
import { formatPhone } from "../phone";
import type { QuietAction } from "../summaryemail";
import { givenCallback, givenEmail, type SummaryFields } from "../summaryfields";
import { addEmailToContact, createContact, lookupContact } from "./contacts";
import type { GoogleClient } from "./client";
import type { Tone } from "../emailkit";
import { fieldsPanel, kicker, note, outcome, ownerPage, postButton, simplePage } from "./pages";
import { newId } from "./bookings";

const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

export function validEmail(value: string): boolean {
  return value.length <= 200 && EMAIL.test(value);
}

export interface SuggestionRow {
  id: string;
  kind: "new" | "email";
  phone: string;
  name: string;
  organization: string | null;
  email: string | null;
  resource_name: string | null;
  status: "open" | "claimed" | "done";
  /** The caller's own job title, when the summary has one (migration 0008). */
  job_title: string | null;
  /** A callback number the caller gave that differs from `phone` (migration 0008). */
  callback_phone: string | null;
  /** The line of the call it came from (migration 0024): the saved contact gets that line's label. */
  line_id?: string | null;
}

/** Exactly what Save contact puts into Google Contacts, as labeled rows (the confirm page lists these). */
export function savedFields(row: Pick<SuggestionRow, "name" | "organization" | "job_title" | "phone" | "callback_phone" | "email">, labelName: string): Array<[string, string]> {
  return [
    ["Name", row.name],
    ["Company", row.organization ?? ""],
    ["Job title", row.job_title ?? ""],
    ["Phone", formatPhone(row.phone)],
    ["Callback", row.callback_phone ? formatPhone(row.callback_phone) : ""],
    ["Email", row.email ?? ""],
    ["Label", labelName],
  ].filter((r): r is [string, string] => r[1] !== "");
}

/**
 * The contact actions for one call, shown as quiet links: "Save contact" when the caller is not in the
 * contacts and gave a name, "Add this email" when a known contact gave a different email. Rows are
 * created here.
 */
export async function contactActions(
  db: D1Database,
  origin: string,
  secret: string,
  phone: string | null,
  fields: SummaryFields,
  labelName: string,
  /** The line of the call (migration 0024), stored so the contact is saved with that line's label. */
  lineId: string | null = null,
): Promise<QuietAction[]> {
  if (!phone) return [];
  // Everything known about the caller: the email they gave (or said with the callback), a callback
  // number that differs from the one they called from, and their own job title when the summary has it.
  const email = givenEmail(fields).trim();
  const given = validEmail(email) ? email : null;
  const callback = givenCallback(fields, phone);
  const contact = await lookupContact(db, phone);
  let row: Omit<SuggestionRow, "status"> | null = null;
  let label = "";
  if (!contact && fields.callerName) {
    row = {
      id: newId(),
      kind: "new",
      phone,
      name: fields.callerName,
      organization: fields.organization || null,
      email: given,
      resource_name: null,
      job_title: fields.callerTitle || null,
      callback_phone: callback,
    };
    label = `Save contact (${labelName})`;
  } else if (contact && given && contact.email?.toLowerCase() !== given.toLowerCase()) {
    row = { id: newId(), kind: "email", phone, name: contact.display_name, organization: null, email: given, resource_name: contact.resource_name, job_title: null, callback_phone: null };
    label = `Add this email to ${contact.display_name}`.slice(0, 60);
  }
  if (!row) return [];
  const href = await buildGoogleLink(origin, secret, row.kind === "new" ? "save-contact" : "add-email", row.id, EMAIL_LINK_TTL_SECONDS);
  if (!href) return [];
  await db
    .prepare(
      "INSERT INTO contact_suggestions (id, kind, phone, name, organization, email, resource_name, status, created_at, job_title, callback_phone, line_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'open', ?8, ?9, ?10, ?11)",
    )
    .bind(row.id, row.kind, row.phone, row.name, row.organization, row.email, row.resource_name, new Date().toISOString(), row.job_title, row.callback_phone, lineId)
    .run();
  return [{ label, href, icon: row.kind === "new" ? "contactadd" : "email" }];
}

export interface ContactActionDeps {
  db: D1Database;
  google: GoogleClient | null;
  /** The label of a contact saved from a call on the default line (or any line, without `labelFor`). */
  labelName: string;
  /** The label for a suggestion's line (lines.ts contactLabelFor); without it every contact gets `labelName`. */
  labelFor?: (lineId: string | null) => string;
  log: (event: string, data?: Record<string, unknown>) => void;
}

/** The label a suggestion's contact is saved with: its line's. */
export function labelOf(deps: Pick<ContactActionDeps, "labelName" | "labelFor">, row: Pick<SuggestionRow, "line_id">): string {
  return deps.labelFor ? deps.labelFor(row.line_id ?? null) : deps.labelName;
}

const SUGGESTION_COLUMNS = "id, kind, phone, name, organization, email, resource_name, status, job_title, callback_phone, line_id";

export async function getSuggestion(db: D1Database, id: string): Promise<SuggestionRow | null> {
  return db.prepare(`SELECT ${SUGGESTION_COLUMNS} FROM contact_suggestions WHERE id = ?1`).bind(id).first<SuggestionRow>();
}

/** How long after a call its summary email (which makes the suggestion) may still arrive. */
export const SUGGESTION_WINDOW_MS = 3 * 3_600_000;

/**
 * The suggestion made for one call. A suggestion stores the caller's number, not the call, and is made
 * when the summary email is composed, shortly after the call; so it is the newest one for that number made
 * within SUGGESTION_WINDOW_MS after the call arrived.
 */
export async function suggestionForCall(db: D1Database, phone: string | null, receivedAt: string): Promise<SuggestionRow | null> {
  const start = Date.parse(receivedAt);
  if (!phone || Number.isNaN(start)) return null;
  return db
    .prepare(`SELECT ${SUGGESTION_COLUMNS} FROM contact_suggestions WHERE phone = ?1 AND created_at >= ?2 AND created_at < ?3 ORDER BY created_at DESC LIMIT 1`)
    .bind(phone, new Date(start).toISOString(), new Date(start + SUGGESTION_WINDOW_MS).toISOString())
    .first<SuggestionRow>();
}

/**
 * What acting on a suggestion came to. The signed links (handleContactLink) and the owner API
 * (api/owner.ts) both act through runSuggestion and only word the outcome differently.
 */
export type SuggestionOutcome = "done" | "already" | "in_progress" | "no_google" | "failed";

/** Saves the new contact, or adds the email to the known one, once. */
export async function runSuggestion(deps: ContactActionDeps, row: SuggestionRow): Promise<SuggestionOutcome> {
  if (row.status === "done") return "already";
  if (!deps.google) return "no_google";
  const claim = await deps.db.prepare("UPDATE contact_suggestions SET status = 'claimed' WHERE id = ?1 AND status = 'open'").bind(row.id).run();
  if (claim.meta.changes !== 1) return "in_progress";
  try {
    if (row.kind === "new") {
      const resource = await createContact(deps.google, {
        phone: row.phone,
        name: row.name,
        organization: row.organization,
        jobTitle: row.job_title,
        email: row.email,
        callbackPhone: row.callback_phone,
        label: labelOf(deps, row),
      });
      // Known from the next call on, without waiting for the next contacts refresh.
      await deps.db
        .prepare(
          `INSERT OR REPLACE INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)`,
        )
        .bind(row.phone, resource, row.name, row.name.split(" ")[0] ?? row.name, row.organization ?? "", row.email, new Date().toISOString())
        .run();
    } else if (row.resource_name && row.email) {
      await addEmailToContact(deps.google, row.resource_name, row.email);
      await deps.db.prepare("UPDATE contacts_cache SET email = ?2 WHERE phone = ?1").bind(row.phone, row.email).run();
    }
  } catch (error) {
    await deps.db.prepare("UPDATE contact_suggestions SET status = 'open' WHERE id = ?1 AND status = 'claimed'").bind(row.id).run();
    deps.log("contact_action_failed", { id: row.id, message: String(error) });
    return "failed";
  }
  await deps.db.prepare("UPDATE contact_suggestions SET status = 'done' WHERE id = ?1").bind(row.id).run();
  return "done";
}

/** GET shows the suggestion; POST saves it. The pages show the line of the call that made it, one of `lines`. */
export async function handleContactLink(request: Request, deps: ContactActionDeps, lines: readonly Line[], action: "save-contact" | "add-email", id: string): Promise<Response> {
  const row = await getSuggestion(deps.db, id);
  const line = lineById(lines, row?.line_id);
  const label = action === "save-contact" ? "Save contact" : "Add email";
  if (!row || (action === "save-contact") !== (row.kind === "new")) return simplePage(line, 404, "Not found", "This suggestion does not exist. Nothing was changed.", undefined, label);
  // A new contact lists exactly what is saved; adding an email shows the contact and the address.
  const panelHtml =
    row.kind === "new" ? fieldsPanel(savedFields(row, labelOf(deps, row))) : fieldsPanel([["Contact", row.name], ["Phone", formatPhone(row.phone)], ["New email", row.email ?? ""]].filter((r): r is [string, string] => r[1] !== ""));
  const result = (status: number, title: string, tone: Tone, message: string): Response =>
    ownerPage(status, { line, title, body: `${kicker(label)}${outcome(title, tone)}${panelHtml}${note(message)}` });
  if (row.status === "done") return result(200, "Already saved", "neutral", "Nothing more was done.");
  if (request.method === "GET") {
    const detail = row.kind === "new" ? "A new Google contact with exactly these details. Nothing is saved until you press the button." : "The email given on the call is added to this contact. Existing details are kept.";
    const question = row.kind === "new" ? "Save this contact?" : "Add this email?";
    return ownerPage(200, {
      line,
      title: question,
      body: `${kicker(label)}<h1>${escapeHtml(question)}</h1>${panelHtml}${note(detail)}${postButton(new URL(request.url).pathname, row.kind === "new" ? "Save contact" : "Add email", "primary", {}, row.kind === "new" ? "contactadd" : "email")}`,
    });
  }
  switch (await runSuggestion(deps, row)) {
    case "already":
      return result(200, "Already saved", "neutral", "Nothing more was done.");
    case "no_google":
      return simplePage(line, 503, "Google is not connected", "Nothing was changed. Connect Google first (see the README).", undefined, label);
    case "in_progress":
      return result(200, "Already in progress", "neutral", "This is already being saved. Check your contacts in a minute.");
    case "failed":
      return result(502, "Not saved", "warn", "Google did not accept the change, so nothing was saved. Try the link again in a minute.");
    case "done":
      return result(200, "Saved", "ok", row.kind === "new" ? `Saved to your Google contacts with the label ${labelOf(deps, row)}.` : `The email was added to ${row.name}.`);
  }
}
