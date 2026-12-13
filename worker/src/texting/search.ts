// Texts as a source of GET /api/search (api/search.ts), used only while TEXTING is on. One hit per text whose
// words hold the query, kind and matched both `text`, `number` set to the conversation to open. It shares
// the call search's cursor: texts sort by when they arrived or were sent, calls by when they arrived.

import { formatPhone } from "../phone";
import { clean } from "../summary";
import { flat, likePattern, snippetAround, type SearchEntry, type SearchOptions } from "../api/search";

interface Row {
  id: string;
  other_number: string;
  body: string;
  created_at: string;
  contact_name: string | null;
}

export async function searchTexts(db: D1Database, opts: SearchOptions): Promise<SearchEntry[]> {
  const binds: unknown[] = [likePattern(opts.query)];
  let after = "";
  if (opts.cursor) {
    binds.push(opts.cursor.receivedAt, opts.cursor.id);
    after = "AND (m.created_at < ?2 OR (m.created_at = ?2 AND m.id < ?3))";
  }
  const { results } = await db
    .prepare(
      `SELECT m.id, m.other_number, m.body, m.created_at, cc.display_name AS contact_name
       FROM text_messages m LEFT JOIN contacts_cache cc ON cc.phone = m.other_number
       WHERE m.body LIKE ?1 ESCAPE '\\' ${after}
       ORDER BY m.created_at DESC, m.id DESC LIMIT ${opts.limit + 1}`,
    )
    .bind(...binds)
    .all<Row>();
  return results.map((row) => {
    const snippet = snippetAround(flat(row.body), opts.query);
    const who = clean(row.contact_name, 100) || formatPhone(row.other_number) || row.other_number;
    return {
      key: row.created_at,
      id: row.id,
      hit: snippet ? { id: row.id, number: row.other_number, who, when: row.created_at, kind: "text", matched: "text", snippet } : null,
    };
  });
}
