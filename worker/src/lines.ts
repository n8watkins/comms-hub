// The account's phone lines: which line a call came in on (or went out from), and how a line is shown, its name
// and its brand icon.
//
// Lines live in D1 (`lines`, migration 0024), so a line is added or changed without a deploy
// (scripts/line-set.mjs). Exactly one line is the default: it takes every call to a number that is not listed,
// as every call did before lines existed, and with only that line every call, email and page is what it was.
// When the table cannot be read (D1 trouble, or the migration not applied yet), BUILTIN_DEFAULT_LINE stands in
// for it, so a call is never refused for want of a line.
//
// Icons are small PNGs served by this Worker at /brand/<file>. A line names an icon set or none: the generic
// `default` (ICON_SETS), or one of the deployment's own from brand/local/line-icons (brand/README.md), which the
// web build adds to the assets. A line without an icon shows its name only. Email clients fetch the icons over
// HTTPS (Gmail through its image proxy); when images are off, the line's name still identifies it, so the icon is
// never the only signal.
//
// The icon is the square tile: Gmail's dark mode recolors an email's light backgrounds to dark but never touches
// images, and it does not reliably honor prefers-color-scheme, so one image has to read on white and on dark gray.
// The tile carries its own background, so it does. Pages show the same tile in light and dark.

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

/** The icon sets built into this Worker, by the name a line stores in `lines.icon`. */
export const ICON_SETS: Readonly<Record<string, LineIcon>> = {
  // The generic Comms Hub tile. A deployment's own icons are not listed here (see iconSetFiles).
  default: {
    email: "comms-tile-72.png",
    light: ["comms-tile-24.png", "comms-tile-48.png", "comms-tile-72.png"],
    dark: ["comms-tile-24.png", "comms-tile-48.png", "comms-tile-72.png"],
  },
};

const ICON_SET_NAME = /^[a-z0-9][a-z0-9-]{0,29}$/;
/** A tile of a deployment's own icon set: `<set>-tile-<24|48|72>.png`. */
const OWN_TILE_FILE = /^[a-z0-9][a-z0-9-]{0,29}-tile-(24|48|72)\.png$/;

/**
 * The files of an icon set, or null for a name no set can have. A set that is not built in is the deployment's own
 * and its files are named by rule; one that was never added is served as the generic tile (handleBrandAsset).
 */
export function iconSetFiles(set: string): LineIcon | null {
  if (Object.prototype.hasOwnProperty.call(ICON_SETS, set)) return ICON_SETS[set] ?? null;
  if (!ICON_SET_NAME.test(set)) return null;
  const tiles = [`${set}-tile-24.png`, `${set}-tile-48.png`, `${set}-tile-72.png`] as const;
  return { email: tiles[2], light: tiles, dark: tiles };
}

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

/** The chip colors a new line gets when none are given: a teal that keeps 4.5:1 with white. */
export const NEW_LINE_CHIP = { bg: "#0b5e5a", fg: "#ffffff" } as const;

export const DEFAULT_LINE_ID = "main";

/**
 * Stands in for the default line while the lines table cannot be read, so calls are still answered and emails still
 * go out. Its name and icon are generic: pass the real line wherever one was read. Never store its id (storedLineId).
 */
export const BUILTIN_DEFAULT_LINE: Line = Object.freeze({
  id: DEFAULT_LINE_ID,
  name: "My line",
  number: null,
  isDefault: true,
  position: 0,
  iconSet: "default",
  chipBg: NEW_LINE_CHIP.bg,
  chipFg: NEW_LINE_CHIP.fg,
  icon: ICON_SETS.default ?? null,
  assistantId: null,
  bookingCalendarId: null,
  summaryEmail: null,
  contactLabel: null,
  accountId: null,
});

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
    icon: iconSet ? iconSetFiles(iconSet) : null,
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

/**
 * The line id to store with a call or a contact suggestion. The built-in default line's id is in no table, so
 * nothing is stored under it: a row without a line id is the default line's everywhere (lineById, lineFilterSql).
 */
export function storedLineId(line: Line): string | null {
  return line === BUILTIN_DEFAULT_LINE ? null : line.id;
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

/**
 * The Google contact label of a line: its own `contact_label`, else (on the default line) the LABEL_DEFAULT_LINE
 * var, else the line's name. Google creates the label when it is missing.
 */
export function contactLabelFor(line: Line, labels: { labelDefault: string }): string {
  if (line.contactLabel) return line.contactLabel;
  if (line.isDefault && labels.labelDefault) return labels.labelDefault;
  return line.name;
}

/** The contact label for a line id, over a list read once (for code that labels several rows). */
export function labelResolver(lines: readonly Line[], labels: { labelDefault: string }): (lineId: string | null) => string {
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

// The built-in files, kept as base64. Every file is a small PNG:
// - comms-tile-*: the generic line tile (a rounded teal square with a white ring and dot), at 1x, 2x and 3x.
// - icon-*: the line icons of icons.ts, rendered from the same SVG drawings (iconfiles.ts).
const ICONS: Record<string, string> = {
  "comms-tile-24.png":
    "iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAA4klEQVR42mPgjotigGIH7rio9dxxUe+546L+k4nfQ81wgJkLMzyBAkNx4QSYBQ40MByGHRigXqKVBesZSAlzj7ZmMCYlThiIMfTQ9Wv/0QFIjBjL8Fqw5PDB/4QASA1ZFiAb/vD1q/9lSxbBgwjEBokRYwkDrmBB1iyVkYKhBiSG7AhcwYXVAliYg1yJzXBkS2A+Aekh2gIYAAUFTCx91oz/H75+BWMQGyYOUgMDRFmAHDzI3gYZDAMgNiH1A2cBzYOILpFM82RK84xGl6KCmoUdzYtrmlc4NK8yaV7p07TZAgDxz8PJwxXWcAAAAABJRU5ErkJggg==",
  "comms-tile-48.png":
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAABxUlEQVR42u1aO07EMBB17xtQ5QhpuQFlOiQXqSg4ARISHYKS5QxoW0TBASKgRBQ00LItFEuz9aCHsiisxl47iYnHYqSRIsefefbzjH9K10ZZtNS1menaNLo2NJE2rQ2lzU4usZjYaBeYYhuAStdmmaDxa122NrIAqoQN39RqE0CReM9zI1F0ATSCjO/OCbX2NiRUS9W6KakAZlLp80MjFaPi3ZNj2js/paP51bfiG2kx2hoNwP7lBd0+PdLnakU2wT/kQd5kAKB3Fx/vFCoog7KTAdg5PKD5wx0NFdSBuv4UABp8XrzRWIK6+oJQMYy/f32hs5vrX4q0GCCCAbhoA0NdRuAf8rjoFBUAJp2t90LcJPLaRjF0YgcB4LxN36G3URFtRAEA383JkACFspyExAlvAAhAHOeH+nFuTqCt0QFwEdZGHfRs1+vg2zZSqIOL2KMC4IYaRoXQwkU3zsX6UlP19T42+rj8vQ00RyNfb+QFACtKXwDbxBcA2vwHkA2FxE9i8W40i0AmfikhfjGXxXJa/IYmiy2l+E19FscqWRxsZXO0mMLhrvjjdfEXHOKvmMRf8mVxzSr+ojuLpwZZPPYQ99zmC9vNDlommEX8AAAAAElFTkSuQmCC",
  "comms-tile-72.png":
    "iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAYAAABV7bNHAAACq0lEQVR42u1cLU8EMRCtX7Oan4DC4k7yD0hWbE6QgCPBkeAISIJAEMwZLEEgCBKQhFwwII+zIA5zuuRd9pIDlp3ZvXY/X5NJNtl2277OTGe6nTFBHBklhUEc9YM4GgRxNAziyDaMhsnY+8lcVPPWVOolH7Yto0Eyt8IAhS0FJg2oMC9Aa0EcjToAzpxGyZxVAKHipEPgzGmSBhLBEUD6rXNGHQZnUdzCNIAGBOeH4v4BUI+g/KHeIkDknn+4aK57CEg6hSYxvQlGOvUpXoKYmYY6nqU5uKbKAazu7dqN40N7dH2VSniHOlWOsXSAMOnLx3s7/vyw2oK6aIO2rQVo++I8FyhZYOFbrQEIq+4CmDSgyuAobwCt7GzNxMJ3QR/oq1EAYcAv43dbVkFfvkByDtD6wb79mk5t2QV9ou9aA4RVLAIOOODh7dWe3d3OCM9FOBB9u+YkU5VY3Tw/2c3Tk8wJ4R3qoG5V4uYMIK1CBncUMf7QBm21irtWAGG71bC/C/sF39CIsSsTwAlAkp3jWoFqNgKMqRYAYUWr2F00ILngWOObe3y6BdLiuOAi41P3QKn6dgUkxb2sLjI+d64yjirQh88dzfgSL9gueXy2RX2C5zw+VpadtKyYGV8rBwNvWUWrVfDoyxcnG1/6R1p9rVuicR/w3pceKgwQjkSzzH1XlrdWj2S5ORhrrQDS7F55nFrUXWY3qx1A8Mil9nmL9D30SYDaAhBFjEqa2zwNRboaFbsadFZ53MEDMx651uHIlYf2/O3DH4f89czLCw24vMDrL7xAxSt4vMTJa8C8SN7+m/ZNDEVgMIsQzMJwKCEcigF1QkAdQzKFkEyKmRDUy7BwRVg4uUhILMDUFIrUFExuIiQ3YXocRXocJlhiii43KbqY5C0HQJ1OE/gN1C7bj3mzbAIAAAAASUVORK5CYII=",
  ...ICON_FILES,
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

/** The part of the ASSETS binding used here. */
export interface AssetSource {
  fetch(request: Request): Promise<Response>;
}

// The built-in files never change under the same name; a new icon gets a new name.
const BUILTIN_CACHE = "public, max-age=31536000, immutable";
// A deployment may replace its own icon without renaming it.
const OWN_CACHE = "public, max-age=86400";
// The generic tile standing in for a missing file must not outlive the next deploy by much.
const STAND_IN_CACHE = "public, max-age=300";

/** The deployment's own tile from the assets, or null when it was not in the build. Never throws. */
async function ownTile(request: Request, file: string, assets: AssetSource | undefined): Promise<Uint8Array | null> {
  if (!assets) return null;
  try {
    const res = await assets.fetch(new Request(new URL(`${BRAND_PATH}/${file}`, request.url)));
    if (res.ok && res.headers.get("content-type") === "image/png") return new Uint8Array(await res.arrayBuffer());
    await res.body?.cancel();
  } catch {
    // The generic tile stands in.
  }
  return null;
}

/**
 * GET /brand/<file>: a public, cacheable icon. A deployment's own line tile comes from the assets, and the generic
 * tile of the same size stands in when it is not there, so a mail never shows a broken image. Anything else under
 * /brand is a plain 404.
 */
export async function handleBrandAsset(request: Request, assets?: AssetSource): Promise<Response> {
  const { pathname } = new URL(request.url);
  const file = pathname.slice(BRAND_PATH.length + 1);
  const readable = request.method === "GET" || request.method === "HEAD";
  let bytes = readable ? iconBytes(file) : null;
  let cache = BUILTIN_CACHE;
  const tileSize = readable && !bytes ? OWN_TILE_FILE.exec(file)?.[1] : undefined;
  if (tileSize) {
    bytes = await ownTile(request, file, assets);
    cache = OWN_CACHE;
    if (!bytes) {
      bytes = iconBytes(`comms-tile-${tileSize}.png`);
      cache = STAND_IN_CACHE;
    }
  }
  if (!bytes) return new Response("not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(request.method === "HEAD" ? null : bytes, {
    status: 200,
    headers: {
      "content-type": "image/png",
      "content-length": String(bytes.byteLength),
      "cache-control": cache,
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
