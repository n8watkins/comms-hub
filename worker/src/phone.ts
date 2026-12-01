// How a phone number reads to the owner. The raw E.164 value stays in links and in storage; only
// what is shown goes through here.

/**
 * A US or Canadian +1 number as "(213) 555-0142". Any other value is returned unchanged: grouping
 * international numbers correctly needs per-country rules, and a wrong grouping is worse than none.
 */
export function formatPhone(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  const m = /^\+1([2-9]\d{2})([2-9]\d{2})(\d{4})$/.exec(raw.trim());
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : raw;
}

/**
 * A caller ID name as it reads to the owner. Carriers send most names in capitals ("JORDAN SAMPLE");
 * a name with no lowercase letter is shown in title case ("Jordan Sample"). Anything else, and the
 * stored value, stay as sent. The input must already be cleaned (see `clean` in summary.ts).
 */
export function formatCallerName(cleaned: string): string {
  if (!/\p{Lu}/u.test(cleaned) || /\p{Ll}/u.test(cleaned)) return cleaned;
  return cleaned.toLowerCase().replace(/(^|[\s\-'.])(\p{Ll})/gu, (_match, sep: string, ch: string) => sep + ch.toUpperCase());
}
