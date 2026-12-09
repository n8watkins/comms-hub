// Reads the insight webhook and cleans untrusted text. The model of a stored summary is in
// summaryfields.ts, and the email itself in summaryemail.ts.

export interface InsightEvent {
  conversationId: string;
  insightGroupId: string | null;
  callHints: string[];
  summary: Record<string, unknown>;
}

const EVENT_TYPES = new Set(["conversation_insight_result", "call.conversation_insights.generated"]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Accepts the payload as described by the owner's notes
 * ({event_type, payload:{conversation_id, results, ...}}) and the one in Telnyx's OpenAPI
 * ({data:{event_type, payload:{call_session_id, call_control_id, results, ...}}}).
 * Returns "ignore" for other event types and null for a malformed body.
 */
export function parseInsightEvent(body: unknown): InsightEvent | "ignore" | null {
  const top = asRecord(body);
  if (!top) return null;
  const envelope = asRecord(top.data) ?? top;
  const eventType = str(envelope.event_type) ?? str(top.event_type);
  if (!eventType || !EVENT_TYPES.has(eventType)) return "ignore";
  const payload = asRecord(envelope.payload);
  if (!payload) return null;

  const conversationId =
    str(payload.conversation_id) ?? str(payload.call_session_id) ?? str(payload.call_control_id) ?? str(envelope.id);
  if (!conversationId) return null;

  const summary: Record<string, unknown> = {};
  const results = Array.isArray(payload.results) ? payload.results : [];
  for (const item of results) {
    const raw = asRecord(item)?.result;
    let parsed: unknown = raw;
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = { reason: raw };
      }
    }
    const record = asRecord(parsed);
    if (record) Object.assign(summary, record);
  }

  const hints = [conversationId, str(payload.call_session_id), str(payload.call_control_id)].filter((h): h is string => h !== null);
  const metadata = asRecord(payload.metadata);
  if (metadata) for (const value of Object.values(metadata)) if (typeof value === "string") hints.push(value);

  return {
    conversationId,
    insightGroupId: str(payload.insight_group_id),
    callHints: hints,
    summary,
  };
}

const URL_PATTERN = /\b(?:https?:\/\/|www\.)\S+/gi;

/** One line of plain text, no links, no control characters, bounded length. */
export function clean(value: unknown, max = 600): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const flat = text
    .replace(URL_PATTERN, "[link removed]")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

