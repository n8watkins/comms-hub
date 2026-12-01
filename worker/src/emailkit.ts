// Small building blocks for the owner's emails: table-based HTML with inline styles only (email clients
// strip <style>), at most 560px wide, system fonts, no images and no outside resources. Colors are set
// explicitly on every element so Gmail's dark mode inverts them predictably.
//
// Every value passed in here is untrusted text and is escaped by these helpers. The only links are the
// ones the Worker itself signed.

import { TIME_ZONE } from "./limits";

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const INK = "#111827";
const MUTED = "#6b7280";
const FAINT = "#9ca3af";

// -- Time and length ----------------------------------------------------------------------------

const when = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

/** "Mon, Nov 30, 2:14 PM PST" in the owner's time zone, or "" when the time is unknown. */
export function formatLocalTime(iso: string | null): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  // Newer ICU puts a narrow no-break space before AM and PM; email clients show it badly.
  return when.format(new Date(ms)).replace(/\u202f/g, " ").replace(" at ", ", ");
}

/** "45 s", "3 min", "2 min 14 s". */
export function formatLength(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

// -- Pieces -------------------------------------------------------------------------------------

export interface PillColors {
  bg: string;
  fg: string;
}

export function pill(label: string, colors: PillColors): string {
  return `<span style="display:inline-block;padding:3px 10px;border-radius:999px;background:${colors.bg};color:${colors.fg};font-size:12px;font-weight:700;line-height:18px">${escapeHtml(label)}</span>`;
}

/** A compact "Flagged" row of small pills, right under the caller line. */
export function flagRow(pills: Array<{ label: string; colors: PillColors }>): string {
  if (pills.length === 0) return "";
  const items = pills
    .map((p) => `<span style="display:inline-block;margin:0 6px 6px 0;padding:2px 9px;border-radius:999px;background:${p.colors.bg};color:${p.colors.fg};font-size:12px;font-weight:700;line-height:18px">${escapeHtml(p.label)}</span>`)
    .join("");
  return `<tr><td style="padding:0 24px 10px;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED}"><span style="display:inline-block;margin:0 8px 6px 0;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:${MUTED}">Flagged</span>${items}</td></tr>`;
}

export function box(title: string, innerHtml: string, tone: "next" | "missing"): string {
  const c =
    tone === "next"
      ? { bg: "#fff6d6", edge: "#e0a800", ink: "#3d2f00" }
      : { bg: "#fdeceb", edge: "#d9534f", ink: "#6e1a14" };
  return `<tr><td style="padding:0 24px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${c.bg}" style="background:${c.bg};border-left:4px solid ${c.edge};border-radius:6px;padding:12px 14px;font-family:${FONT};color:${c.ink}"><div style="font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:${c.ink}">${escapeHtml(title)}</div><div style="font-size:15px;line-height:22px;color:${c.ink};margin-top:4px">${innerHtml}</div></td></tr></table></td></tr>`;
}

/** Rows of label and value. A value of "" or "not given" is shown muted as "not given". */
export function factsTable(rows: Array<[string, string]>): string {
  const body = rows
    .map(([label, value]) => {
      const missing = value === "" || value.toLowerCase() === "not given";
      const cell = missing
        ? `<span style="color:${FAINT};font-style:italic">not given</span>`
        : `<span style="color:${INK}">${escapeHtml(value)}</span>`;
      return `<tr><td valign="top" width="110" style="padding:7px 12px 7px 0;border-top:1px solid #e5e7eb;font-family:${FONT};font-size:13px;color:${MUTED}">${escapeHtml(label)}</td><td valign="top" style="padding:7px 0;border-top:1px solid #e5e7eb;font-family:${FONT};font-size:15px;line-height:21px">${cell}</td></tr>`;
    })
    .join("");
  return `<tr><td style="padding:4px 24px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${body}</table></td></tr>`;
}

export interface Button {
  label: string;
  href: string;
  /** "primary" is filled, "danger" is outlined in red. */
  tone: "primary" | "danger";
}

export function buttons(items: Button[]): string {
  if (items.length === 0) return "";
  const cells = items
    .map((b) => {
      const style =
        b.tone === "primary"
          ? `background:#111827;color:#ffffff;border:2px solid #111827`
          : `background:#ffffff;color:#b42318;border:2px solid #b42318`;
      return `<a href="${escapeHtml(b.href)}" style="display:inline-block;margin:0 8px 8px 0;padding:11px 18px;border-radius:8px;${style};font-family:${FONT};font-size:15px;font-weight:700;text-decoration:none">${escapeHtml(b.label)}</a>`;
    })
    .join("");
  return `<tr><td style="padding:4px 24px 12px">${cells}</td></tr>`;
}

export function smallPrint(lines: string[]): string {
  const text = lines.filter((l) => l !== "").map(escapeHtml).join("<br>");
  return `<tr><td style="padding:12px 24px 20px;border-top:1px solid #e5e7eb;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED}">${text}</td></tr>`;
}

export function heading(name: string, sub: string): string {
  const subHtml = sub === "" ? "" : `<div style="font-size:15px;line-height:22px;color:${MUTED};margin-top:2px">${escapeHtml(sub)}</div>`;
  return `<tr><td style="padding:4px 24px 12px;font-family:${FONT}"><div style="font-size:24px;line-height:30px;font-weight:700;color:${INK}">${escapeHtml(name)}</div>${subHtml}</td></tr>`;
}

export function paragraph(text: string): string {
  return `<tr><td style="padding:0 24px 16px;font-family:${FONT};font-size:16px;line-height:24px;color:${INK}">${escapeHtml(text)}</td></tr>`;
}

export function topRow(pillHtml: string, meta: string): string {
  return `<tr><td style="padding:20px 24px 10px;font-family:${FONT};font-size:13px;line-height:22px;color:${MUTED}">${pillHtml}<span style="margin-left:8px;color:${MUTED}">${escapeHtml(meta)}</span></td></tr>`;
}

/** Wraps rows in the page: a pale background, one white card at most 560px wide. */
export function shell(title: string, preheader: string, rowsHtml: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6" bgcolor="#f3f4f6">
<div style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;color:#f3f4f6">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f3f4f6" style="background:#f3f4f6"><tr><td align="center" style="padding:16px 8px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e5e7eb">
${rowsHtml}
</table></td></tr></table></body></html>`;
}
