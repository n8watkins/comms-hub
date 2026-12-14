// Calling in the browser with the official Telnyx WebRTC SDK (@telnyx/webrtc 2.28.2, MIT).
//
// The app never holds a SIP password. It asks the Worker for a login token (POST /api/calling/token),
// which Telnyx mints from the telephony credential and which lasts 24 hours, and passes it to the SDK as
// `login_token`. The token is renewed before it runs out: through `updateToken` when the SDK has it
// (Telnyx's docs describe it; version 2.28.2 does not ship it), otherwise by reconnecting with a fresh
// token while no call is in progress.
//
// While the app is open the SDK stays registered, so a call the Worker rings to this credential (the
// human-first routing's app step) arrives here as an inbound call.

import type { Call, INotification, TelnyxRTC } from "@telnyx/webrtc";
import type { Api } from "../api/client";
import { ApiError } from "../api/types";
import { EngineBase } from "./base";
import type { ActiveCall, CallPhase, CallingEngine } from "./types";

/** Renew this long before the token's own expiry. */
const RENEW_BEFORE_MS = 30 * 60 * 1000;
const MIN_RENEW_MS = 60 * 1000;
/** After a failed start, try again after this long (doubling, at most 5 minutes). */
const RETRY_MS = 10_000;
const ENDED_LINGER_MS = 1800;

type TokenUpdater = { updateToken: (token: string) => Promise<void> | void };

/** Telnyx documents `updateToken`; 2.28.2 does not have it, so it is used only when present. */
function canUpdateToken(client: unknown): client is TokenUpdater {
  return typeof (client as Partial<TokenUpdater> | null)?.updateToken === "function";
}

const isInbound = (call: Call): boolean => String(call.direction) === "inbound";

function phaseOf(call: Call): CallPhase | null {
  const state = String(call.state);
  const inbound = isInbound(call);
  switch (state) {
    case "new":
    case "requesting":
    case "trying":
    case "recovering":
      return inbound ? "ringing_in" : "dialing";
    case "ringing":
    case "early":
    case "answering":
      return inbound ? (state === "answering" ? "active" : "ringing_in") : "ringing_out";
    case "active":
      return "active";
    case "held":
      return "held";
    case "hangup":
    case "destroy":
    case "purge":
      return "ended";
    default:
      return null;
  }
}

function endedWords(call: Call): string {
  const cause = String(call.cause ?? "").toUpperCase();
  if (cause === "USER_BUSY") return "Busy";
  if (cause === "NO_ANSWER" || cause === "ORIGINATOR_CANCEL") return "No answer";
  if (cause === "CALL_REJECTED") return "Declined";
  if (cause === "UNALLOCATED_NUMBER" || cause === "INVALID_NUMBER_FORMAT") return "Number not in service";
  return "Call ended";
}

export class TelnyxEngine extends EngineBase implements CallingEngine {
  private client: TelnyxRTC | null = null;
  private current: Call | null = null;
  private remoteAudio: HTMLAudioElement | null = null;
  private renewTimer: number | null = null;
  private retryTimer: number | null = null;
  private retryDelay = RETRY_MS;
  private renewWhenIdle = false;
  private stopped = false;
  private readonly onOnline = () => void this.start();
  private readonly onOffline = () => this.update({ line: "offline", message: "You are offline. Calls will reach the Hub again when you are back online." });

  constructor(private readonly api: Api) {
    super();
    window.addEventListener("online", this.onOnline);
    window.addEventListener("offline", this.onOffline);
  }

  async start(): Promise<void> {
    this.stopped = false;
    if (this.client || this.snapshot.line === "connecting" || this.snapshot.line === "not_configured") return;
    if (!navigator.onLine) {
      this.onOffline();
      return;
    }
    this.update({ line: "connecting", message: null });
    try {
      const { token, expiresAt } = await this.api.callingToken();
      const { TelnyxRTC } = await import("@telnyx/webrtc");
      if (this.stopped) return;
      const client = new TelnyxRTC({ login_token: token });
      client.remoteElement = this.audioElement();
      client.on("telnyx.ready", () => {
        this.retryDelay = RETRY_MS;
        this.update({ line: "ready", message: null });
      });
      client.on("telnyx.error", () => {
        this.update({ line: "error", message: "The calling service reported a problem. Retrying." });
        this.teardown();
        this.scheduleRetry();
      });
      client.on("telnyx.socket.close", () => {
        if (!this.stopped && this.snapshot.line === "ready") this.update({ line: "connecting", message: "Reconnecting to the calling service." });
      });
      client.on("telnyx.notification", (n: INotification) => this.onNotification(n));
      client.on("telnyx.warning", (w: { code?: number; warning?: { code?: number } }) => {
        if ((w.code ?? w.warning?.code) === 34001) void this.renew();
      });
      this.client = client;
      await client.connect();
      this.scheduleRenew(expiresAt);
      void this.refreshDevices();
    } catch (error) {
      this.teardown();
      if (error instanceof ApiError && error.code === "calling_not_configured") {
        this.update({ line: "not_configured", message: null });
        return;
      }
      if (error instanceof ApiError && error.signedOut) {
        this.update({ line: "error", message: "Sign in again to make and take calls." });
        return;
      }
      this.update({ line: "error", message: "Could not connect to the calling service. Retrying." });
      this.scheduleRetry();
    }
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    this.teardown();
    window.removeEventListener("online", this.onOnline);
    window.removeEventListener("offline", this.onOffline);
    this.dispose();
  }

  private audioElement(): HTMLAudioElement {
    if (!this.remoteAudio) {
      const el = document.createElement("audio");
      el.autoplay = true;
      el.id = "hub-remote-audio";
      el.hidden = true;
      document.body.appendChild(el);
      this.remoteAudio = el;
    }
    return this.remoteAudio;
  }

  private teardown(): void {
    const client = this.client;
    this.client = null;
    if (client) void client.disconnect().catch(() => undefined);
  }

  private clearTimers(): void {
    if (this.renewTimer !== null) window.clearTimeout(this.renewTimer);
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.renewTimer = null;
    this.retryTimer = null;
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer !== null) return;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      this.update({ line: "idle" });
      void this.start();
    }, this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, 5 * 60 * 1000);
  }

  private scheduleRenew(expiresAt: string): void {
    if (this.renewTimer !== null) window.clearTimeout(this.renewTimer);
    const wait = Math.max(MIN_RENEW_MS, Date.parse(expiresAt) - Date.now() - RENEW_BEFORE_MS);
    this.renewTimer = window.setTimeout(() => void this.renew(), Number.isFinite(wait) ? wait : MIN_RENEW_MS);
  }

  /** Gets a fresh token. With a call in progress it waits for the call to end. */
  private async renew(): Promise<void> {
    if (this.current) {
      this.renewWhenIdle = true;
      return;
    }
    this.renewWhenIdle = false;
    const client = this.client;
    if (canUpdateToken(client)) {
      try {
        const { token, expiresAt } = await this.api.callingToken();
        await client.updateToken(token);
        this.scheduleRenew(expiresAt);
        return;
      } catch {
        // Fall back to a reconnect below.
      }
    }
    this.teardown();
    this.update({ line: "idle" });
    await this.start();
  }

  private toActive(call: Call, phase: CallPhase): ActiveCall {
    const prev = this.snapshot.call;
    const same = prev?.key === call.id;
    const inbound = isInbound(call);
    const remote = inbound ? String(call.options.remoteCallerNumber ?? "") : String(call.options.destinationNumber ?? "");
    const name = inbound ? String(call.options.remoteCallerName ?? "") : "";
    return {
      key: call.id,
      direction: inbound ? "inbound" : "outbound",
      remote: remote || (same ? (prev?.remote ?? "") : ""),
      remoteName: name !== "" && name !== remote ? name : same ? (prev?.remoteName ?? null) : null,
      phase,
      muted: call.isAudioMuted,
      connectedAt: phase === "active" || phase === "held" ? (same && prev?.connectedAt ? prev.connectedAt : Date.now()) : null,
      endedReason: phase === "ended" ? endedWords(call) : null,
    };
  }

  private onNotification(n: INotification): void {
    if (n.type !== "callUpdate" || !n.call) return;
    const call = n.call;
    const phase = phaseOf(call);
    if (!phase) return;
    // One call at a time: a second inbound call while one is going gets "busy".
    if (this.current && this.current.id !== call.id) {
      if (phase === "ringing_in") void call.hangup().catch(() => undefined);
      return;
    }
    if (phase === "ended") {
      if (!this.current) return;
      this.current = null;
      this.update({ call: this.toActive(call, "ended") });
      this.callEnded();
      window.setTimeout(() => {
        if (this.snapshot.call?.key === call.id && this.snapshot.call.phase === "ended") this.update({ call: null });
      }, ENDED_LINGER_MS);
      if (this.renewWhenIdle) void this.renew();
      return;
    }
    this.current = call;
    if (phase === "ringing_in") this.ringtone.start();
    else this.ringtone.stop();
    this.update({ call: this.toActive(call, phase) });
  }

  async dial(number: string, opts: { line?: string | null } = {}): Promise<void> {
    if (!this.client || this.snapshot.line !== "ready" || this.current) return;
    const call = this.client.newCall({
      destinationNumber: number,
      audio: true,
      // The line the call goes out on; the Worker reads it from the parked leg (worker/src/outbound.ts, lineHeader).
      ...(opts.line ? { customHeaders: [{ name: "X-Hub-Line", value: opts.line }] } : {}),
      ...(this.snapshot.micId ? { micId: this.snapshot.micId } : {}),
      ...(this.snapshot.speakerId ? { speakerId: this.snapshot.speakerId } : {}),
    });
    this.current = call;
    this.update({ call: { key: call.id, direction: "outbound", remote: number, remoteName: null, phase: "dialing", muted: false, connectedAt: null, endedReason: null } });
    await Promise.resolve();
  }

  async answer(): Promise<void> {
    const call = this.current;
    if (!call || this.snapshot.call?.phase !== "ringing_in") return;
    this.ringtone.stop();
    await call.answer({
      audio: true,
      video: false,
      ...(this.snapshot.micId ? { micId: this.snapshot.micId } : {}),
      ...(this.snapshot.speakerId ? { speakerId: this.snapshot.speakerId } : {}),
    });
    void this.refreshDevices();
  }

  decline(): void {
    this.ringtone.stop();
    void this.current?.hangup().catch(() => undefined);
  }

  hangup(): void {
    void this.current?.hangup().catch(() => undefined);
  }

  toggleMute(): void {
    const call = this.current;
    if (!call) return;
    if (call.isAudioMuted) call.unmuteAudio();
    else call.muteAudio();
    if (this.snapshot.call) this.update({ call: { ...this.snapshot.call, muted: call.isAudioMuted } });
  }

  async toggleHold(): Promise<void> {
    const call = this.current;
    const phase = this.snapshot.call?.phase;
    if (!call || (phase !== "active" && phase !== "held")) return;
    if (phase === "held") await call.unhold();
    else await call.hold();
  }

  dtmf(digit: string): void {
    if (/^[0-9*#]$/.test(digit)) this.current?.dtmf(digit);
  }

  async setMic(id: string): Promise<void> {
    this.update({ micId: id || null });
    this.savePrefs();
    if (this.current && id) await this.current.setAudioInDevice(id);
  }

  async setSpeaker(id: string): Promise<void> {
    this.update({ speakerId: id || null });
    this.savePrefs();
    // setSinkId is missing in some browsers (Safari); there the system speaker is used.
    const el = this.remoteAudio;
    if (el && "setSinkId" in el) await el.setSinkId(id || "default");
  }
}
