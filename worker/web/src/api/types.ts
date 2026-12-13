// The owner API's shapes, as the Worker sends them (worker/src/api). Keep in step with worker/README.md.

export type CallFilter = "all" | "missed" | "voicemail" | "assistant" | "human" | "blocked" | "flagged";
/** `outgoing`: a call the owner placed (from the app or the keypad); every other kind is incoming. */
export type CallKind = "assistant" | "human" | "voicemail" | "missed" | "blocked" | "outgoing";
export type AudioStatus = "ready" | "saving" | "none";

/**
 * The phone line a call, meeting or text belongs to (worker/src/lines.ts, apiLine). `icon` holds the addresses of
 * the line's icon tile at 1x, 2x and 3x on the Worker, or null when the line has none: the name is shown instead.
 */
export interface ApiLine {
  id: string;
  name: string;
  numberLast4: string | null;
  icon: { x1: string; x2: string; x3: string } | null;
}

/** One line as GET /api/lines lists it. */
export interface LineSummary extends ApiLine {
  isDefault: boolean;
  position: number;
  /** The colors the name is drawn in when there is no icon. */
  chip: { bg: string; fg: string };
  /** What is set on the server for this line; the values themselves stay there. */
  configured: { number: boolean; assistant: boolean; bookingCalendar: boolean; summaryEmail: boolean };
  texting: boolean;
}

export interface RingSchedule {
  id: string;
  name: string;
  enabled: boolean;
  /** 1 = Monday ... 7 = Sunday. */
  days: number[];
  /** Minutes after midnight, Pacific. */
  start: number;
  end: number;
}

export interface MeetingView {
  minutes: number;
  bufferMinutes: number;
  /** Minutes after midnight. */
  callWindow: [number, number];
  inPersonWindow: [number, number];
  /** 1 = Monday ... 7 = Sunday. */
  days: number[];
}

/** GET /api/lines/:id/settings: the line's own settings (null = "Same as all lines") and what applies. */
export interface LineSettings {
  line: LineSummary;
  ringing: {
    takeAll: boolean | null;
    schedules: RingSchedule[] | null;
    effective: { takeAll: boolean; schedules: RingSchedule[]; ringsNow: boolean; message: string };
  };
  meetings: { own: Partial<MeetingView> | null; shared: MeetingView; effective: MeetingView };
  updatedAt: string | null;
}

export interface FlagItem {
  code: string;
  label: string;
}

export interface CallListItem {
  id: string;
  from: string | null;
  callerIdName: string | null;
  name: string | null;
  organization: string | null;
  callerType: string | null;
  callerTypeLabel: string | null;
  gist: string | null;
  startedAt: string;
  durationSecs: number | null;
  route: "assistant" | "voicemail" | "blocked" | "human" | null;
  kind: CallKind;
  fallbackReason: string | null;
  flags: FlagItem[];
  isSpam: boolean;
  audio: AudioStatus;
  recordingSecs: number | null;
  // -- Fields from the contacts, bookings and seen state (migrations 0005 to 0010). Optional: a Worker
  //    from before them does not send them, and the app then shows nothing for them.
  /** The caller's Google contact, matched by number (contacts_cache). */
  contact?: ContactInfo | null;
  /** The meeting the assistant proposed or held on this call (bookings). */
  booking?: Booking | null;
  /** False until the owner opens the call. Missing means "seen", so an older Worker shows no unread marks. */
  seen?: boolean;
  /**
   * The carrier's STIR/SHAKEN verdict on the caller's number (calls.caller_attestation, migration 0008):
   * "A", "B" or "C", or null when the carrier sent nothing. Missing on a Worker that does not send it.
   */
  callerAttestation?: string | null;
  callerAttestationValidated?: boolean | null;
  /** The text of the voicemail message (voicemail_transcript); null until it is made. */
  voicemailTranscript?: string | null;
  /**
   * For a call the owner placed (kind `outgoing`), the client swaps `from` and `to` on arrival
   * (otherPartyAsFrom in client.ts), so `from` is always the other person. Missing on an older Worker.
   */
  to?: string | null;
  direction?: "incoming" | "outgoing";
  /** How an outgoing call ended (worker/src/outbound.ts, Outcome), or null. */
  outgoingResult?: string | null;
  /** The line the call came in on, or was placed from (migration 0024). Missing on an older Worker. */
  line?: ApiLine;
}

/** A Google contact as the app shows it. The email address stays on the server. */
export interface ContactInfo {
  name: string;
  organization: string | null;
  /** In the owner's personal contact label, not a business contact. */
  personal: boolean;
}

/**
 * A "Save contact" (the caller is not in the contacts and gave a name) or "Add this email" suggestion
 * for one call (contact_suggestions).
 */
export interface ContactSuggestion {
  kind: "new" | "email";
  name: string;
  organization: string | null;
  /** True when the caller gave an email address on the call; the address itself stays on the server. */
  hasEmail: boolean;
  status: "open" | "done";
}

export type BookingStatus = "pending" | "confirmed" | "declined" | "expired" | "interview";

/** A meeting the assistant proposed: a tentative hold on the calendar until the owner decides. */
export interface Booking {
  id: string;
  status: BookingStatus;
  kind: "call" | "in_person" | "interview";
  startsAt: string | null;
  endsAt: string | null;
  guestName: string;
  /** True when an invitation can go out (an address from the contacts or given on the call). */
  hasGuestEmail: boolean;
  emailIsNew: boolean;
  reason: string;
  /** The hold is released at this time unless the owner decides. */
  expiresAt: string | null;
  /** The call it came from, when known. */
  callId: string | null;
  callerNumber: string | null;
  /** The line of the call it came from. Missing on an older Worker. */
  line?: ApiLine;
}

export interface GoogleStatus {
  /** The Worker holds a Google refresh token. */
  connected: boolean;
  contacts: { count: number; refreshedAt: string | null } | null;
  calendar: { name: string } | null;
  meetings: {
    timeZone: string;
    /** 1 = Monday ... 7 = Sunday. */
    days: number[];
    callWindow: [string, string];
    inPersonWindow: [string, string];
    holdExpiryHours: number;
  } | null;
}

export interface CallDetail extends CallListItem {
  to: string | null;
  answeredAt: string | null;
  screening: "flagged" | "clear" | null;
  endedBy: "message_taken" | "assistant_ended_early" | "caller_hung_up" | "timed_out" | null;
  summary: {
    gist: string;
    nextStep: string;
    facts: Array<{ label: string; value: string }>;
    missing: string[];
    blockFirst: boolean;
  } | null;
  transcript: Array<{ role: "assistant" | "caller" | "other"; text: string; at: string | null }>;
  blocked: boolean;
  /** The contact suggestion for this call, if any. Missing on an older Worker. */
  contactSuggestion?: ContactSuggestion | null;
}

export interface CallPage {
  calls: CallListItem[];
  nextCursor: string | null;
}

export interface BlockedNumber {
  number: string;
  note: string | null;
  createdAt: string;
  lastCallAt: string | null;
  calls: number;
}

export interface SpendView {
  period: string;
  calls: number;
  minutes: number;
  cents: number;
  limitCents: number;
  over: boolean;
}

export interface LineSpendView {
  calls: number;
  minutes: number;
  cents: number;
}

export interface LineStatus {
  worker: { versionId: string | null; versionTag: string | null; deployedAt: string | null };
  telnyx: { lastEventAt: string | null; seenRecently: boolean };
  spend: {
    timeZone: string;
    centsPerMinute: number;
    today: SpendView;
    month: SpendView;
    limitReached: "daily_limit" | "monthly_limit" | null;
    /** What each line spent (the limit is one total). Missing on an older Worker. */
    byLine?: Array<{ line: { id: string; name: string }; today: LineSpendView; month: LineSpendView }>;
  } | null;
  ringing: { mode: string | null; quietStart: string | null; quietEnd: string | null; doNotDisturb: boolean | null; ownHours?: boolean };
  calling: { configured: boolean };
  /** Google contacts and calendar. Missing on an older Worker that does not report it. */
  google?: GoogleStatus;
}

export interface Session {
  signedInAs: { kind: "access"; email: string } | { kind: "device"; id: string; name: string };
  assistantName: string;
  calling: { configured: boolean };
}

export interface Device {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  current: boolean;
}

/** The newest Android app build (GET /api/app/latest). */
export interface AppBuild {
  versionCode: number;
  versionName: string;
  sizeBytes: number;
  sha256: string;
  notes: string;
  publishedAt: string;
}

/** How long the server keeps recordings, and transcripts and summaries (worker/src/retention.ts). */
export type RetentionPeriod = "30d" | "90d" | "6m" | "1y" | "2y" | "forever";

/** GET /api/settings/retention. `chosen` is false until the owner saves; nothing he can see is deleted until then. */
export interface Retention {
  recordings: RetentionPeriod;
  transcripts: RetentionPeriod;
  chosen: boolean;
  updatedAt: string | null;
  recommended: { recordings: RetentionPeriod; transcripts: RetentionPeriod };
  choices: { id: RetentionPeriod; label: string }[];
  logDays: number;
}

/** GET /api/settings/retention/preview: what a choice would delete, counted by the cleanup's own rules. */
export interface RetentionPreview {
  recordings: { period: RetentionPeriod; cutoff: string | null; count: number; bytes: number };
  transcripts: { period: RetentionPeriod; cutoff: string | null; count: number };
}

/** GET /api/storage. Sizes in bytes. */
export interface StorageUse {
  database: { bytes: number | null; backupLimitBytes: number; percentOfBackupLimit: number | null; attention: boolean };
  calls: { count: number; oldest: string | null };
  recordings: { count: number; bytes: number; oldest: string | null };
  transcripts: { count: number; oldest: string | null };
  measuredAt: string;
}

export interface CallingToken {
  token: string;
  expiresAt: string;
}

/** An API failure: the HTTP status and the Worker's error code ("network" and "signed_out" are the client's own). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }

  get signedOut(): boolean {
    return this.status === 401 || this.code === "signed_out";
  }
}
