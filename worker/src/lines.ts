// The account's phone lines: which line a call came in on (or went out from), and how a line is shown, its name
// and its brand icon.
//
// Lines live in D1 (`lines`, migration 0024), so a line is added or changed without a deploy
// (scripts/line-set.mjs). Exactly one line is the default: it takes every call to a number that is not listed,
// as every call did before lines existed, and with only that line every call, email and page is what it was.
// When the table cannot be read (D1 trouble, or the migration not applied yet), BUILTIN_DEFAULT_LINE stands in
// for it, so a call is never refused for want of a line.
//
// Icons are small PNGs served by this Worker at /brand/<file>. A line names an icon set (ICON_SETS) or none; a
// line without an icon shows its name only. Email clients fetch the icons over HTTPS (Gmail through its image
// proxy); when images are off, the line's name still identifies it, so the icon is never the only signal.
//
// Which icon where:
// - Emails show the square tile (navy tile, white n, blue 8). Gmail's dark mode recolors the email's
//   light backgrounds to dark but never touches images, and it does not reliably honor
//   prefers-color-scheme, so one image has to read on white and on Gmail's dark gray. The tile carries
//   its own dark background, so it does; the transparent mark's navy 8 would vanish on dark.
// - Pages (the call page and the owner pages) show the same tile, in light and dark: it reads on both, and
//   the brand then looks the same in an email and on the page it opens. The transparent mark's files stay
//   served (`light`) for anything that wants the bare mark on a light background.

import { ICON_FILES } from "./iconfiles";

/** A line's key, as stored in `lines.id`: lowercase letters, digits and dashes. */
export type LineId = string;

export interface LineIcon {
  /** For the emails: the tile at 3x, drawn at ICON_SIZE. */
  email: string;
  /** 1x, 2x and 3x of the transparent mark, for light backgrounds only (not used by the pages now). */
  light: readonly [string, string, string];
  /** 1x, 2x and 3x of the tile, as the pages show it in light and dark. */
  dark: readonly [string, string, string];
}

/** The icon sets this Worker serves, by the name a line stores in `lines.icon`. */
export const ICON_SETS: Readonly<Record<string, LineIcon>> = {
  n8: {
    email: "n8-tile-72.png",
    light: ["n8-mark-24.png", "n8-mark-48.png", "n8-mark-72.png"],
    dark: ["n8-tile-24.png", "n8-tile-48.png", "n8-tile-72.png"],
  },
};

export interface Line {
  id: LineId;
  /** The name shown beside the icon, as the business writes it (its web address). */
  name: string;
  /** The line's own number (E.164), or null while it is not set. */
  number: string | null;
  isDefault: boolean;
  position: number;
  /** The icon set's name, or null for name only. */
  iconSet: string | null;
  /**
   * A color pair for places that show the line as a chip (the Hub app): must keep 4.5:1 contrast. The
   * emails and pages show the name in the normal ink beside the icon instead.
   */
  chipBg: string;
  chipFg: string;
  icon: LineIcon | null;
  /** The line's own Telnyx assistant, or null (see assistantIdFor). */
  assistantId: string | null;
  /** Where this line's holds go, or null for GOOGLE_CALENDAR_ID. */
  bookingCalendarId: string | null;
  /** Where this line's call emails go, or null for EMAIL_TO. */
  summaryEmail: string | null;
  /** The Google contact label of contacts saved from this line, or null (see contactLabelFor). */
  contactLabel: string | null;
  /** Reserved: the account that owns the line. Always null for now. */
  accountId: string | null;
}

/** The brand icon is drawn at this size (px) in emails and pages. */
export const ICON_SIZE = 24;

export const DEFAULT_LINE_ID = "n8builds";

/**
 * The default line as migration 0024 creates it. Used whenever the lines table cannot be read, so the call flow
 * and every email behave as they did before lines existed.
 */
export const BUILTIN_DEFAULT_LINE: Line = Object.freeze({
  id: DEFAULT_LINE_ID,
  name: "n8builds.dev",
  number: null,
  isDefault: true,
  position: 0,
  iconSet: "n8",
  // The navy of the N8 Builds monogram.
  chipBg: "#000924",
  chipFg: "#ffffff",
  icon: ICON_SETS.n8 ?? null,
  assistantId: null,
  bookingCalendarId: null,
  summaryEmail: null,
  contactLabel: null,
  accountId: null,
});

/** The chip colors a new line gets when none are given: a teal that keeps 4.5:1 with white. */
export const NEW_LINE_CHIP = { bg: "#0b5e5a", fg: "#ffffff" } as const;

interface LineRow {
  id: string;
  account_id: string | null;
  name: string;
  number: string | null;
  is_default: number;
  position: number;
  icon: string | null;
  chip_bg: string;
  chip_fg: string;
  assistant_id: string | null;
  booking_calendar_id: string | null;
  summary_email: string | null;
  contact_label: string | null;
}

const blank = (v: string | null | undefined): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

export function lineFromRow(row: LineRow): Line {
  const iconSet = blank(row.icon);
  return {
    id: row.id,
    name: row.name,
    number: blank(row.number),
    isDefault: row.is_default === 1,
    position: row.position,
    iconSet,
    chipBg: row.chip_bg,
    chipFg: row.chip_fg,
    icon: iconSet ? (ICON_SETS[iconSet] ?? null) : null,
    assistantId: blank(row.assistant_id),
    bookingCalendarId: blank(row.booking_calendar_id),
    summaryEmail: blank(row.summary_email),
    contactLabel: blank(row.contact_label),
    accountId: blank(row.account_id),
  };
}

const LINE_COLUMNS =
  "id, account_id, name, number, is_default, position, icon, chip_bg, chip_fg, assistant_id, booking_calendar_id, summary_email, contact_label";

/** Every line, default first, then by position. Throws when D1 cannot be read. */
export async function readLines(db: D1Database): Promise<Line[]> {
  const { results } = await db.prepare(`SELECT ${LINE_COLUMNS} FROM lines ORDER BY is_default DESC, position, id`).all<LineRow>();
  const lines = results.map(lineFromRow);
  return lines.some((l) => l.isDefault) ? lines : [BUILTIN_DEFAULT_LINE, ...lines];
}

/**
 * Every line, or only the built-in default line when the table cannot be read; never throws. For the call flow and
 * the emails, which must work whatever D1 does. A failed read is logged when a log is given.
 */
export async function loadLines(db: D1Database, log?: (event: string, data?: Record<string, unknown>) => void): Promise<Line[]> {
  try {
    return await readLines(db);
  } catch (error) {
    log?.("lines_read_failed", { message: String(error) });
    return [BUILTIN_DEFAULT_LINE];
  }
}

/** The default line of a list (the built-in one when the list has none). */
export function defaultLine(lines: readonly Line[]): Line {
  return lines.find((l) => l.isDefault) ?? BUILTIN_DEFAULT_LINE;
}

/** The line with this id, or the default line for null or an id that is not listed. */
export function lineById(lines: readonly Line[], id: string | null | undefined): Line {
  return (id ? lines.find((l) => l.id === id) : undefined) ?? defaultLine(lines);
}

/** The line whose number this is, or null when no line has it. */
export function lineWithNumber(lines: readonly Line[], number: string | null | undefined): Line | null {
  const n = typeof number === "string" ? number.trim() : "";
  return n === "" ? null : (lines.find((l) => l.number === n) ?? null);
}

/** The line a call came in on, from the number that was called; the default line for anything unknown. */
export function lineForNumber(lines: readonly Line[], toNumber: string | null | undefined): Line {
  return lineWithNumber(lines, toNumber) ?? defaultLine(lines);
}

/**
 * The line of a stored call: its `line_id` (migration 0024), else the business number of the call (the number
 * called for an incoming call, the number called from for an outgoing one; rows read before the column was
 * filled), else the default line.
 */
export function lineOfCall(
  lines: readonly Line[],
  call: { line_id?: string | null; to_number?: string | null; from_number?: string | null; direction?: string | null } | null | undefined,
): Line {
  if (call?.line_id) return lineById(lines, call.line_id);
  return lineForNumber(lines, call?.direction === "outgoing" ? call.from_number : call?.to_number);
}

/** The assistant that answers a line: its own, else ASSISTANT_ID on the default line; null means voicemail. */
export function assistantIdFor(line: Line, envAssistantId: string | null | undefined): string | null {
  return line.assistantId ?? (line.isDefault ? blank(envAssistantId) : null);
}

/** The Google contact label of a line (see `lines.contact_label`). */
export function contactLabelFor(line: Line, labels: { labelN8Builds: string; labelTechForPros: string }): string {
  if (line.contactLabel) return line.contactLabel;
  if (line.id === DEFAULT_LINE_ID || line.isDefault) return labels.labelN8Builds;
  if (line.id === "techforpros") return labels.labelTechForPros;
  return line.name;
}

/** The contact label for a line id, over a list read once (for code that labels several rows). */
export function labelResolver(lines: readonly Line[], labels: { labelN8Builds: string; labelTechForPros: string }): (lineId: string | null) => string {
  return (lineId) => contactLabelFor(lineById(lines, lineId), labels);
}

/** The last four digits of a number, or null. Only these are ever shown to a client. */
export function last4(number: string | null | undefined): string | null {
  const digits = (number ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/** The line as every API item carries it. `icon` holds absolute URLs of the tile at 1x, 2x and 3x, or null. */
export interface ApiLine {
  id: string;
  name: string;
  numberLast4: string | null;
  icon: { x1: string; x2: string; x3: string } | null;
}

/** The line for an API item. `origin` is this Worker's origin; without one the icon is null. */
export function apiLine(line: Line, origin: string | null | undefined, fallbackNumber: string | null = null): ApiLine {
  const files = line.icon?.dark ?? null;
  const urls = files ? files.map((f) => iconUrl(origin, f)) : null;
  return {
    id: line.id,
    name: line.name,
    numberLast4: last4(line.number ?? (line.isDefault ? fallbackNumber : null)),
    icon: urls && urls[0] && urls[1] && urls[2] ? { x1: urls[0], x2: urls[1], x3: urls[2] } : null,
  };
}

// -- The icon files -------------------------------------------------------------------------------

export const BRAND_PATH = "/brand";

/** Action icons (Listen, Block, ...) are drawn at this size (px) in the emails; the files are 3x. */
export const BUTTON_ICON_SIZE = 18;
/** Detail icons (beside a field label) are drawn at this size (px); the files are 3x. */
export const DETAIL_ICON_SIZE = 16;

// Kept as base64 so the Worker needs no asset binding. Every file is a 64-color (icons 32-color) PNG:
// - n8-mark-*: the cyan and navy N8 monogram (1254 px original, transparent), trimmed to the letters
//   and resized with Lanczos.
// - n8-tile-*: the Flow N8 Blue monogram tile (1254 px original), its black corners made transparent
//   along the rounded border, resized with Lanczos.
// - icon-*: the line icons of icons.ts, rendered from the same SVG drawings (iconfiles.ts).
// - n8builds-20.png and n8builds-40.png: the chip icon of the emails sent before this design, kept so
//   those emails still show it.
const ICONS: Record<string, string> = {
  "n8-tile-24.png":
    "iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAMAAADXqc3KAAAAwFBMVEUACSQAAhcAPYcAQYz9/PwJFC8BNnQBl/YBuP4AAAAAiP8BqfkBJk0BWLoBi8xWXG0BHUcBd9UBxP/l5ugAf38AerYAdO8Bhu8C1P4BR28CWYoBZqUAd/W2ucHGw8gAgrdnbX0BX7ABW8AAaZgBbNEMktAoIzIwN01GTF9fZHRtcYB/g5CNk56WmaSeoaqytb3P0NXb3eEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADRgPUcAAAAQHRSTlP+/v79//////8AV///zP///////wL/gv//////////////0P///////////////////wAAAAAAAAAAAAAAAAAAYxrI7gAAAPlJREFUeNp1kolugzAMhm1wDgiEkJZyt93a3ff7v9zCpQIbvxRF0ec/dmLDPghjf6U4DPYQHDjgSsAPAYQc4Y+QhxDDv4rBWxiGm9zuLwGWJ10bnIEhELPCSqsinABC8vH5yrAsFI8ymU0A2ZGcfh4vRYUYSe1CvR58ER1bt6pCM6xkOjrwiegN8UyUaCu0ElMOTGjHXAE7OmdSqgF4N8CofbCCm1rlbOFg71q6ShFTwXHugJOVjXHPuYEXos4h5bVJI3MncjOC5++2c+gSGiWc/DH57AdZnedp14cl6BC4iqAH/qpPw9GVu9Go++3Wbg5DPz7eQv34/AL1bw0xtT2UaQAAAABJRU5ErkJggg==",
  "n8-tile-48.png":
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAAAwFBMVEWTk51PUmQuNEkAZOcAf/8Ai/+6vMPIvb/f3+MACSQAAxkBEzYAdO/8/PwBtvwAqPgAAAAAiPkAlvwBw/4BJk/n5+kAqv8DN3ABZ7ABZs+0trwHQ28BWI0BeswBHEgBLGoAhP8Ah/8Ahv8ENFkBRo4AavcAe/sAi/8Bg/+lqLABPIMBeLPMxsnT1NgAAP8AXNABhs0BlsxobHsAV8o9QVVWWGh6fYoDUH0BVq0BZpYBff8BhLoAkf8Bo9wB0f8nLkR8fXVZAAAAQHRSTlP///8HUgv////+/v/9////AP////7/A/7//////////o+3VP/+/wVh2P/+////AQv/////////////3f9i////1hu+RQAAAkdJREFUeNqVlul6qjAQhuPp2ZhgNlGggFTB3bbu3U5P7/+uOgm4YYvw/Yrwvc8MMyYTIoToiMd/PfuKeqNHcYNmIsRQ9Mf+tEtL5Uz9cR+tgjx0xJ3tQAXF9p3oPBD0+xZYFQSWJojo29X8hvgpyK9Xp6Ififh1SEbryn4k/BHpuXWAaY/Y3TqAYxOblgFZQY8/u+UAWEn48hIcHUDLALBC3kIxHlYCgC7RzBjnrLX4FjhNefmfsT3iwZcAWB+N7YYaBELtXwbJE0eCZ909B4Du7puo9u1GP3pvsdabDkgV4yy8BKDxt7kXAXAYZkOzWBgiugBg2zwRAQcD8OxN8BUAP5pnalj4tcxkDjMEvAvgt/HNd6uJWbStN0xpqXdWyLnibgHIA6z0R27aerl1TEVns4UuUlQsK+yyzHFJYaXXE3hiRmjnC3oBmEQ+ssdUh7iHJDNreVDsNNzqvGneEd2OP8ZvGKV4dBWYBzobtgiSINJEsUpFYO7y7C+k5SGhsgp/A7TniU6G5bWxpJIqLAEoCbipT5zXxkPAL4vgcNODQWXgPfMP1vmXSinVcxlgEhoMbJma/YQBpHKvAe7atqXyXDeN0C9z2xGY604fgBYLINaJGOFCTot9WE0mE7LfqrMZVh3Sg1vK54s9fXZgZUsIFM+BFKqcS/g6jNAdpV2odJDpSBZOKwsqnnwn2dUACrg+jOse9/UGStojI7/myBqO4+pD0R3f1By7faEH+6DWYDdXh7jG1SG/nLhXLifdw+WkzvWng+ZPmFJ2+o+W9mgAAAAASUVORK5CYII=",
  "n8-tile-72.png":
    "iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAMAAABiM0N1AAAAwFBMVEWZnKZYXG0AZdXW19oAefYBhLsAgf8A//8BN40UTG8Aar8BdqoAXvl+gY4lK0EDb+cB0v9COEq6u8IACSQAABUAhv38/PwBtfwARJMBp/sAAAAAlvwATKIBxv4GEy8Aevrj4+UZIzsBV4oBJlMBR3MAZdAAqv8AVK8BdvEBaK4AaPUAAP8AefcAg/8BN2vHyM0BddQpKDsAffsBldIAGkUBevg0NUkBiMt2eogBK2UBWsUBZZgBNlwAVbYBo9sAVf8ynmimAAAAQHRSTlP//xD/o/+cAf3/DP////9V/////v79///+/wD//v/+/f////3//gP9VP/+AZTV/v///wP//nz////9/v//DP8DHM+ncgAAA7FJREFUeNqtmGd72jAQgAWEpEmaLp3wimXwYM+wIbT//19VlmQjg03wuA/wAPbLbZ8OmVy6pnnqP05ILpmM+y/81lAQf/1n1tcT4gQ9PYf0AodM1h/s5gg0+jD7hBz2GHIKnQaE9M2PkQAxzpgEKwCcVxjLG5IxJyFz1DUfiF4AI1i4Rx7M7oiBukyfbwUxHKUznbom6jL/6CU4jNQjP80ueqqToBSHydCpPyFzTVYlQbAnaxOdSK+sQhgC54T6xCsPmpI+enRwaQHqjNHkABWQggkqGfs4A3KCRI1df/2eC8QInU/f/6RXqHwgoMelptm2pi2fMRQGAT5yiJDlJxQEQedvTNE0Q9NcKASCjqZwGMnQfCikkdTHtoV5BhMKX4HCAFOKlTjD8RfXyF66vtsUHO31CxBAp4Zm7XZ7hmrRn1LpZ5+n0dTgJEWlNBAsULsVSXvH4ww+x9jSLTAVKvm3QLBrJWS2YT/DK7drG10J25CkHW+AALUupQbsRg6KIw4uV2mggJwkKIXTam0Amheg4xUoqVEqp9Wg0rRmfOWWO1vPAsGmlSpIOluTdSEtM7ws0+BP7OLa5sfzWT2KZT5PeRNxOcbYZuXRWaGaaDuLhvy8A1cWyNZ1WQsIMRajZoHQOU6ywGRGzQAvbVmsIq1Z8AeZtQazyCVXSdUButTOEB6y7DZC20mFQpXOGTBIYAzLy2wj8V1UuaIRsQd2kmMZbpZpsJD1pYAiaxfc2aFn+JsVikpK1SgF9DvmbF3fH1iSNIWcoI0rQ2aINkIHgkTobRC+AC1ijnQw87wgnQN+B6i98GVz1WJTgBIOmkNaiaQ6u9E6c5QMhEFoGbMN7vQRRhtZr4amDpqgW3xkX8GdGkVNNuQMU0DevSB4jjjW9+EhYdoNjdJMM+yYM3TiqgBPcJy78wj/lY1oyDjOXPoW8FyAeulRywYZh5DjkLnHE9KTHDLNC/JWDgMRljxz3dcDS3LmGN8CNVTQUrRq5gPOsXiZRee1PdwEqZkdOnvJfAxYchSMOp9fNP/a2263e6upfcZt+uKhvYo4Vgrn6ilyPWrGH4HOjQQn+YC+fNLeHP10cgYFHpQYRvF0MOfR6nklhlE5H9PVKhzBys3ZkR9x2YH9Br5S0HtFh5pJUNExa1zVwa+v1F6po+gLOVRwOCan8LjuVXJcr2KB4JD6E19pvJddafTNrliy6BUsWapb+8hFlFcElVhExasxL/dqDO8Tq7Fyy7q6sqwrvD58VNaH/wH8+rtp35iaMwAAAABJRU5ErkJggg==",
  "n8-mark-24.png":
    "iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAMAAADXqc3KAAAAwFBMVEUAAAAGFzYCFzIGFjQNtvkFFjMFFjQFFjUb1PwAAFUFFjQA//8UyPoFFTQEvfok2P0ABDEKqvEKq/kAAH8PuPIAf78WyfcAAP8IpPYUyPgd4/8FDSoAf38Af/8HnfcGnvEYzPEYyfcd2vka2PghyvYEDiwAHBwAJEgASG0RaokLZ5EUhK0bnMMAqqoAqv8Av78QvPUfz/Qf3PsX0PUA/wAkttoiyvAi2vsh4P8AAAAAAAAAAAAAAAAAAAAAAAAAAAD1pnxJAAAAQHRSTlMA+hIs+k9zy/sDswL2kAn5CSr4AigEFwF2y//8AgIOJk6pbIH4zQkHB0r1/vgDAwRNMEmgAQe+1/8AAAAAAAAAR46AlQAAARdJREFUeNqNUtlygzAMlG2MDRgDhnCkudP7vtv//7JKNmSmbTrTfRDMrrysLAD+iZJKclTi/Bh7HivGlIT6ZzfShPi7Ww0pGyECs7QZIgFBzUJizT1/H+RLyBlL8SUOD8ig3e13z2+wyKmVg/RCtnzd6/n8s/jYEIPulCCm/pe5RhRF8eRDpVRolo022mwHfVq8+68TJMZdDMYMLcy2qFydjYLCE9YY8wgtNKa49bPJOMRtoihqsofM6ptg4uOyMghgob0+IYGXSSl8uAqFCmYgPI9xLnxqDpVzQUB7vKq0BKH8gGvnXBCkb2VqvMS1I6s74AK3l7Pp2mtY9X2/gm5cqEQ3lYtfi5o2Sz2dtbY70En9578w4QuSSQ5fXd2m6QAAAABJRU5ErkJggg==",
  "n8-mark-48.png":
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAAAwFBMVEUVqeAfzewh2fsqf38Av78f1/cAAAAGFjUWyPkAAFUb1PoNt/oAADgJqfgFFTIFFTIj1PoFFTMA//8DFTEFFTMFFjMFFjQAqPshzPcRyvIJpu4AAP8Af/8EvfgPt+4PtvMKqPIAf38Aqqoc4v8EDCkInewUttQVxvETxPYb1/gk4f8AAH8AmNgYyPIWyfUc1/cWq9ISvvMZ1vUhz/Uh1vgDBSEAJCQKL08LOVkASG0AVX8JXIYAZpkPc5wUirQAkbaS2pV0AAAAQHRSTlPxHFsGBIgA+/oD+vsF9zFP+o8BFm+wzwT6DzQBAgcuT08CA//8OAxz0NL/AgtMsKoUdFqszooH++oHBv8F+/oHbwdpqAAAAlNJREFUeNrVltl24jAMht1ORybBdRJngUDDTCjDUrYus6/v/1Yjr3EIcOhldcPJ6f/ll2xFKoFXBnl7QMD0L3uFQ8q5lAcXAKjhSUEx8iy9wCEAnlMXmfYg5/QR9SNRBLlYbzzOOHB6GPycwxryDpCjBTldsE094pFlUzgDJFoTqUf3wHxgLIQY2wdWmKNhAV7zV1t2A6BY/Q6q2i+Zq7NkxiJpAKmuy7KcKtYHwAOcg7iDx+f9KgzD1f76CuAOO8hlrSoqWjXg359X9/eoD+P4IX4/h6mtIcfXY8c2fkTp53ulVgAin6/gpz2YRBWk6UJfnBDzldVbopzWJidaZJlhMSN5ceNBvbP6HsZQEi/wu9NKmN5aOghYGKlGhpKIt/DOJuX06pMgNZQ9Je/1dovtYmmQF/hxaKEPjFRooPVb+YJqp4lhCRk92t4Cllr/AcpKlDBfSmAYX3/pNKsputL6JVTSoYSnUDl8d6lnmWt01a0TDTwJBUyFfI7Jt5k5VO7dg+6lSa+PgRnd6EtHICR05t4ZMMZsoxTKoW+AgQYe++Ffr06mmy+zPIFRCxDo8GdGvaRbA4E7oG+AKUx+NfoG4KeAoD0sUjtZowsBV0PequEWgY9tIHEKPCRXAs4ZBG5lHACZleh7yKg3NT4dAbAHUnfTSVJQ6n1AXQD7mHUnqyp5fQSIErUYgsPPQfdeB2iWU4eIzLgfEUWM5Ow4iKjwtkPqFsq/zWCw2RzfWJEquFAbKzAry0zT8XECJ1rKoNmJ0kHOYDE+McSD1vJ9m/86dOI/CbZXH8MpHGUAAAAASUVORK5CYII=",
  "n8-mark-72.png":
    "iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAMAAABiM0N1AAAAwFBMVEUe0/IZzPQTpdsDFycILEwLTnMSc5oTsN4VsuMAABMVkr0PuvMA/38kyOwAAAAGFjUWyPkb1PkNt/kKqvkAAFUi1PoAADkFFTIBvv0FFDEA//8FFTMCFC4hzfgFFTIFFTQFFTIJpfEAf70Aqv8AAH8JpuwXx+oECycGnOoPtesPtfEAv78d4/8Ot+sa0/MAf/8AqqoVx/Uj4v8AAP8TxPESxfAZ0O0b1vch1PUPYYcAf38Tps4Xs9USvfMOyckIxvGNlDm/AAAAQHRSTlNlsxMU+/3qSutC+4MCDgD8+vr7+gP6BU8FMAGuFPpvz49xBAMCUi77UEd0BP8rjQIDyv8Bdog30qj6Ag0RswcR0V90gAAAA35JREFUeNrtmGt3ojAQhqPdbru3IBiDCQhULb2u1d7v/f//aidASAKJorvftnN6epTTPLwzmUtShP+RoU/Q/wAiVH6ifwMiBYExFsfy2y4gWBiHWeoVFiVMR6GtOFRSKhbbUVHoNS3ZCZR5bcukd6i7X5HnWUl0KxC16im9I1uACE48l8VbKWJOThWmbqC5I0CaJNTNMV0QZCILIyNKtDNIWxe2fI26xyjWOYQSUbrM9A11EhS20sbIB9YRpK+JbRvJ4F1NEOfjwji/sYUo1fmp5m4DtOTalzFvgyL9r50gDivf7xFaLBYI5c/lA7ei2BEjsSpfPPiXwq5H/sPiHh46Y6TnFtVBsOS+51/60kaj69FjXuCpVmiJ2jVTpgTN8OvC12xUGird03KGYUgjkUehNbNnOH+4tICuH38CyZbZoWeEqAItce6bNqpJeNyotSzcM2pNq/4r/OG3TJIQyCXOtmb0Iz7rrxRgMIAfsMlkUqJyEDyPUxcnVB2S4zvJ0E2Cepiv6WyJ6tmc56Cipvj1r0klSjhHHaQ6HZDYsZ7S4q9u8/FrfitRpaQZwY4oZWquXeHfyh3/rl8V2kppmvyCenDFKIolaIxvlVt3olbBPvCLRjrAzBlrL5W7xnGvFrTC/Ll8wTs+G9Qk9G1N64eOUOQRxy/KszN8geuaeauT4OuJqSGK0taIREstRIdT1c7G/FxynnROmsTFESlqpCSaVT4IewMdSlH5fDTZP2nGlhDzSCFyAF2IBUFhgx8QedVWCqV+8MXgyBMf0Qs5gglagIIKdK6ByqzwDw0OOEFsMwpkoqkbFAz87448bkxNaCRORUvcD/zGdnnMGFKJXrgAOg5soBm49nRi7RgSFGogugZ0sN/kpHs7gKjl6NlQlOijFoJdg4KNoFDbtLkakNWuKdDRJlCkdk3v42IeVaDhOlCU6cGwCBJHlAI0LMwFysyxBnONUGqUSDH7p/i0Ag3toMTIYXnW14s2paVrp8M1oJSJqZoZ5R+GSdTagg2giBZBidc3tvlGRUl5kSK2HWwOSDcoAc1zudfuSSsHJOyaFQTxZHrWZOs5bkW4cdW0k9L6ZdBq7dvfvkWEqe3eR+oBeTM9PSrtuL/hQpsYqHIM7HCDFO9mWTmJUriQUMN3AZqWR+vx1U2XyzqO4zhuX/y3vfdTmRCUfP6T5RNU2x+vSU5hv70l7gAAAABJRU5ErkJggg==",
  ...ICON_FILES,
  "n8builds-20.png":
    "iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAMAAAC6V+0/AAAAwFBMVEUACSUAAhgANHUHFDH6+fkBtvsBO4EAlvMApf/q6uwBXcQBW5ACyf8AAAABJU4Be7ABjPgBSJIBeuEEltkBTHsBSZ0BV7kCZpQAa64Bd9EBg9gEo9pNWm2eoKqmpq8BJ2sAZu8Anv8Bp/8C1f8mJjcqL0QvNEgqW3tTZnxtc4KOhI20t760xdDFx83T1Nje3+IAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACelf0FAAAAQHRSTlP//v7////4/yL/sv//AP///+r////dt/////////////8l//////////////////8AAAAAAAAAAAAAAAAAAAAA1w2fUQAAAMxJREFUeNptkQcOgzAMRe04gxFGoQNo6d7z/rerAwhB1S8rkV7syP6GyAu0GEgHXgS7CeBINPNgDggjIQUgBswl8qkHEClMFoSAooH8zkFLq6yhDuKpfr9uuDhMcapCbCCepdM9sYRxDx+yPq58eVF5aEzcQvIlIa7lNbdKVQAd9Pn39TNXIU32BQ7gaqlKbjNLqYVSMiys2cYYp1lX/nGZSbIxpkyNbsuBiOdxTVdppvuJmiFdUHOJkSGtYWzIX+u8X5OBTeZ1iN91fAHmJgkuHpigtwAAAABJRU5ErkJggg==",
  "n8builds-40.png":
    "iVBORw0KGgoAAAANSUhEUgAAACgAAAAoCAMAAAC7IEhfAAAAwFBMVEUACSQAARcAZdP8/PwBuPwHFDABqPkBmPoAAAAAiPrk5OYBO2gAiP8Cxf4AJUwCSHIBG0cBRJIEWIwAdekBhv8Af/8BePQAiv8BW6oAZ/AAAP8BNVoBaLABd9XV1dkBXMMBh9QAqv8zOU0bIjkAlM09Q1dTVmepp666vMPGu7wBPIQMYZMBgv9qa3mQkp2ssbnDxcsBLmcAO6YEdq4Ai/8B0f8A//8mK0F2eYd/go+GgY6foasAAAAAAAAAAAAAAADviwFJAAAAQHRSTlP+/v7///7//wD///+U/////v//9XcC3Cj/+wH///////8D/////////////6P/////////H/8B//////8AAAAAICGONAAAAdZJREFUeNqNlYly4jAMhiUn8tHcCZCEo6XAQmm3x97X+7/Xykm34C6G/JPMeMZfJFm2/4Ceftd1PBFeTeJaj7WG6ViPxH0OXuVFNdLjKdzqjzeA6Ad5TsT6FvTo5gz1ioqRhlrARSG0XyG+xwFkEUNFQ8B8AsJf2fEShQ9EpFmUAl4CcbYJWZsMz4NYJknY6QH/B7GXHWXfmJGK3zDC9yD++Lm7e/61shOS40UAmZRy+Q5EeAp6PXGBSZjY6rAMpezb9wbSS/BPd5hxQLJfRwymDoi74KDf1EdEnEup6Dg1frDAy3a1vbaD9SYJZUZUco1zp0b806VkkSUfU9sZKflZkrsYO71CAsJHHj3jF2Y6RW4f6SoIruitiF3Wh5NKKbePLrh/sJ2ez9KSQZXjaXAV7EvLlbbiiMHGA273meUW3TQulFqcTg3UxVOfe3CuTEWnI3adUa2wRxHBGOOJiFHC621b09h7ygGNr8aI46VtZdSyaQxzxt1rbvh1D85C3oxPxjbGYqZwd4bWa3o9lymn5L5IhzucnsON65dL5cKYqknx8i0EoiNPEv577TrXOdCRgEk+0FLiYqBJ1S1cJJGqujNSHGKkg63Zmn1VDDB7zf+GIb+PvxHGHHZqF7R6AAAAAElFTkSuQmCC",
};

function decode(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The bytes of an icon file, or null for any other name. */
export function iconBytes(file: string): Uint8Array | null {
  const b64 = Object.prototype.hasOwnProperty.call(ICONS, file) ? ICONS[file] : undefined;
  return b64 ? decode(b64) : null;
}

/** GET /brand/<file>: a public, cacheable icon. Anything else under /brand is a plain 404. */
export function handleBrandAsset(request: Request): Response {
  const { pathname } = new URL(request.url);
  const file = pathname.slice(BRAND_PATH.length + 1);
  const bytes = request.method === "GET" || request.method === "HEAD" ? iconBytes(file) : null;
  if (!bytes) return new Response("not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(request.method === "HEAD" ? null : bytes, {
    status: 200,
    headers: {
      "content-type": "image/png",
      "content-length": String(bytes.byteLength),
      // The files never change under the same name; a new icon gets a new name.
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "cross-origin",
    },
  });
}

/** Absolute URL of an icon file on this Worker, or null when there is no origin to build it from. */
export function iconUrl(origin: string | null | undefined, file: string): string | null {
  if (!origin || !/^https?:\/\/[^/]+$/.test(origin)) return null;
  return `${origin}${BRAND_PATH}/${file}`;
}
