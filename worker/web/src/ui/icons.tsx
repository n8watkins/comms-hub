// The app's icons: a small hand-drawn set on a 24-unit grid, 1.75 stroke, so the app needs no icon
// package. Each is decorative (aria-hidden); the control around it carries the label.

import type { ReactNode } from "react";

export type IconName =
  | "calls"
  | "voicemail"
  | "keypad"
  | "blocked"
  | "settings"
  | "back"
  | "play"
  | "pause"
  | "mic"
  | "micOff"
  | "hold"
  | "hangup"
  | "phone"
  | "speaker"
  | "assistant"
  | "human"
  | "missed"
  | "close"
  | "check"
  | "copy"
  | "trash"
  | "offline"
  | "flag"
  | "chevron"
  | "plus"
  | "device"
  | "download"
  | "signOut"
  | "backspace"
  | "line"
  | "sound"
  | "calendar"
  | "contact"
  | "contactAdd"
  | "search"
  | "voicemailOnly"
  | "silent"
  | "dollar"
  | "server"
  | "bell"
  | "sun"
  | "clock"
  | "shield";

const PATHS: Record<IconName, ReactNode> = {
  calls: (
    <>
      <path d="M5 4h3.2l1.6 4-2 1.3a10.5 10.5 0 0 0 6.9 6.9l1.3-2 4 1.6V19a1.6 1.6 0 0 1-1.7 1.6C10.4 20 4 13.6 3.4 5.7A1.6 1.6 0 0 1 5 4Z" />
    </>
  ),
  phone: <path d="M5 4h3.2l1.6 4-2 1.3a10.5 10.5 0 0 0 6.9 6.9l1.3-2 4 1.6V19a1.6 1.6 0 0 1-1.7 1.6C10.4 20 4 13.6 3.4 5.7A1.6 1.6 0 0 1 5 4Z" />,
  voicemail: (
    <>
      <circle cx="6.5" cy="12" r="3.5" />
      <circle cx="17.5" cy="12" r="3.5" />
      <path d="M6.5 15.5h11" />
    </>
  ),
  keypad: (
    <>
      {[5, 12, 19].flatMap((x) => [5, 12, 19].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.4" fill="currentColor" stroke="none" />))}
    </>
  ),
  blocked: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m6 6 12 12" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.8v2.4M12 18.8v2.4M21.2 12h-2.4M5.2 12H2.8M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7M18.5 18.5l-1.7-1.7M7.2 7.2 5.5 5.5" />
    </>
  ),
  back: <path d="M15 5 8 12l7 7" />,
  chevron: <path d="m9 5 7 7-7 7" />,
  play: <path d="M8 5.5v13l10.5-6.5L8 5.5Z" fill="currentColor" />,
  pause: (
    <>
      <rect x="6.5" y="5.5" width="3.5" height="13" rx="1" fill="currentColor" />
      <rect x="14" y="5.5" width="3.5" height="13" rx="1" fill="currentColor" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </>
  ),
  micOff: (
    <>
      <path d="M15 9.5V6a3 3 0 0 0-5.6-1.5M9 9v2a3 3 0 0 0 4.5 2.6" />
      <path d="M5.5 11a6.5 6.5 0 0 0 10.4 5.2M18.5 11a6.5 6.5 0 0 1-.5 2.4M12 17.5V21M4 4l16 16" />
    </>
  ),
  hold: (
    <>
      <path d="M9 6v12M15 6v12" />
    </>
  ),
  hangup: <path d="M3.2 13.6c4.9-4.8 12.7-4.8 17.6 0l-1.9 2.7-3.6-1.3v-2.4a10 10 0 0 0-6.6 0V15l-3.6 1.3-1.9-2.7Z" fill="currentColor" />,
  speaker: (
    <>
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4v-5Z" />
      <path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" />
    </>
  ),
  sound: (
    <>
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4v-5Z" />
      <path d="M15.5 9a4.5 4.5 0 0 1 0 6" />
    </>
  ),
  assistant: (
    <>
      <path d="M4 12h2.5M8.5 8v8M12 5v14M15.5 8.5v7M20 12h-2" />
    </>
  ),
  human: (
    <>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" />
    </>
  ),
  missed: (
    <>
      <path d="M4 7l5.5 5.5L14 8l6 6" />
      <path d="M15.5 14H20V9.5" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7h15M10 4h4M6.5 7l.9 12a1.6 1.6 0 0 0 1.6 1.5h6a1.6 1.6 0 0 0 1.6-1.5l.9-12" />
    </>
  ),
  offline: (
    <>
      <path d="M2.5 8.8a14 14 0 0 1 5-2.7M21.5 8.8A14 14 0 0 0 12 5M5.5 12.2A9.5 9.5 0 0 1 9 10.3M18.5 12.2a9.5 9.5 0 0 0-2.3-1.4M8.6 15.5a5 5 0 0 1 6.8 0" />
      <circle cx="12" cy="19" r="1" fill="currentColor" />
      <path d="M3 3l18 18" />
    </>
  ),
  flag: <path d="M6 21V4M6 4h10l-2 4 2 4H6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  device: (
    <>
      <rect x="7" y="2.5" width="10" height="19" rx="2.2" />
      <path d="M11 18.5h2" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" />
      <path d="M5 19.5h14" />
    </>
  ),
  signOut: (
    <>
      <path d="M14 4.5h3.5a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H14" />
      <path d="M10 8l-4 4 4 4M6 12h9" />
    </>
  ),
  backspace: (
    <>
      <path d="M8.5 5.5H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8.5L3 12l5.5-6.5Z" />
      <path d="m11 9.5 5 5M16 9.5l-5 5" />
    </>
  ),
  line: (
    <>
      <path d="M3 12h4l2-5 3 10 2.5-7 1.5 2H21" />
    </>
  ),
  calendar: (
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
  contact: (
    <>
      <circle cx="10" cy="8.5" r="3.5" />
      <path d="M3.5 20c.7-3.4 3.3-5.3 6.5-5.3 1.4 0 2.7.4 3.7 1.1M15 18l2 2 4-4.5" />
    </>
  ),
  contactAdd: (
    <>
      <circle cx="10" cy="8.5" r="3.5" />
      <path d="M3.5 20c.7-3.4 3.3-5.3 6.5-5.3 1.4 0 2.7.4 3.7 1.1M18 14v6M15 17h6" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="m15 15 5 5" />
    </>
  ),
  silent: (
    <>
      <path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6l-4 3v-3H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" />
      <path d="M8.5 11h.01M12 11h.01M15.5 11h.01" strokeWidth={2.5} />
    </>
  ),
  dollar: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M14.8 9.2c-.5-.9-1.6-1.4-2.8-1.4-1.6 0-2.8.9-2.8 2.1 0 2.8 5.8 1.5 5.8 4.3 0 1.2-1.3 2.1-3 2.1-1.3 0-2.4-.5-2.9-1.5M12 6.3v1.5M12 16.6v1.3" />
    </>
  ),
  server: (
    <>
      <rect x="4" y="4.5" width="16" height="6.5" rx="1.8" />
      <rect x="4" y="13" width="16" height="6.5" rx="1.8" />
      <path d="M8 7.75h.01M8 16.25h.01" strokeWidth={2.5} />
    </>
  ),
  bell: (
    <>
      <path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5l1.5-1.5Z" />
      <path d="M10.2 20.5a2 2 0 0 0 3.6 0" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="3.8" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3.5 5 6.2v5.4c0 4.2 2.9 7.6 7 8.9 4.1-1.3 7-4.7 7-8.9V6.2l-7-2.7Z" />
      <path d="m9 12 2.2 2.2L15.5 10" />
    </>
  ),
  voicemailOnly: (
    <>
      <circle cx="6.5" cy="13" r="3" />
      <circle cx="15.5" cy="13" r="3" />
      <path d="M6.5 16h9M18 4l3 3-3 3M21 7h-6" />
    </>
  ),
};

export function Icon({ name, size = 20, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
