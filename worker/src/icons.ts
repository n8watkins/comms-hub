// The small line icons of the emails and pages, drawn once on a 24-unit grid with round 2.2-unit strokes.
//
// Pages draw them as inline SVG in the text color (`svgIcon`). Emails cannot rely on SVG (Gmail strips
// it), so the same drawings are rendered to PNG files served from /brand/ (see lines.ts, ICON_FILES):
// one file per icon and color, at 3x the size they are drawn at, rendered from these same strings (see
// iconfiles.ts), so an email and a page show the same shape.
//
// Two kinds:
// - Action icons (18 px), beside a button or link label: listen, transcript, block, voicemail, unblock,
//   answer (Let Hazel answer).
// - Detail icons (16 px), in one muted gray beside a field label: phone, email, company, role, where,
//   time, pay, verified, contact. Only fields whose icon reads at a glance have one.

export type ActionIcon = "listen" | "transcript" | "block" | "voicemail" | "unblock" | "answer";
export type DetailIcon = "phone" | "email" | "company" | "role" | "where" | "time" | "pay" | "verified" | "contact";
export type IconName = ActionIcon | DetailIcon | "pause";

const S = `fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"`;

/** The inner markup of each icon, in `currentColor`. */
export const ICON_SHAPES: Record<IconName, string> = {
  listen: `<circle cx="12" cy="12" r="8.9" ${S}/><path d="M9.8 7.9v8.2l6.8-4.1z" fill="currentColor"/>`,
  pause: `<circle cx="12" cy="12" r="8.9" ${S}/><path d="M9 8h2.2v8H9zM12.8 8H15v8h-2.2z" fill="currentColor"/>`,
  transcript: `<rect x="5.1" y="3.1" width="13.8" height="17.8" rx="2.4" ${S}/><path d="M8.6 8h6.8M8.6 12h6.8M8.6 16h4" ${S}/>`,
  block: `<circle cx="12" cy="12" r="8.9" ${S}/><path d="M5.9 5.9l12.2 12.2" ${S}/>`,
  voicemail: `<circle cx="6.8" cy="12.6" r="3.6" ${S}/><circle cx="17.2" cy="12.6" r="3.6" ${S}/><path d="M6.8 16.2h10.4" ${S}/>`,
  unblock: `<circle cx="12" cy="12" r="8.9" ${S}/><path d="M8.2 12.4l2.6 2.6 5-5.4" ${S}/>`,
  answer: `<path d="M5 7a2.6 2.6 0 0 1 2.6-2.6h8.8A2.6 2.6 0 0 1 19 7v6.6a2.6 2.6 0 0 1-2.6 2.6h-5.2L7.4 19.4v-3.2A2.6 2.6 0 0 1 5 13.6z" ${S}/>`,
  phone: `<rect x="7" y="3" width="10" height="18" rx="2.4" ${S}/><path d="M11 17.6h2" ${S}/>`,
  email: `<rect x="3.6" y="5.8" width="16.8" height="12.4" rx="2.2" ${S}/><path d="M4.4 7.4l7.6 5.6 7.6-5.6" ${S}/>`,
  company: `<rect x="5.4" y="3.6" width="13.2" height="16.8" rx="1.6" ${S}/><path d="M9.2 8h1.6M13.2 8h1.6M9.2 12h1.6M13.2 12h1.6M10.8 20.4v-3.4h2.4v3.4" ${S}/>`,
  role: `<rect x="3.6" y="7.4" width="16.8" height="12" rx="2.2" ${S}/><path d="M9 7.4V6a1.6 1.6 0 0 1 1.6-1.6h2.8A1.6 1.6 0 0 1 15 6v1.4M3.6 12.6h16.8" ${S}/>`,
  where: `<path d="M12 20.8s-6.4-5.4-6.4-10.6a6.4 6.4 0 0 1 12.8 0c0 5.2-6.4 10.6-6.4 10.6z" ${S}/><circle cx="12" cy="10.2" r="2.3" ${S}/>`,
  time: `<circle cx="12" cy="12" r="8.9" ${S}/><path d="M12 7.4V12l3.2 2" ${S}/>`,
  pay: `<path d="M15.4 8.4c-.6-1-1.9-1.7-3.4-1.7-1.9 0-3.3 1-3.3 2.5 0 3.5 6.8 1.9 6.8 5.5 0 1.5-1.5 2.6-3.5 2.6-1.5 0-2.9-.7-3.5-1.8M12 4.4v15.2" ${S}/>`,
  verified: `<path d="M12 3.4l7 2.6v5.6c0 4.3-2.9 7.6-7 9-4.1-1.4-7-4.7-7-9V6z" ${S}/><path d="M8.9 12l2.2 2.2 4-4.2" ${S}/>`,
  contact: `<circle cx="12" cy="8.4" r="3.6" ${S}/><path d="M5 20c.9-3.7 3.7-5.6 7-5.6s6.1 1.9 7 5.6" ${S}/>`,
};

/** An inline SVG icon for the pages, in the text color; decorative, so hidden from screen readers. */
export function svgIcon(name: IconName, size = 18, cls = "ico"): string {
  return `<svg class="${cls}" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${ICON_SHAPES[name]}</svg>`;
}

/** The icon each number action shows: Block, Unblock, Send to voicemail, Let Hazel answer. */
export const NUMBER_ACTION_ICON: Record<"block" | "unblock" | "voicemail" | "unvoicemail", ActionIcon> = {
  block: "block",
  unblock: "unblock",
  voicemail: "voicemail",
  unvoicemail: "answer",
};

/**
 * The icon beside a field label, only where it reads at a glance. "Type" (contract, full time) and
 * "Wants" have none: any picture there would be a guess.
 */
export const FIELD_ICON: Readonly<Record<string, DetailIcon>> = {
  Callback: "phone",
  "Called from": "phone",
  Phone: "phone",
  Email: "email",
  "New email": "email",
  Company: "company",
  "Hiring company": "company",
  Role: "role",
  "Job title": "role",
  Where: "where",
  "Good times": "time",
  Pay: "pay",
  Name: "contact",
  Contact: "contact",
};

/** Icon colors in the emails: chosen to keep at least 3:1 on white and on Gmail's dark surfaces. */
export const ICON_COLORS = {
  /** Outlined action buttons and links (Listen, Read transcript, Send to voicemail, Unblock, Let Hazel answer). */
  blue: "#2f7ae5",
  /** Block: 4.7:1 on white, 3.6:1 on Gmail dark. */
  red: "#d23f31",
  /** Filled buttons. */
  white: "#ffffff",
  /** Detail icons: 3.6:1 on white, 4.6:1 on Gmail dark. */
  gray: "#7d8798",
} as const;
