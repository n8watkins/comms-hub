// How many SMS parts a text takes, so a long text is refused before it costs anything.
//
// Telnyx bills per message part. A text that fits the GSM-7 alphabet takes 160 characters in one part and
// 153 per part once split (the rest of each part holds the joining header); characters in GSM-7's
// extension table (^ { } \ [ ] ~ | and the euro sign) count twice. Anything else (an emoji, most accented
// letters, curly quotes) makes the whole text UCS-2: 70 characters in one part, 67 per part once split,
// counted in UTF-16 units, so an emoji counts two.

export const MAX_SEGMENTS = 4;

const GSM_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXTENDED = "^{}\\[~]|€\f";
const BASIC = new Set(GSM_BASIC);
const EXTENDED = new Set(GSM_EXTENDED);

export interface SegmentCount {
  encoding: "GSM-7" | "UCS-2";
  /** Characters as the network counts them (GSM-7 septets, or UTF-16 units). */
  units: number;
  segments: number;
}

export function countSegments(text: string): SegmentCount {
  let septets = 0;
  let gsm = true;
  for (const ch of text) {
    if (BASIC.has(ch)) septets += 1;
    else if (EXTENDED.has(ch)) septets += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) return { encoding: "GSM-7", units: septets, segments: septets === 0 ? 1 : septets <= 160 ? 1 : Math.ceil(septets / 153) };
  const units = text.length;
  return { encoding: "UCS-2", units, segments: units <= 70 ? 1 : Math.ceil(units / 67) };
}

/** The longest text that fits MAX_SEGMENTS parts, per encoding (for the docs and the refusal message). */
export const MAX_GSM_CHARS = MAX_SEGMENTS * 153;
export const MAX_UCS2_CHARS = MAX_SEGMENTS * 67;
