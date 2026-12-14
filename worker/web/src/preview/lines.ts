// The preview's two lines, each with its icon tile: the same 72 px files the Worker serves at
// /brand/n8-tile-72.png and /brand/tfp-tile-72.png, inlined because the preview has no Worker.
// Numbers end in made-up digits; no real number is shown.

import type { ApiLine, CallListItem, LineSettings, LineSummary, MeetingView } from "../api/types";

const N8_TILE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAMAAABiM0N1AAAAwFBMVEWZnKZYXG0AZdXW19oAefYBhLsAgf8A//8BN40UTG8Aar8BdqoAXvl+gY4lK0EDb+cB0v9COEq6u8IACSQAABUAhv38/PwBtfwARJMBp/sAAAAAlvwATKIBxv4GEy8Aevrj4+UZIzsBV4oBJlMBR3MAZdAAqv8AVK8BdvEBaK4AaPUAAP8AefcAg/8BN2vHyM0BddQpKDsAffsBldIAGkUBevg0NUkBiMt2eogBK2UBWsUBZZgBNlwAVbYBo9sAVf8ynmimAAAAQHRSTlP//xD/o/+cAf3/DP////9V/////v79///+/wD//v/+/f////3//gP9VP/+AZTV/v///wP//nz////9/v//DP8DHM+ncgAAA7FJREFUeNqtmGd72jAQgAWEpEmaLp3wimXwYM+wIbT//19VlmQjg03wuA/wAPbLbZ8OmVy6pnnqP05ILpmM+y/81lAQf/1n1tcT4gQ9PYf0AodM1h/s5gg0+jD7hBz2GHIKnQaE9M2PkQAxzpgEKwCcVxjLG5IxJyFz1DUfiF4AI1i4Rx7M7oiBukyfbwUxHKUznbom6jL/6CU4jNQjP80ueqqToBSHydCpPyFzTVYlQbAnaxOdSK+sQhgC54T6xCsPmpI+enRwaQHqjNHkABWQggkqGfs4A3KCRI1df/2eC8QInU/f/6RXqHwgoMelptm2pi2fMRQGAT5yiJDlJxQEQedvTNE0Q9NcKASCjqZwGMnQfCikkdTHtoV5BhMKX4HCAFOKlTjD8RfXyF66vtsUHO31CxBAp4Zm7XZ7hmrRn1LpZ5+n0dTgJEWlNBAsULsVSXvH4ww+x9jSLTAVKvm3QLBrJWS2YT/DK7drG10J25CkHW+AALUupQbsRg6KIw4uV2mggJwkKIXTam0Amheg4xUoqVEqp9Wg0rRmfOWWO1vPAsGmlSpIOluTdSEtM7ws0+BP7OLa5sfzWT2KZT5PeRNxOcbYZuXRWaGaaDuLhvy8A1cWyNZ1WQsIMRajZoHQOU6ywGRGzQAvbVmsIq1Z8AeZtQazyCVXSdUButTOEB6y7DZC20mFQpXOGTBIYAzLy2wj8V1UuaIRsQd2kmMZbpZpsJD1pYAiaxfc2aFn+JsVikpK1SgF9DvmbF3fH1iSNIWcoI0rQ2aINkIHgkTobRC+AC1ijnQw87wgnQN+B6i98GVz1WJTgBIOmkNaiaQ6u9E6c5QMhEFoGbMN7vQRRhtZr4amDpqgW3xkX8GdGkVNNuQMU0DevSB4jjjW9+EhYdoNjdJMM+yYM3TiqgBPcJy78wj/lY1oyDjOXPoW8FyAeulRywYZh5DjkLnHE9KTHDLNC/JWDgMRljxz3dcDS3LmGN8CNVTQUrRq5gPOsXiZRee1PdwEqZkdOnvJfAxYchSMOp9fNP/a2263e6upfcZt+uKhvYo4Vgrn6ilyPWrGH4HOjQQn+YC+fNLeHP10cgYFHpQYRvF0MOfR6nklhlE5H9PVKhzBys3ZkR9x2YH9Br5S0HtFh5pJUNExa1zVwa+v1F6po+gLOVRwOCan8LjuVXJcr2KB4JD6E19pvJddafTNrliy6BUsWapb+8hFlFcElVhExasxL/dqDO8Tq7Fyy7q6sqwrvD58VNaH/wH8+rtp35iaMwAAAABJRU5ErkJggg==";

const TFP_TILE =
  "data:image/png;base64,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";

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
    icon: { x1: TFP_TILE, x2: TFP_TILE, x3: TFP_TILE },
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
