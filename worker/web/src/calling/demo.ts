// The preview build's calling: everything looks and behaves like the real thing, but nothing is dialed
// and no audio leaves the page. It exists so the owner can try the screens on his phone.

import { EngineBase } from "./base";
import type { ActiveCall, CallingEngine } from "./types";

export class DemoEngine extends EngineBase implements CallingEngine {
  private timers: number[] = [];

  constructor() {
    super({ simulated: true, mic: "granted", inputs: [{ id: "demo-mic", label: "Built-in microphone" }], outputs: [{ id: "demo-speaker", label: "Built-in speaker" }] });
  }

  start(): Promise<void> {
    // The `nocalling` start state shows the app as it looks before calling is set up.
    const demo = (window as unknown as { __HUB_START?: { demo?: string } }).__HUB_START?.demo;
    this.update(demo === "nocalling" ? { line: "not_configured", message: null, simulated: false } : { line: "ready", message: null });
    return Promise.resolve();
  }

  stop(): void {
    this.clear();
    this.dispose();
  }

  private clear(): void {
    for (const t of this.timers) window.clearTimeout(t);
    this.timers = [];
  }

  private later(ms: number, fn: () => void): void {
    this.timers.push(window.setTimeout(fn, ms));
  }

  private set(patch: Partial<ActiveCall>): void {
    const call = this.snapshot.call;
    if (call) this.update({ call: { ...call, ...patch } });
  }

  dial(number: string): Promise<void> {
    if (this.snapshot.call) return Promise.resolve();
    this.update({ call: { key: `demo-${Date.now()}`, direction: "outbound", remote: number, remoteName: null, phase: "dialing", muted: false, connectedAt: null, endedReason: null } });
    this.later(900, () => this.set({ phase: "ringing_out" }));
    this.later(3200, () => this.set({ phase: "active", connectedAt: Date.now() }));
    return Promise.resolve();
  }

  /** Shows an incoming call, as if the line rang this browser. */
  simulateIncoming(remote: string, remoteName: string | null): void {
    if (this.snapshot.call) return;
    this.update({ call: { key: `demo-in-${Date.now()}`, direction: "inbound", remote, remoteName, phase: "ringing_in", muted: false, connectedAt: null, endedReason: null } });
    this.ringtone.start();
  }

  answer(): Promise<void> {
    this.ringtone.stop();
    this.set({ phase: "active", connectedAt: Date.now() });
    return Promise.resolve();
  }

  decline(): void {
    this.end("Declined");
  }

  hangup(): void {
    this.end("Call ended");
  }

  private end(reason: string): void {
    this.clear();
    if (!this.snapshot.call) return;
    const key = this.snapshot.call.key;
    this.set({ phase: "ended", endedReason: reason });
    this.callEnded();
    this.later(1800, () => {
      if (this.snapshot.call?.key === key) this.update({ call: null });
    });
  }

  toggleMute(): void {
    const call = this.snapshot.call;
    if (call) this.set({ muted: !call.muted });
  }

  toggleHold(): Promise<void> {
    const phase = this.snapshot.call?.phase;
    if (phase === "active") this.set({ phase: "held" });
    else if (phase === "held") this.set({ phase: "active" });
    return Promise.resolve();
  }

  dtmf(): void {
    // Nothing to send in the preview.
  }

  setMic(id: string): Promise<void> {
    this.update({ micId: id || null });
    return Promise.resolve();
  }

  setSpeaker(id: string): Promise<void> {
    this.update({ speakerId: id || null });
    return Promise.resolve();
  }

  override refreshDevices(): Promise<void> {
    return Promise.resolve();
  }
}
