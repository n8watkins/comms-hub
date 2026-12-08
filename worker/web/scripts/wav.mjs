// A small, quiet, voice-like WAV (8-bit mono, 4 kHz) for fake voicemails. Not speech: a few soft tones
// with a syllable rhythm, so the player has something real to play and seek through.

/** @param {number} seconds @param {number} seed */
export function fakeVoiceWav(seconds, seed = 1) {
  const rate = 4000;
  const n = Math.max(1, Math.round(seconds * rate));
  const buf = Buffer.alloc(44 + n);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n, 40);
  const base = 150 + (seed % 5) * 18;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    // Syllables about four times a second, with pauses every couple of seconds.
    const syllable = Math.max(0, Math.sin(2 * Math.PI * (3.7 + (seed % 3) * 0.3) * t));
    const phrase = (t + seed) % 2.6 < 2.1 ? 1 : 0;
    const fade = Math.min(1, t * 4, (seconds - t) * 4);
    const pitch = base * (1 + 0.08 * Math.sin(2 * Math.PI * 0.7 * t));
    const v =
      Math.sin(2 * Math.PI * pitch * t) * 0.6 + Math.sin(2 * Math.PI * pitch * 2 * t) * 0.25 + Math.sin(2 * Math.PI * pitch * 3 * t) * 0.15;
    const sample = v * syllable * phrase * fade * 0.35;
    buf.writeUInt8(Math.max(0, Math.min(255, Math.round(128 + sample * 127))), 44 + i);
  }
  return buf;
}
