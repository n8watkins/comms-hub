// The manual block list: storage, and the small confirmation pages behind the signed links.
//
// A GET on a signed link only shows a confirmation page; email scanners that prefetch links therefore
// change nothing. Only a POST from that page (with the same signed fields) blocks or unblocks.

import { LINK_PATH, PAGE_LINK_TTL_SECONDS, buildLink, isAction, verifyLink, type LinkAction } from "./links";

export async function isBlocked(db: D1Database, number: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 AS hit FROM blocked_numbers WHERE number = ?1").bind(number).first();
  return row !== null;
}

export async function addBlock(db: D1Database, number: string, note: string | null): Promise<void> {
  await db
    .prepare("INSERT OR IGNORE INTO blocked_numbers (number, note, created_at) VALUES (?1, ?2, ?3)")
    .bind(number, note, new Date().toISOString())
    .run();
}

export async function removeBlock(db: D1Database, number: string): Promise<void> {
  await db.prepare("DELETE FROM blocked_numbers WHERE number = ?1").bind(number).run();
}

// -- Pages ------------------------------------------------------------------------------------

const MAX_FORM_BYTES = 4096;

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function nonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function page(status: number, title: string, body: string): Response {
  const n = nonce();
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style nonce="${n}">
body{font:18px/1.5 system-ui,sans-serif;margin:0;padding:24px 16px;color:#111;background:#fff}
main{max-width:30rem;margin:0 auto}
h1{font-size:1.4rem;margin:0 0 1rem}
p{margin:0 0 1rem}
.number{font-weight:700;white-space:nowrap}
button{font:inherit;font-weight:700;padding:14px 20px;border:0;border-radius:8px;background:#111;color:#fff;width:100%;min-height:48px}
@media (prefers-color-scheme:dark){body{color:#eee;background:#111}button{background:#eee;color:#111}}
</style></head>
<body><main>${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; style-src 'nonce-${n}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
    },
  });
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

function form(fields: SignedFields, label: string): string {
  const hidden = (name: string, value: string): string => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
  return `<form method="post" action="${LINK_PATH}">${hidden("action", fields.action)}${hidden("number", fields.number)}${hidden("exp", String(fields.exp))}${hidden("sig", fields.sig)}<button type="submit">${escapeHtml(label)}</button></form>`;
}

const num = (n: string): string => `<span class="number">${escapeHtml(n)}</span>`;

function invalidPage(reason: "expired" | "invalid"): Response {
  const text =
    reason === "expired"
      ? "This link has expired. Nothing was changed. Use the link in a newer call email, or make a new one with scripts/comms-block.mjs."
      : "This link is not valid. Nothing was changed.";
  return page(400, "Link not valid", `<h1>Link not valid</h1><p>${text}</p>`);
}

async function opposite(origin: string, secret: string, fields: SignedFields): Promise<SignedFields | null> {
  const action: LinkAction = fields.action === "block" ? "unblock" : "block";
  const link = await buildLink(origin, secret, action, fields.number, PAGE_LINK_TTL_SECONDS);
  if (!link) return null;
  const url = new URL(link);
  const next = readFields((name) => url.searchParams.get(name));
  return next;
}

/** GET shows a confirmation page, POST carries the action out. Nothing else is accepted. */
export async function handleBlocklistRoute(request: Request, env: Pick<Env, "DB" | "LINK_SECRET">): Promise<Response> {
  const url = new URL(request.url);
  let fields: SignedFields | null;
  if (request.method === "GET") {
    fields = readFields((name) => url.searchParams.get(name));
  } else if (request.method === "POST") {
    const length = Number(request.headers.get("content-length") ?? "0");
    if (length > MAX_FORM_BYTES) return page(413, "Too large", "<h1>Request too large</h1><p>Nothing was changed.</p>");
    let data: FormData;
    try {
      data = await request.formData();
    } catch {
      return invalidPage("invalid");
    }
    fields = readFields((name) => {
      const value = data.get(name);
      return typeof value === "string" ? value : null;
    });
  } else {
    const res = page(405, "Not allowed", "<h1>Not allowed</h1><p>Nothing was changed.</p>");
    res.headers.set("allow", "GET, POST");
    return res;
  }
  if (!fields) return invalidPage("invalid");
  const check = await verifyLink(env.LINK_SECRET, fields.action, fields.number, fields.exp, fields.sig);
  if (check !== "ok") return invalidPage(check);

  const verb = fields.action === "block" ? "Block" : "Unblock";
  if (request.method === "GET") {
    const detail =
      fields.action === "block"
        ? "Calls from this number will be hung up on without being answered, and will cost nothing."
        : "Calls from this number will reach the assistant again.";
    return page(200, `${verb} number`, `<h1>${verb} ${num(fields.number)}?</h1><p>${detail}</p>${form(fields, verb)}`);
  }

  try {
    if (fields.action === "block") await addBlock(env.DB, fields.number, "added from a signed link");
    else await removeBlock(env.DB, fields.number);
  } catch {
    return page(500, "Not saved", `<h1>Not saved</h1><p>The change could not be saved, so ${num(fields.number)} is unchanged. Try again in a minute.</p>`);
  }
  const next = await opposite(url.origin, env.LINK_SECRET, fields);
  const done =
    fields.action === "block"
      ? `${num(fields.number)} is now blocked. Calls from it are hung up on without being answered.`
      : `${num(fields.number)} is unblocked. Calls from it reach the assistant again.`;
  const undo = next ? `<p>Changed your mind?</p>${form(next, next.action === "block" ? "Block" : "Unblock")}` : "";
  return page(200, fields.action === "block" ? "Blocked" : "Unblocked", `<h1>Done</h1><p>${done}</p>${undo}`);
}
