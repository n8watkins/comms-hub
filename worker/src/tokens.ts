// Design tokens for everything the owner reads: the call emails, the call page and, later, the Hub web
// app. One place, so the three read as one family: the same color means the same thing everywhere.
//
// Meanings, used consistently:
//   action  - the thing to tap next (Read transcript, Listen): a calm blue, never black.
//   danger  - blocking and calls that deserve it: red. Only Block and block-worthy flags use it.
//   care    - crisis and legal or official calls: violet, so they never read as "block this".
//   warn    - things to look at but not act on (still missing, a time limit): amber.
//   ok      - a message was taken: green.
// Every text color below meets WCAG AA (4.5:1) on the surface it is used on, in both themes; the
// contrast test in test/tokens.test.ts checks the pairs.

export const FONT_STACK = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export interface Palette {
  /** The page behind the card. */
  page: string;
  card: string;
  /** Hairlines and dividers. */
  line: string;
  /** Main text. */
  ink: string;
  /** Secondary text: labels, meta. */
  ink2: string;
  /** A quiet panel inside the card (next step, outcome). */
  soft: string;
  action: string;
  onAction: string;
  danger: string;
  onDanger: string;
  dangerSoft: string;
  dangerInk: string;
  care: string;
  onCare: string;
  careSoft: string;
  careInk: string;
  warnSoft: string;
  warnInk: string;
  ok: string;
}

export const LIGHT: Palette = {
  page: "#eef1f5",
  card: "#ffffff",
  line: "#dde2ea",
  ink: "#172036",
  ink2: "#4f586b",
  soft: "#f2f5f9",
  action: "#0b5cc9",
  onAction: "#ffffff",
  danger: "#b42318",
  onDanger: "#ffffff",
  dangerSoft: "#fdeeec",
  dangerInk: "#8f1d13",
  care: "#5b34c2",
  onCare: "#ffffff",
  careSoft: "#f1ecfd",
  careInk: "#4a2a9e",
  warnSoft: "#fff4d9",
  warnInk: "#6a4700",
  ok: "#0f6e4f",
};

/** The call page in dark mode. Emails rely on the mail app's own dark handling instead. */
export const DARK: Palette = {
  page: "#0b1120",
  card: "#131b2c",
  line: "#273349",
  ink: "#e8ecf3",
  ink2: "#a3adbf",
  soft: "#1a2438",
  action: "#7cb2ff",
  onAction: "#0b1120",
  danger: "#ff8e84",
  onDanger: "#1c0806",
  dangerSoft: "#3a1715",
  dangerInk: "#ffc2bb",
  care: "#c2adff",
  onCare: "#140b33",
  careSoft: "#251c42",
  careInk: "#d6c9ff",
  warnSoft: "#33280c",
  warnInk: "#f6d68b",
  ok: "#6fd3a8",
};

/** Type scale in px: meta, label, body-small, body, name. */
export const TYPE = { meta: 13, label: 14, small: 15, body: 16, name: 22 } as const;

/** Corner radii in px: chips and pills are fully round; buttons and panels share one; the card is larger. */
export const RADIUS = { control: 10, card: 14 } as const;

/** Smallest tap target in px (WCAG 2.5.5). */
export const TAP = 44;
