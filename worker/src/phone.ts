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
