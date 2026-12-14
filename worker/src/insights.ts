// Insight storage and the at-most-once summary email.

import { callMedia } from "./callpage";
import { findCallForInsight, getCall, type CallMatch } from "./calls";
import { listState, numberActions } from "./blocklist";
import { lookupContact } from "./google/contacts";
import { lineOfCall, loadLines } from "./lines";
import { EMAIL_LINK_TTL_SECONDS, buildCallLink, hubCallUrl } from "./links";
import { readLimitConfig } from "./limits";
import type { InsightEvent } from "./summary";
import { composeSummaryEmail, needsEmailNow } from "./summaryemail";
import { emailsEachCall, readCallEmails } from "./digest";
import { normalizeSummary } from "./summaryfields";
import { summaryExtras } from "./google/routes";

/** A claim older than this is assumed abandoned (the Worker died mid-send) and may be retaken. */
export const CLAIM_TTL_MS = 2 * 60 * 1000;

/** "deferred": stored, but in CALL_EMAILS "daily" this call waits for the daily list (digest.ts). */
export type InsightOutcome = "emailed" | "duplicate" | "no-results" | "deferred";

export async function handleInsight(
  env: Pick<Env, "DB" | "EMAIL" | "EMAIL_TO" | "EMAIL_FROM" | "LINK_SECRET" | "ASSISTANT_NAME" | "ASSISTANT_CENTS_PER_MINUTE" | "DAILY_LIMIT_CENTS" | "MONTHLY_LIMIT_CENTS"> &
    Partial<Pick<Env, "HUB_URL" | "CALL_EMAILS">> &
    Parameters<typeof summaryExtras>[0],
  event: InsightEvent,
  /** This Worker's own origin, used for the "Block this number" link in the email. */
  origin: string,
): Promise<InsightOutcome> {
  if (Object.keys(event.summary).length === 0) return "no-results";
  const db = env.DB;
  const now = new Date();

  const match = await findCallForInsight(db, event.callHints);
  // Flags and how the call ended are read from the (untrusted) summary: only known values are kept.
  const fields = normalizeSummary(event.summary);
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO insights (conversation_id, call_session_id, matched_by, insight_group_id, summary_json, received_at, ended_by)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      )
      .bind(
        event.conversationId,
        match?.call.call_session_id ?? null,
        match?.how ?? null,
        event.insightGroupId,
        JSON.stringify(event.summary),
        now.toISOString(),
        fields.endedBy || null,
      ),
    ...fields.flags.map((flag) =>
      db.prepare("INSERT OR IGNORE INTO insight_flags (conversation_id, flag) VALUES (?1, ?2)").bind(event.conversationId, flag),
    ),
  ]);

  // With a daily list instead of an email per call, only a flagged call (block-worthy, crisis or
  // official) is emailed now; the rest are on the list, read from what was just stored.
  if (!emailsEachCall(readCallEmails(env.CALL_EMAILS), needsEmailNow(fields))) return "deferred";

  // Claim the email. Only one delivery can win; a repeat sees emailed_at set or a fresh claim.
  const stale = new Date(now.getTime() - CLAIM_TTL_MS).toISOString();
  const claim = await db
    .prepare(
      `UPDATE insights SET email_claimed_at = ?2
       WHERE conversation_id = ?1 AND emailed_at IS NULL
         AND (email_claimed_at IS NULL OR email_claimed_at < ?3)`,
    )
    .bind(event.conversationId, now.toISOString(), stale)
    .run();
  if (claim.meta.changes !== 1) return "duplicate";

  // Use the stored summary and match of the first delivery so a retry sends the same email.
  const stored = await db
    .prepare("SELECT call_session_id, matched_by, summary_json FROM insights WHERE conversation_id = ?1")
    .bind(event.conversationId)
    .first<{ call_session_id: string | null; matched_by: "id" | "recent" | null; summary_json: string }>();
  const summary = stored ? (JSON.parse(stored.summary_json) as Record<string, unknown>) : event.summary;
  const call = stored?.call_session_id ? await getCall(db, stored.call_session_id) : null;
  const storedMatch: CallMatch = call ? { call, how: stored?.matched_by ?? "recent" } : null;

  const number = storedMatch?.call.from_number ?? null;
  const actions = await numberActions(origin, env.LINK_SECRET, number, await listState(db, number), EMAIL_LINK_TTL_SECONDS, env.ASSISTANT_NAME);
  const viewUrl = storedMatch ? await buildCallLink(origin, env.LINK_SECRET, "view", storedMatch.call.call_session_id, EMAIL_LINK_TTL_SECONDS) : null;
  // Whose contact the number is (the cached Google contacts); the email matters more, so a failure is ignored.
  const contact = number ? await lookupContact(db, number).catch(() => null) : null;
  // The line the call came in on: its brand on the email, and its own summary address when it has one.
  const line = lineOfCall(await loadLines(db), storedMatch?.call);
  const email = composeSummaryEmail(summary, {
    match: storedMatch,
    line,
    actions,
    viewUrl,
    contactName: contact?.display_name ?? null,
    historyUrl: hubCallUrl(env.HUB_URL, storedMatch?.call.call_session_id),
    centsPerMinute: readLimitConfig(env).centsPerMinute,
    assistantName: env.ASSISTANT_NAME,
    media: storedMatch ? await callMedia(db, storedMatch.call.call_session_id) : undefined,
    assetOrigin: origin,
    extras: await summaryExtras(env, origin, storedMatch, summary),
  });
  try {
    await env.EMAIL.send({
      to: line.summaryEmail ?? env.EMAIL_TO,
      from: { email: env.EMAIL_FROM, name: "Comms Hub" },
      subject: email.subject,
      text: email.text,
      html: email.html,
    });
  } catch (error) {
    await db
      .prepare("UPDATE insights SET email_claimed_at = NULL WHERE conversation_id = ?1")
      .bind(event.conversationId)
      .run();
    throw error;
  }
  await db
    .prepare("UPDATE insights SET emailed_at = ?2 WHERE conversation_id = ?1")
    .bind(event.conversationId, new Date().toISOString())
    .run();
  return "emailed";
}
