

// The preview's two lines, each with its icon tile: the same 72 px file the Worker serves at
// /brand/comms-tile-72.png, inlined because the preview has no Worker.
// Numbers end in made-up digits; no real number is shown.

import type { ApiLine, CallListItem, LineSettings, LineSummary, MeetingView } from "../api/types";

const TILE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAYAAABV7bNHAAACq0lEQVR42u1cLU8EMRCtX7Oan4DC4k7yD0hWbE6QgCPBkeAISIJAEMwZLEEgCBKQhFwwII+zIA5zuuRd9pIDlp3ZvXY/X5NJNtl2277OTGe6nTFBHBklhUEc9YM4GgRxNAziyDaMhsnY+8lcVPPWVOolH7Yto0Eyt8IAhS0FJg2oMC9Aa0EcjToAzpxGyZxVAKHipEPgzGmSBhLBEUD6rXNGHQZnUdzCNIAGBOeH4v4BUI+g/KHeIkDknn+4aK57CEg6hSYxvQlGOvUpXoKYmYY6nqU5uKbKAazu7dqN40N7dH2VSniHOlWOsXSAMOnLx3s7/vyw2oK6aIO2rQVo++I8FyhZYOFbrQEIq+4CmDSgyuAobwCt7GzNxMJ3QR/oq1EAYcAv43dbVkFfvkByDtD6wb79mk5t2QV9ou9aA4RVLAIOOODh7dWe3d3OCM9FOBB9u+YkU5VY3Tw/2c3Tk8wJ4R3qoG5V4uYMIK1CBncUMf7QBm21irtWAGG71bC/C/sF39CIsSsTwAlAkp3jWoFqNgKMqRYAYUWr2F00ILngWOObe3y6BdLiuOAi41P3QKn6dgUkxb2sLjI+d64yjirQh88dzfgSL9gueXy2RX2C5zw+VpadtKyYGV8rBwNvWUWrVfDoyxcnG1/6R1p9rVuicR/w3pceKgwQjkSzzH1XlrdWj2S5ORhrrQDS7F55nFrUXWY3qx1A8Mil9nmL9D30SYDaAhBFjEqa2zwNRboaFbsadFZ53MEDMx651uHIlYf2/O3DH4f89czLCw24vMDrL7xAxSt4vMTJa8C8SN7+m/ZNDEVgMIsQzMJwKCEcigF1QkAdQzKFkEyKmRDUy7BwRVg4uUhILMDUFIrUFExuIiQ3YXocRXocJlhiii43KbqY5C0HQJ1OE/gN1C7bj3mzbAIAAAAASUVORK5CYII=";

export const PREVIEW_LINES: LineSummary[] = [
  {
    id: "main",
    name: "My line",
    numberLast4: "0199",
    icon: { x1: TILE, x2: TILE, x3: TILE },
    isDefault: true,
    position: 0,
    chip: { bg: "#0b5e5a", fg: "#ffffff" },
    configured: { number: true, assistant: true, bookingCalendar: false, summaryEmail: false },
    texting: false,
  },
  {
    id: "second",
    name: "Second line",
    numberLast4: "0188",
    icon: { x1: TILE, x2: TILE, x3: TILE },
    isDefault: false,
    position: 1,
    chip: { bg: "#0b5e5a", fg: "#ffffff" },
    configured: { number: true, assistant: true, bookingCalendar: true, summaryEmail: false },
    texting: false,
  },
];

const apiLine = (l: LineSummary): ApiLine => ({ id: l.id, name: l.name, numberLast4: l.numberLast4, icon: l.icon });

/** Every third call of the recording is put on the second line, so both lines show. */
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
