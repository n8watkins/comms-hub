// Sound for calling: the audio unlock that browsers require, and a ringtone drawn with Web Audio (no
// file to load). Browsers refuse to start sound until the person has clicked, tapped or pressed a key on
// the page; the first such gesture unlocks it here for the rest of the visit.

let context: AudioContext | null = null;
let unlocked = false;
const listeners = new Set<() => void>();

function audioContext(): AudioContext | null {
  if (context) return context;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  context = new Ctor();
  return context;
}

export function isAudioUnlocked(): boolean {
  return unlocked;
}

export function onAudioUnlock(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function unlock(): void {
  const ctx = audioContext();
  if (!ctx) return;
  void ctx.resume().then(() => {
    if (unlocked || ctx.state !== "running") return;
    unlocked = true;
    for (const l of listeners) l();
    window.removeEventListener("pointerdown", unlock, true);
    window.removeEventListener("keydown", unlock, true);
  });
}

/** Starts listening for the first gesture. Safe to call more than once. */
export function watchForAudioUnlock(): void {
  window.addEventListener("pointerdown", unlock, true);
  window.addEventListener("keydown", unlock, true);
}

/** A North American ring: 440 Hz and 480 Hz together, two seconds on, four off. */
export class Ringtone {
  private timer: number | null = null;
  private nodes: AudioNode[] = [];

  start(): void {
    if (this.timer !== null || !unlocked) return;
    const ring = () => this.burst();
    ring();
    this.timer = window.setInterval(ring, 6000);
  }

  stop(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    for (const n of this.nodes) {
      try {
        if (n instanceof OscillatorNode) n.stop();
        n.disconnect();
      } catch {
        // Already stopped.
      }
    }
    this.nodes = [];
  }

  private burst(): void {
    const ctx = audioContext();
    if (!ctx) return;
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.12, t + 0.03);
    gain.gain.setValueAtTime(0.12, t + 1.95);
    gain.gain.linearRampToValueAtTime(0, t + 2);
    gain.connect(ctx.destination);
    const oscs = [440, 480].map((f) => {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      o.connect(gain);
      o.start(t);
      o.stop(t + 2.05);
      return o;
    });
    this.nodes = [...oscs, gain];
  }
}
