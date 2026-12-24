// The small pages the owner lands on from a link: block and unblock, confirm or decline a proposed time,
// save a contact, the Google connect flow. They share the call page's tokens (tokens.ts), card, panels
// and buttons, so every page reads as one product, light and dark, phone first.
//
// Same rules everywhere: one nonce'd style element (and a nonce'd script only where a page needs one),
// a strict CSP, no-store, nothing indexed, no referrer, and every dynamic value escaped by the caller
// through escapeHtml before it reaches these helpers.

import { escapeHtml, type NumberAction, type Tone } from "./emailkit";
import { FIELD_ICON, NUMBER_ACTION_ICON, svgIcon, type IconName } from "./icons";
import { BRAND_PATH, ICON_SIZE, type Line } from "./lines";
import { DARK, FONT_STACK, LIGHT, RADIUS, TAP, type Palette } from "./tokens";

export function nonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** The palette as CSS custom properties, for `:root`. */
export function tokenVars(p: Palette): string {
  return `--page:${p.page};--card:${p.card};--line:${p.line};--ink:${p.ink};--ink2:${p.ink2};--soft:${p.soft};--action:${p.action};--on-action:${p.onAction};--danger:${p.danger};--on-danger:${p.onDanger};--danger-soft:${p.dangerSoft};--danger-ink:${p.dangerInk};--care:${p.care};--on-care:${p.onCare};--care-soft:${p.careSoft};--care-ink:${p.careInk};--warn-soft:${p.warnSoft};--warn-ink:${p.warnInk};--ok:${p.ok}`;
}

export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
};

/**
 * The brand at the top of every page: the line's icon and name. The same square tile as the emails, in
 * light and dark alike: it carries its own navy background and blue edge, so it reads on a white card
 * and on the dark one, and the brand looks the same wherever the owner sees it.
 */
export function brandHtml(line: Line): string {
  const icon = line.icon;
  const set = (files: readonly [string, string, string]): string => files.map((f, i) => `${BRAND_PATH}/${f} ${i + 1}x`).join(", ");
  const img = icon ? `<img src="${BRAND_PATH}/${icon.dark[0]}" srcset="${set(icon.dark)}" width="${ICON_SIZE}" height="${ICON_SIZE}" alt="">` : "";
  return `<span class="brand">${img}<span>${escapeHtml(line.name)}</span></span>`;
}

/** Styles shared by every page: the brand, and the number actions (Block, Send to voicemail). */
export const SHARED_CSS = `
.brand{display:inline-flex;align-items:center;gap:8px;font-size:15px;line-height:24px;font-weight:700;color:var(--ink);white-space:nowrap}
.brand img{display:block}
.numacts{margin:14px 0 0;padding:14px 0 0;border-top:1px solid var(--line)}
.numacts.bare{margin-top:10px;padding-top:0;border-top:0}
.numacts .pills{display:flex;flex-wrap:wrap;gap:8px}
.pill{display:inline-block;min-height:${TAP + 2}px;padding:11px 13px;border-radius:${RADIUS.control}px;border:2px solid var(--line);background:var(--card);color:var(--action);font-weight:700;font-size:14px;line-height:20px;text-decoration:none;white-space:nowrap}
.pill.block{color:var(--danger);border-color:color-mix(in srgb,var(--danger) 40%,var(--card))}
.pill:focus-visible{outline:3px solid var(--action);outline-offset:2px}
.numacts p{margin:10px 0 0;font-size:13px;line-height:19px;color:var(--ink2)}
.numacts p+p{margin-top:0}
.numacts p b{color:var(--ink);font-weight:600}
.textlink{display:inline-block;min-height:${TAP}px;padding:10px 0;font-weight:700;font-size:14px;line-height:24px;color:var(--action)}
.textlink:focus-visible{outline:3px solid var(--action);outline-offset:2px}
.numacts.quiet{margin-top:12px;padding-top:4px}
.numacts.quiet.bare{margin-top:2px;padding-top:0}
.numacts .links{display:flex;flex-wrap:wrap;column-gap:20px}
.textlink.block{color:var(--danger)}
.numacts.quiet p{margin-top:0}
.ico{display:inline-block;flex:none;vertical-align:-4px}
.ico.off{display:none}
.pill,.textlink.ic{display:inline-flex;align-items:center;gap:7px}
.dico{display:inline-block;flex:none;vertical-align:-3px;margin-right:6px;color:#7d8798}
.btn .ico{margin-right:8px}
`;

/** The icon of a number action, in the text color of its button or link. */
function actionSvg(a: Pick<NumberAction, "kind">): string {
  return svgIcon(NUMBER_ACTION_ICON[a.kind]);
}

/** The muted icon beside a field label, or "" for a field that has none (see FIELD_ICON). */
export function fieldIcon(label: string): string {
  const name = FIELD_ICON[label];
  return name ? svgIcon(name, 16, "dico") : "";
}

/**
 * The two number actions as on the emails: outlined pills that open the confirmation pages and a line
 * each when they may well be wanted (`prominent`), or two quiet text links and one sentence otherwise.
 */
export function numberActionsPage(actions: NumberAction[], listsUrl: string | null = null, divider = true, prominent = true): string {
  if (actions.length === 0) return "";
  const lists = listsUrl ? `<a class="textlink" href="${escapeHtml(listsUrl)}">See your block and voicemail lists</a>` : "";
  if (!prominent) {
    const links = actions.map((a) => `<a class="textlink ic${a.kind === "block" ? " block" : ""}" href="${escapeHtml(a.href)}">${actionSvg(a)}${escapeHtml(a.label)}</a>`).join("");
    return `<div class="numacts quiet${divider ? "" : " bare"}"><div class="links">${links}</div><p>${escapeHtml(actions.map((a) => a.short ?? a.explain).join(" "))}</p>${lists}</div>`;
  }
  const pills = actions.map((a) => `<a class="pill${a.kind === "block" ? " block" : ""}" href="${escapeHtml(a.href)}">${actionSvg(a)}${escapeHtml(a.label)}</a>`).join("");
  const lines = actions
    .map((a) => (a.explain.startsWith(a.label) ? `<p><b>${escapeHtml(a.label)}</b>${escapeHtml(a.explain.slice(a.label.length))}</p>` : `<p>${escapeHtml(a.explain)}</p>`))
    .join("");
  return `<div class="numacts${divider ? "" : " bare"}"><div class="pills">${pills}</div>${lines}${lists}</div>`;
}

const CSS = `
:root{${tokenVars(LIGHT)};color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{${tokenVars(DARK)}}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 ${FONT_STACK};-webkit-text-size-adjust:100%}
main{max-width:36rem;margin:0 auto;padding:12px 8px 32px}
.card{background:var(--card);border:1px solid var(--line);border-radius:${RADIUS.card}px;padding:20px;margin:0 0 12px}
.top{margin:0 0 14px}
${SHARED_CSS}
.kicker{margin:0 0 6px;font-size:13px;line-height:18px;font-weight:700;color:var(--ink2)}
h2{margin:20px 0 0;font-size:17px;line-height:24px}
h2.ih{display:flex;align-items:center;gap:8px}
h2.ih .ico{color:var(--ink2)}
.rows .btn{display:inline-flex;align-items:center}
.rows{list-style:none;margin:8px 0 0;padding:0}
.count{margin-left:4px;font-weight:600;font-size:15px;color:var(--ink2)}
.rows li{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:10px 0;border-top:1px solid var(--line)}
.rows li:first-child{border-top:0}
.rows .num{font-weight:700;font-size:16px;line-height:22px;white-space:nowrap}
.rows .when{display:block;font-size:13px;line-height:18px;color:var(--ink2)}
.rows form{margin:0;flex:none}
.rows .btn{width:auto;min-height:${TAP}px;padding:10px 14px;font-size:14px}
.empty{margin:8px 0 0;color:var(--ink2);font-size:15px}
h1{font-size:22px;line-height:28px;margin:0;overflow-wrap:break-word;text-wrap:balance}
p{margin:12px 0 0;text-wrap:pretty}
.outcome{padding:12px 14px;border-radius:${RADIUS.control}px;background:var(--soft)}
.outcome h1{font-size:18px;line-height:24px}
.outcome.ok h1{color:var(--ok)}
.outcome.warn{background:var(--warn-soft)}.outcome.warn h1{color:var(--warn-ink)}
.outcome.danger{background:var(--danger-soft)}.outcome.danger h1{color:var(--danger-ink)}
.panel{margin:16px 0 0;padding:12px 14px 14px;border-radius:${RADIUS.control}px;background:var(--soft)}
.panel h2{margin:0 0 4px;font-size:13px;line-height:18px;font-weight:700;color:var(--ink2)}
.panel p{margin:0;font-size:15px;line-height:22px}
.panel p.head{font-size:16px;line-height:24px;font-weight:700}
.panel p.minor{font-size:14px;line-height:21px;color:var(--ink2)}
.panel p.minor:nth-child(3){margin-top:6px}
.fields{margin:0;display:grid;grid-template-columns:118px 1fr;column-gap:12px;align-items:baseline}
.fields dt,.fields dd{margin:0;padding:4px 0;line-height:22px}
.fields dt{color:var(--ink2);font-size:14px;white-space:nowrap}
.fields dt.noi{padding-left:22px}
.fields dd{font-size:15px;overflow-wrap:break-word;min-width:0}
.note{color:var(--ink2);font-size:15px;line-height:22px}
.nw{white-space:nowrap}
form{margin:16px 0 0}
.btn{display:block;width:100%;margin:0;min-height:${TAP + 4}px;padding:12px 10px;border-radius:${RADIUS.control}px;font:700 15px/20px ${FONT_STACK};text-align:center;text-decoration:none;cursor:pointer;border:2px solid var(--action);background:var(--action);color:var(--on-action)}
.btn.danger{border-color:var(--danger);background:var(--danger);color:var(--on-danger)}
.btn.secondary{border-color:var(--line);background:var(--card);color:var(--action)}
.btn:focus-visible{outline:3px solid var(--action);outline-offset:2px}
.btn+.btn,form+form{margin-top:10px}
textarea{display:block;width:100%;margin:12px 0 0;min-height:5.5rem;padding:10px 12px;border:1px solid var(--line);border-radius:${RADIUS.control}px;background:var(--soft);color:var(--ink);font:14px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;word-break:break-all;resize:vertical}
pre{margin:12px 0 0;padding:10px 12px;border-radius:${RADIUS.control}px;background:var(--soft);font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:break-word}
`;

export interface OwnerPage {
  /** The line named at the top: the line of the item the page is about, or the default line when there is none. */
  line: Line;
  /** The browser tab title. */
  title: string;
  /** Inner HTML of the card (already escaped). */
  body: string;
  /** Inline script, allowed by the same nonce; only the Google token page has one. */
  script?: string;
  headers?: Record<string, string>;
}

/** One card on the page background, in the call page's style. */
export function ownerPage(status: number, page: OwnerPage): Response {
  const n = nonce();
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(page.title)}</title>
<style nonce="${n}">${CSS}</style></head>
<body><main><article class="card"><div class="top">${brandHtml(page.line)}</div>${page.body}</article></main>${page.script ? `<script nonce="${n}">${page.script}</script>` : ""}</body></html>`;
  const scriptSrc = page.script ? `; script-src 'nonce-${n}'` : "";
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      ...PAGE_HEADERS,
      "content-security-policy": `default-src 'none'; style-src 'nonce-${n}'${scriptSrc}; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      ...page.headers,
    },
  });
}

/** A small label above the heading: what the page is about ("Proposed time", "Block list"). */
export const kicker = (text: string): string => `<p class="kicker">${escapeHtml(text)}</p>`;

/** The outcome block at the top of a result page, with the page's heading. */
export function outcome(title: string, tone: Tone): string {
  return `<div class="outcome${tone === "neutral" ? "" : ` ${tone}`}"><h1>${escapeHtml(title)}</h1></div>`;
}

/**
 * A panel of plain lines, as in the emails: the first is the headline, the second (the time) is in the
 * body size, the rest are smaller secondary lines. Values are escaped here.
 */
/** A panel of labeled values ("Name", "Company", ...), escaped here. */
export function fieldsPanel(rows: Array<[string, string]>): string {
  // An email address may break only at the @.
  const value = (v: string): string => (v.includes("@") ? escapeHtml(v).replace("@", "<wbr>@") : escapeHtml(v));
  return `<div class="panel"><dl class="fields">${rows.map(([k, v]) => `<dt${fieldIcon(k) ? "" : ' class="noi"'}>${fieldIcon(k)}${escapeHtml(k)}</dt><dd>${value(v)}</dd>`).join("")}</dl></div>`;
}

export function detailsPanel(lines: string[]): string {
  const [head = "", second = "", ...rest] = lines.filter((l) => l !== "");
  return `<div class="panel"><p class="head">${escapeHtml(head)}</p>${second ? `<p>${escapeHtml(second)}</p>` : ""}${rest.map((l) => `<p class="minor">${escapeHtml(l)}</p>`).join("")}</div>`;
}

/** A plain paragraph in secondary ink. */
export const note = (text: string): string => `<p class="note">${escapeHtml(text)}</p>`;

export type PageButtonTone = "primary" | "danger" | "secondary";

/** A form that POSTs to `action` with optional hidden fields: the only way these pages change anything. */
export function postButton(action: string, label: string, tone: PageButtonTone = "primary", hidden: Record<string, string> = {}, icon: IconName | null = null): string {
  const fields = Object.entries(hidden)
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
    .join("");
  return `<form method="post" action="${escapeHtml(action)}">${fields}<button class="btn${tone === "primary" ? "" : ` ${tone}`}" type="submit">${icon ? svgIcon(icon) : ""}${escapeHtml(label)}</button></form>`;
}

/** A result page: the outcome as the heading, then a sentence or two. */
export function resultPage(line: Line, status: number, title: string, message: string, tone: Tone = status >= 400 ? "warn" : "neutral", label = ""): Response {
  return ownerPage(status, { line, title, body: `${label ? kicker(label) : ""}${outcome(title, tone)}${note(message)}` });
}
