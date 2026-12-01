// Small mobile-first pages for the Google links. Same rules as the block list pages: strict CSP,
// no-store, nothing indexed, every dynamic value escaped. Only the one-time token page carries a script
// (for its copy button), and that script is allowed by a per-response nonce, nothing else.

import { escapeHtml } from "../emailkit";

function nonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export interface PageOptions {
  /** Inline script source; allowed by nonce. */
  script?: string;
  headers?: Record<string, string>;
}

export function page(status: number, title: string, body: string, options: PageOptions = {}): Response {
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
.strong{font-weight:700}
code,textarea{font:14px/1.4 ui-monospace,monospace}
textarea{width:100%;box-sizing:border-box;padding:10px;border:1px solid #888;border-radius:8px;background:inherit;color:inherit;min-height:7rem;word-break:break-all}
pre{white-space:pre-wrap;word-break:break-all;background:#f1f1f1;padding:10px;border-radius:8px;margin:0 0 1rem}
button{font:inherit;font-weight:700;padding:14px 20px;border:0;border-radius:8px;background:#111;color:#fff;width:100%;min-height:48px;margin:0 0 .75rem}
button.secondary{background:#fff;color:#111;border:2px solid #111}
@media (prefers-color-scheme:dark){body{color:#eee;background:#111}pre{background:#222}button{background:#eee;color:#111}button.secondary{background:#111;color:#eee;border-color:#eee}}
</style></head>
<body><main>${body}</main>${options.script ? `<script nonce="${n}">${options.script}</script>` : ""}</body></html>`;
  const scriptSrc = options.script ? `; script-src 'nonce-${n}'` : "";
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; style-src 'nonce-${n}'${scriptSrc}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
      ...options.headers,
    },
  });
}

export function simplePage(status: number, title: string, message: string): Response {
  return page(status, title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`);
}

/** A confirmation form that POSTs back to the same signed path. */
export function postForm(path: string, label: string, secondary = false): string {
  return `<form method="post" action="${escapeHtml(path)}"><button type="submit"${secondary ? ' class="secondary"' : ""}>${escapeHtml(label)}</button></form>`;
}
