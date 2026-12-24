// The pages behind the Google links (confirm, decline, save contact, add email, connect), built with the
// shared page kit (../pagekit.ts) so they look like the call page. Same rules as every owner page:
// strict CSP, no-store, nothing indexed, every dynamic value escaped. Only the one-time token page
// carries a script (for its copy button), allowed by a per-response nonce.

import type { Tone } from "../emailkit";
import type { Line } from "../lines";
import { resultPage } from "../pagekit";

export { detailsPanel, fieldsPanel, kicker, note, outcome, ownerPage, postButton } from "../pagekit";

/**
 * A page with a heading and a sentence: a result, or why nothing happened. Errors (4xx, 5xx) are amber
 * by default; pass "ok" for a change that was made. `line` is the one named at the top (see OwnerPage).
 */
export function simplePage(line: Line, status: number, title: string, message: string, tone?: Tone, label = ""): Response {
  return resultPage(line, status, title, message, tone, label);
}
