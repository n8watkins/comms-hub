// Which phone line a call came in on, and how that line is shown: its name, chip colors and icon.
//
// The owner may run more than one business line through the same receptionist (N8 Builds now,
// TechForPros later). The line is found from the number that was called (`calls.to_number`); any
// number not listed in LINE_BY_NUMBER is the default line. To add a line: add an entry to LINES,
// add its number to LINE_BY_NUMBER, and (optionally) its icon to ICONS.
//
// Icons are small PNGs served by this Worker at /brand/<file>. Email clients fetch them over HTTPS
// (Gmail through its image proxy); when images are off, the chip's own color and the line name
// still identify the line, so the icon is never the only signal.

export type LineId = "n8builds" | "techforpros";

export interface Line {
  id: LineId;
  /** The name shown in the chip, as the business writes it. */
  name: string;
  /** Chip background and text: must keep 4.5:1 contrast. */
  chipBg: string;
  chipFg: string;
  /** Icon file names at 1x and 2x of ICON_SIZE, or null for a text-only chip. */
  icon: { x1: string; x2: string } | null;
}

/** The chip icon is drawn at this size (px); the files are this and twice this. */
export const ICON_SIZE = 20;

export const LINES: Record<LineId, Line> = {
  n8builds: {
    id: "n8builds",
    name: "N8 Builds",
    // The navy of the N8 Builds monogram, so the icon sits on its own background.
    chipBg: "#000924",
    chipFg: "#ffffff",
    icon: { x1: "n8builds-20.png", x2: "n8builds-40.png" },
  },
  techforpros: {
    id: "techforpros",
    name: "TechForPros",
    // A placeholder until the TechForPros mark exists: a distinct teal, text only.
    chipBg: "#0b5e5a",
    chipFg: "#ffffff",
    icon: null,
  },
};

export const DEFAULT_LINE: LineId = "n8builds";

/**
 * Called number (E.164) to line. Empty while N8 Builds is the only line: every call is N8 Builds.
 * When the TechForPros number is set up, add it here, for example `"+15555550123": "techforpros"`.
 */
export const LINE_BY_NUMBER: Readonly<Record<string, LineId>> = {};

/** The line a call came in on, from the number that was called; the default line for anything unknown. */
export function lineFor(toNumber: string | null | undefined, byNumber: Readonly<Record<string, LineId>> = LINE_BY_NUMBER): Line {
  const id = typeof toNumber === "string" ? byNumber[toNumber.trim()] : undefined;
  return LINES[id ?? DEFAULT_LINE];
}

// -- The icon files -------------------------------------------------------------------------------

export const BRAND_PATH = "/brand";

// The N8 Builds monogram (the owner's public brand mark), cut from the 1254 px original with its
// corners made transparent, resized with Lanczos and saved as 64-color PNGs. Kept as base64 so the
// Worker needs no asset binding.
const ICONS: Record<string, string> = {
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
