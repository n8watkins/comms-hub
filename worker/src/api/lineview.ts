// The line on every owner API item (calls, voicemails, messages, meetings, person history, search results):
// `line: { id, name, numberLast4, icon }` (lines.ts ApiLine). The lines are read once per request and every item
// is labeled from that list, so a list of a hundred calls costs one extra query, not a hundred.

import { apiLine, defaultLine, lineById, lineOfCall, loadLines, type ApiLine, type Line } from "../lines";

export interface LineView {
  lines: readonly Line[];
  /** This Worker's origin, for the icon URLs; null leaves the icons out. */
  origin: string | null;
  /** BUSINESS_NUMBER: the default line's number while the line itself has none set. */
  fallbackNumber: string | null;
}

export async function readLineView(db: D1Database, origin: string | null, fallbackNumber: string | null, log?: (event: string, data?: Record<string, unknown>) => void): Promise<LineView> {
  return { lines: await loadLines(db, log), origin, fallbackNumber };
}

/** The line of a stored call, in the API's shape. */
export function callLine(view: LineView, call: Parameters<typeof lineOfCall>[1]): ApiLine {
  return apiLine(lineOfCall(view.lines, call), view.origin, view.fallbackNumber);
}

/** The line with this id (null or unknown: the default line), in the API's shape. */
export function lineOf(view: LineView, lineId: string | null | undefined): ApiLine {
  return apiLine(lineById(view.lines, lineId), view.origin, view.fallbackNumber);
}

/** The default line, in the API's shape: for items that belong to no call (a text, today). */
export function defaultApiLine(view: LineView): ApiLine {
  return apiLine(defaultLine(view.lines), view.origin, view.fallbackNumber);
}

/**
 * SQL over `calls c` that keeps only calls on one line; `?N` is the line id. A call without a line (written before
 * migration 0024 filled it) belongs to the default line.
 */
export function lineFilterSql(view: LineView, lineId: string, param: number): string {
  return lineById(view.lines, lineId).isDefault ? `(c.line_id = ?${param} OR c.line_id IS NULL)` : `c.line_id = ?${param}`;
}

/** A `line` query value: a listed line id, null when absent or "all"; not ok for anything else. */
export function parseLineParam(view: LineView, value: string | null): { ok: true; lineId: string | null } | { ok: false } {
  if (value === null || value === "" || value === "all") return { ok: true, lineId: null };
  return view.lines.some((l) => l.id === value) ? { ok: true, lineId: value } : { ok: false };
}
