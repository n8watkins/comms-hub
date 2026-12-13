// What the rest of the app knows about calling. The engine behind it is the Telnyx WebRTC SDK in the
// real app (telnyx.ts) and a simulation in the preview build (demo.ts).

export type LineState =
  /** Not started yet. */
  | "idle"
  /** The server has no WebRTC credential configured. */
  | "not_configured"
  | "connecting"
  | "ready"
  /** The browser is offline; calling resumes when it is back. */
  | "offline"
  | "error";

export type CallPhase = "ringing_in" | "dialing" | "ringing_out" | "active" | "held" | "ended";

export interface ActiveCall {
  key: string;
  direction: "inbound" | "outbound";
  /** E.164 or whatever the network sent. */
  remote: string;
  remoteName: string | null;
  phase: CallPhase;
  muted: boolean;
  /** When the call was answered, for the timer. */
  connectedAt: number | null;
  endedReason: string | null;
}

export interface AudioDevice {
  id: string;
  label: string;
}

export type MicPermission = "unknown" | "prompt" | "granted" | "denied";

export interface CallingSnapshot {
  line: LineState;
  /** A plain sentence for the error and offline states. */
  message: string | null;
  call: ActiveCall | null;
  /** Browsers only play sound after the person has interacted with the page. */
  audioUnlocked: boolean;
  mic: MicPermission;
  inputs: AudioDevice[];
  outputs: AudioDevice[];
  micId: string | null;
  speakerId: string | null;
  /** Whether this browser can send call audio to a chosen speaker (setSinkId). */
  canPickSpeaker: boolean;
  /** Whether hold is offered (the SDK supports it; it is hidden while dialing). */
  canHold: boolean;
  /** The preview build simulates calls. */
  simulated: boolean;
}

export interface CallingEngine {
  /** Arrow properties, so React's useSyncExternalStore can take them unbound. */
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => CallingSnapshot;
  start(): Promise<void>;
  stop(): void;
  /**
   * Places a call. `line` is the line it goes out on (a line id, sent to the Worker as the X-Hub-Line SIP header);
   * without one the Worker picks it (the line the person last called, else the main line).
   */
  dial(number: string, opts?: { line?: string | null }): Promise<void>;
  answer(): Promise<void>;
  decline(): void;
  hangup(): void;
  toggleMute(): void;
  toggleHold(): Promise<void>;
  dtmf(digit: string): void;
  setMic(id: string): Promise<void>;
  setSpeaker(id: string): Promise<void>;
  refreshDevices(): Promise<void>;
  /** Called after every call ends, so the app can reload the history from the server. */
  onCallEnded(listener: () => void): () => void;
}
