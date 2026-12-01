// Renders several candidate greetings in the receptionist's current voice and speed, for listening.
// Run with: pass-env run -- node scripts/telnyx-greeting-samples.mjs <output dir> <texts.json>
// texts.json is an array of { "id": "short-id", "label": "Name", "text": "What is said" }.
// Billed by Telnyx per character (a fraction of a cent per sample).

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const BASE = "https://api.telnyx.com/v2";
const key = process.env.TELNYX_API_KEY;
const [outDir, textsPath] = process.argv.slice(2);
if (!key || !outDir || !textsPath) {
  console.error("Usage: pass-env run -- node scripts/telnyx-greeting-samples.mjs <output dir> <texts.json>");
  process.exit(1);
}

const settings = JSON.parse(
  await readFile(fileURLToPath(new URL("../assistant/receptionist.json", import.meta.url)), "utf8"),
);
const voice = settings.voice_settings.voice;
const speed = settings.voice_settings.voice_speed ?? 1.0;
const texts = JSON.parse(await readFile(textsPath, "utf8"));

await mkdir(outDir, { recursive: true });
const manifest = [];
for (const item of texts) {
  if (!/^[a-z0-9-]+$/.test(item.id ?? "") || !item.text) {
    console.error(`Bad entry: ${JSON.stringify(item).slice(0, 120)}`);
    process.exit(1);
  }
  const res = await fetch(`${BASE}/text-to-speech/speech`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      // An entry may name its own "voice" to compare voices; otherwise the receptionist's voice is used.
      voice: item.voice ?? voice,
      text: item.text,
      output_type: "binary_output",
      telnyx: { response_format: "mp3", voice_speed: speed },
    }),
  });
  if (!res.ok) {
    console.error(`${item.id}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    process.exit(1);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  await writeFile(join(outDir, `${item.id}.mp3`), bytes);
  manifest.push({ ...item, file: `${item.id}.mp3`, bytes: bytes.length });
  console.log(`${item.id}: ${bytes.length} bytes`);
}
await writeFile(join(outDir, "manifest.json"), JSON.stringify({ voice, speed, greetings: manifest }, null, 1));
console.log(`Wrote ${manifest.length} samples to ${outDir} (voice speed ${speed})`);
