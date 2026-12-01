// "Save contact" and "Add this email to <name>": two buttons in the summary email, never automatic.
//
// The suggestion (name, number, email) is stored in D1 and the link carries only its random id, so an
// email address never travels in a URL. GET shows a page, POST does it, once.

import { escapeHtml } from "../emailkit";
import { EMAIL_LINK_TTL_SECONDS, buildGoogleLink } from "../links";
import { formatPhone } from "../phone";
import type { SummaryFields } from "../summaryfields";
import { addEmailToContact, createContact, lookupContact } from "./contacts";
import type { GoogleClient } from "./client";
import { page, postForm, simplePage } from "./pages";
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
}

export interface ActionButton {
  label: string;
  href: string;
  tone: "primary" | "danger";
}

/**
 * The contact buttons for one call: "Save contact" when the caller is not in the contacts and gave a
 * name, "Add this email" when a known contact gave a different email. Rows are created here.
 */
export async function contactButtons(
  db: D1Database,
  origin: string,
  secret: string,
  phone: string | null,
  fields: SummaryFields,
  labelName: string,
): Promise<ActionButton[]> {
  if (!phone) return [];
  const given = validEmail(fields.emailGiven.trim()) ? fields.emailGiven.trim() : null;
  const contact = await lookupContact(db, phone);
  let row: Omit<SuggestionRow, "status"> | null = null;
  let label = "";
  if (!contact && fields.callerName) {
    row = { id: newId(), kind: "new", phone, name: fields.callerName, organization: fields.organization || null, email: given, resource_name: null };
    label = `Save contact (${labelName})`;
  } else if (contact && given && contact.email?.toLowerCase() !== given.toLowerCase()) {
    row = { id: newId(), kind: "email", phone, name: contact.display_name, organization: null, email: given, resource_name: contact.resource_name };
    label = `Add this email to ${contact.display_name}`.slice(0, 60);
  }
  if (!row) return [];
  const href = await buildGoogleLink(origin, secret, row.kind === "new" ? "save-contact" : "add-email", row.id, EMAIL_LINK_TTL_SECONDS);
  if (!href) return [];
  await db
    .prepare("INSERT INTO contact_suggestions (id, kind, phone, name, organization, email, resource_name, status, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'open', ?8)")
    .bind(row.id, row.kind, row.phone, row.name, row.organization, row.email, row.resource_name, new Date().toISOString())
    .run();
  return [{ label, href, tone: "primary" }];
}

export interface ContactActionDeps {
  db: D1Database;
  google: GoogleClient | null;
  labelName: string;
  log: (event: string, data?: Record<string, unknown>) => void;
}

export async function handleContactLink(request: Request, deps: ContactActionDeps, action: "save-contact" | "add-email", id: string): Promise<Response> {
  const row = await deps.db
    .prepare("SELECT id, kind, phone, name, organization, email, resource_name, status FROM contact_suggestions WHERE id = ?1")
    .bind(id)
    .first<SuggestionRow>();
  if (!row || (action === "save-contact") !== (row.kind === "new")) return simplePage(404, "Not found", "This suggestion does not exist. Nothing was changed.");
  const shown = `${row.name} (${formatPhone(row.phone)})`;
  if (row.status === "done") return simplePage(200, "Already done", `${shown} was already saved. Nothing more was done.`);
  if (request.method === "GET") {
    const detail =
      row.kind === "new"
        ? `Create the contact with this number${row.email ? " and the email given on the call" : ""}, labeled ${deps.labelName}.`
        : `Add the email given on the call to this contact (${row.email ?? ""}). Existing details are kept.`;
    const title = row.kind === "new" ? "Save contact" : "Add email";
    return page(200, title, `<h1>${escapeHtml(title)}: ${escapeHtml(shown)}?</h1><p>${escapeHtml(detail)}</p>${postForm(new URL(request.url).pathname, title)}`);
  }
  if (!deps.google) return simplePage(503, "Google is not connected", "Nothing was changed. Connect Google first (see the README).");
  const claim = await deps.db.prepare("UPDATE contact_suggestions SET status = 'claimed' WHERE id = ?1 AND status = 'open'").bind(id).run();
  if (claim.meta.changes !== 1) return simplePage(200, "Already in progress", "This is already being saved. Check your contacts in a minute.");
  try {
    if (row.kind === "new") {
      const resource = await createContact(deps.google, { phone: row.phone, name: row.name, organization: row.organization, email: row.email, label: deps.labelName });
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
    await deps.db.prepare("UPDATE contact_suggestions SET status = 'open' WHERE id = ?1 AND status = 'claimed'").bind(id).run();
    deps.log("contact_action_failed", { id, message: String(error) });
    return simplePage(502, "Not saved", "Google did not accept the change, so nothing was saved. Try the link again in a minute.");
  }
  await deps.db.prepare("UPDATE contact_suggestions SET status = 'done' WHERE id = ?1").bind(id).run();
  return simplePage(200, "Saved", row.kind === "new" ? `${shown} is saved to your Google contacts with the label ${deps.labelName}.` : `The email was added to ${row.name}.`);
}
