// The preview's two lines: the default n8builds.dev line with its icon tile (the same 72 px file the Worker serves
// at /brand/n8-tile-72.png, inlined because the preview has no Worker), and a Tech for Pros line with no icon.
// Numbers end in made-up digits; no real number is shown.

import type { ApiLine, CallListItem, LineSettings, LineSummary, MeetingView } from "../api/types";

const N8_TILE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAMAAABiM0N1AAAAwFBMVEWZnKZYXG0AZdXW19oAefYBhLsAgf8A//8BN40UTG8Aar8BdqoAXvl+gY4lK0EDb+cB0v9COEq6u8IACSQAABUAhv38/PwBtfwARJMBp/sAAAAAlvwATKIBxv4GEy8Aevrj4+UZIzsBV4oBJlMBR3MAZdAAqv8AVK8BdvEBaK4AaPUAAP8AefcAg/8BN2vHyM0BddQpKDsAffsBldIAGkUBevg0NUkBiMt2eogBK2UBWsUBZZgBNlwAVbYBo9sAVf8ynmimAAAAQHRSTlP//xD/o/+cAf3/DP////9V/////v79///+/wD//v/+/f////3//gP9VP/+AZTV/v///wP//nz////9/v//DP8DHM+ncgAAA7FJREFUeNqtmGd72jAQgAWEpEmaLp3wimXwYM+wIbT//19VlmQjg03wuA/wAPbLbZ8OmVy6pnnqP05ILpmM+y/81lAQf/1n1tcT4gQ9PYf0AodM1h/s5gg0+jD7hBz2GHIKnQaE9M2PkQAxzpgEKwCcVxjLG5IxJyFz1DUfiF4AI1i4Rx7M7oiBukyfbwUxHKUznbom6jL/6CU4jNQjP80ueqqToBSHydCpPyFzTVYlQbAnaxOdSK+sQhgC54T6xCsPmpI+enRwaQHqjNHkABWQggkqGfs4A3KCRI1df/2eC8QInU/f/6RXqHwgoMelptm2pi2fMRQGAT5yiJDlJxQEQedvTNE0Q9NcKASCjqZwGMnQfCikkdTHtoV5BhMKX4HCAFOKlTjD8RfXyF66vtsUHO31CxBAp4Zm7XZ7hmrRn1LpZ5+n0dTgJEWlNBAsULsVSXvH4ww+x9jSLTAVKvm3QLBrJWS2YT/DK7drG10J25CkHW+AALUupQbsRg6KIw4uV2mggJwkKIXTam0Amheg4xUoqVEqp9Wg0rRmfOWWO1vPAsGmlSpIOluTdSEtM7ws0+BP7OLa5sfzWT2KZT5PeRNxOcbYZuXRWaGaaDuLhvy8A1cWyNZ1WQsIMRajZoHQOU6ywGRGzQAvbVmsIq1Z8AeZtQazyCVXSdUButTOEB6y7DZC20mFQpXOGTBIYAzLy2wj8V1UuaIRsQd2kmMZbpZpsJD1pYAiaxfc2aFn+JsVikpK1SgF9DvmbF3fH1iSNIWcoI0rQ2aINkIHgkTobRC+AC1ijnQw87wgnQN+B6i98GVz1WJTgBIOmkNaiaQ6u9E6c5QMhEFoGbMN7vQRRhtZr4amDpqgW3xkX8GdGkVNNuQMU0DevSB4jjjW9+EhYdoNjdJMM+yYM3TiqgBPcJy78wj/lY1oyDjOXPoW8FyAeulRywYZh5DjkLnHE9KTHDLNC/JWDgMRljxz3dcDS3LmGN8CNVTQUrRq5gPOsXiZRee1PdwEqZkdOnvJfAxYchSMOp9fNP/a2263e6upfcZt+uKhvYo4Vgrn6ilyPWrGH4HOjQQn+YC+fNLeHP10cgYFHpQYRvF0MOfR6nklhlE5H9PVKhzBys3ZkR9x2YH9Br5S0HtFh5pJUNExa1zVwa+v1F6po+gLOVRwOCan8LjuVXJcr2KB4JD6E19pvJddafTNrliy6BUsWapb+8hFlFcElVhExasxL/dqDO8Tq7Fyy7q6sqwrvD58VNaH/wH8+rtp35iaMwAAAABJRU5ErkJggg==";

export const PREVIEW_LINES: LineSummary[] = [
  {
    id: "n8builds",
    name: "n8builds.dev",
    numberLast4: "0199",
    icon: { x1: N8_TILE, x2: N8_TILE, x3: N8_TILE },
    isDefault: true,
    position: 0,
    chip: { bg: "#000924", fg: "#ffffff" },
    configured: { number: true, assistant: true, bookingCalendar: false, summaryEmail: false },
    texting: false,
  },
  {
    id: "techforpros",
    name: "techforpros.com",
    numberLast4: "0188",
    icon: null,
    isDefault: false,
    position: 1,
    chip: { bg: "#0b5e5a", fg: "#ffffff" },
    configured: { number: true, assistant: true, bookingCalendar: true, summaryEmail: false },
    texting: false,
  },
];

const apiLine = (l: LineSummary): ApiLine => ({ id: l.id, name: l.name, numberLast4: l.numberLast4, icon: l.icon });

/** Every third call of the recording is put on the Tech for Pros line, so both lines show. */
export function previewLineOf(callId: string): ApiLine {
  let sum = 0;
  for (const ch of callId) sum += ch.charCodeAt(0);
  return apiLine(PREVIEW_LINES[sum % 3 === 0 ? 1 : 0] ?? PREVIEW_LINES[0]!);
}

export function withLine<T extends CallListItem>(call: T): T {
  return call.line ? call : { ...call, line: previewLineOf(call.id) };
}

export type OwnSettings = Pick<LineSettings["ringing"], "takeAll" | "schedules"> & { meetings: Partial<MeetingView> | null };
export const NO_OWN: OwnSettings = { takeAll: null, schedules: null, meetings: null };

const SHARED_MEETINGS: MeetingView = { minutes: 30, bufferMinutes: 15, callWindow: [480, 720], inPersonWindow: [1020, 1200], days: [1, 2, 3, 4, 5] };

/** One line's settings view, as the Worker builds it: the line's own over the shared ones. */
export function lineSettingsView(id: string, own: OwnSettings, sharedTakeAll: boolean): LineSettings | null {
  const line = PREVIEW_LINES.find((l) => l.id === id);
  if (!line) return null;
  return {
    line,
    ringing: {
      takeAll: own.takeAll,
      schedules: own.schedules,
      effective: { takeAll: own.takeAll ?? sharedTakeAll, schedules: own.schedules ?? [], ringsNow: !(own.takeAll ?? sharedTakeAll), message: "" },
    },
    meetings: { own: own.meetings, shared: SHARED_MEETINGS, effective: { ...SHARED_MEETINGS, ...(own.meetings ?? {}) } },
    updatedAt: own === NO_OWN ? null : new Date().toISOString(),
  };
}
