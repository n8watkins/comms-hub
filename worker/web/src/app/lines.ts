// The account's phone lines (GET /api/lines). With one line the Hub looks as it did before lines existed: no
// badges, no line filter. With two or more, every call shows its line and the list can show one line only.

import type { ApiLine, LineSummary } from "../api/types";
import { useResource } from "./data";
import { useHub } from "./hub";

/** The chip colors of a line the list does not know (yet): the Worker's NEW_LINE_CHIP. */
export const FALLBACK_CHIP = { bg: "#0b5e5a", fg: "#ffffff" } as const;

export interface Lines {
  /** Every line, default first; empty while loading or on a Worker without lines. */
  all: LineSummary[];
  /** More than one line: show which line each call is on. */
  several: boolean;
  byId: (id: string | null | undefined) => LineSummary | null;
}

export function useLines(): Lines {
  const { api } = useHub();
  const res = useResource("lines", () => api.lines());
  const all = res.data ?? [];
  return {
    all,
    several: all.length > 1,
    byId: (id) => (id ? (all.find((l) => l.id === id) ?? null) : null),
  };
}

/** How a line is named to a screen reader and in a tooltip: "techforpros.com, ending 0188". */
export function lineWords(line: Pick<ApiLine, "name" | "numberLast4">): string {
  return line.numberLast4 ? `${line.name}, ending ${line.numberLast4}` : line.name;
}
