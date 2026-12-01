// The parts every calling engine shares: the snapshot store, devices, microphone permission and sound.

import { Ringtone, isAudioUnlocked, onAudioUnlock } from "./sound";
import type { AudioDevice, CallingSnapshot } from "./types";

export const INITIAL: CallingSnapshot = {
  line: "idle",
  message: null,
  call: null,
  audioUnlocked: false,
  mic: "unknown",
  inputs: [],
  outputs: [],
  micId: null,
  speakerId: null,
  canPickSpeaker: typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype,
  canHold: true,
  simulated: false,
};

const PREFS_KEY = "hub.audio";

function readPrefs(): { micId: string | null; speakerId: string | null } {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as { micId?: unknown; speakerId?: unknown };
    return { micId: typeof raw.micId === "string" ? raw.micId : null, speakerId: typeof raw.speakerId === "string" ? raw.speakerId : null };
  } catch {
    return { micId: null, speakerId: null };
  }
}

export abstract class EngineBase {
  protected snapshot: CallingSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly endedListeners = new Set<() => void>();
  protected readonly ringtone = new Ringtone();
  private readonly offUnlock: () => void;

  constructor(overrides: Partial<CallingSnapshot> = {}) {
    this.snapshot = { ...INITIAL, ...readPrefs(), audioUnlocked: isAudioUnlocked(), ...overrides };
    this.offUnlock = onAudioUnlock(() => {
      this.update({ audioUnlocked: true });
      // A call that started ringing before the unlock starts its ringtone now.
      if (this.snapshot.call?.phase === "ringing_in") this.ringtone.start();
    });
    void this.watchMicPermission();
    navigator.mediaDevices?.addEventListener?.("devicechange", () => void this.refreshDevices());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): CallingSnapshot => this.snapshot;

  onCallEnded(listener: () => void): () => void {
    this.endedListeners.add(listener);
    return () => this.endedListeners.delete(listener);
  }

  protected update(patch: Partial<CallingSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const l of this.listeners) l();
  }

  protected callEnded(): void {
    this.ringtone.stop();
    for (const l of this.endedListeners) l();
  }

  protected dispose(): void {
    this.ringtone.stop();
    this.offUnlock();
  }

  private async watchMicPermission(): Promise<void> {
    try {
      const status = await navigator.permissions.query({ name: "microphone" });
      const set = () => this.update({ mic: status.state });
      set();
      status.addEventListener("change", () => {
        set();
        void this.refreshDevices();
      });
    } catch {
      // Not every browser can report it; the browser's own prompt still appears when needed.
    }
  }

  async refreshDevices(): Promise<void> {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const pick = (kind: MediaDeviceKind): AudioDevice[] =>
        all
          .filter((d) => d.kind === kind && d.deviceId !== "")
          .map((d, i) => ({ id: d.deviceId, label: d.label || (kind === "audioinput" ? `Microphone ${i + 1}` : `Speaker ${i + 1}`) }));
      const inputs = pick("audioinput");
      const outputs = pick("audiooutput");
      // Before the microphone is allowed the lists are empty, so a saved choice is kept until they fill.
      const micId = inputs.length === 0 || inputs.some((d) => d.id === this.snapshot.micId) ? this.snapshot.micId : null;
      const speakerId = outputs.length === 0 || outputs.some((d) => d.id === this.snapshot.speakerId) ? this.snapshot.speakerId : null;
      this.update({ inputs, outputs, micId, speakerId });
    } catch {
      // Device lists are a convenience; calls still use the defaults.
    }
  }

  protected savePrefs(): void {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ micId: this.snapshot.micId, speakerId: this.snapshot.speakerId }));
    } catch {
      // Storage blocked: the choice lasts for this visit.
    }
  }
}
