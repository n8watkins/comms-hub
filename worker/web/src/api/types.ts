// The owner API's shapes, as the Worker sends them (worker/src/api). Keep in step with worker/README.md.

export type CallFilter = "all" | "missed" | "voicemail" | "assistant" | "human" | "blocked" | "flagged";
export type CallKind = "assistant" | "human" | "voicemail" | "missed" | "blocked";
export type AudioStatus = "ready" | "saving" | "none";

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

export interface LineStatus {
  worker: { versionId: string | null; versionTag: string | null; deployedAt: string | null };
  telnyx: { lastEventAt: string | null; seenRecently: boolean };
  spend: {
    timeZone: string;
    centsPerMinute: number;
    today: SpendView;
    month: SpendView;
    limitReached: "daily_limit" | "monthly_limit" | null;
  } | null;
  ringing: { mode: string | null; quietStart: string | null; quietEnd: string | null; doNotDisturb: boolean | null };
  calling: { configured: boolean };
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
