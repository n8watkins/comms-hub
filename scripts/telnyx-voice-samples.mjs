// Lists Telnyx-hosted English voices, or renders the receptionist greeting in chosen voices.
// List:   pass-env run -- node scripts/telnyx-voice-samples.mjs list
// Render: pass-env run -- node scripts/telnyx-voice-samples.mjs make <output dir> <voice id> [<voice id> ...]
// Rendering is billed by Telnyx per character (a fraction of a cent per sample).

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const BASE = "https://api.telnyx.com/v2";
const key = process.env.TELNYX_API_KEY;
const [mode, outDir, ...voiceIds] = process.argv.slice(2);
if (!key || !["list", "make"].includes(mode) || (mode === "make" && (!outDir || voiceIds.length === 0))) {
  console.error("Usage: list | make <output dir> <voice id>...");
  process.exit(1);
}
const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };

const res = await fetch(`${BASE}/text-to-speech/voices?provider=telnyx`, { headers });
const all = (await res.json()).voices ?? [];
const english = all.filter((v) => /^en(-US)?$/i.test(v.language ?? "") && v.hosted !== false);

if (mode === "list") {
  for (const v of english.sort((a, b) => `${a.model_id}${a.name}`.localeCompare(`${b.model_id}${b.name}`))) {
    console.log([v.id, v.gender, v.accent ?? "", v.name, v.label ?? ""].join(" | "));
  }
  console.log(`${english.length} English voices`);
  process.exit(0);
}

const settings = JSON.parse(
  await readFile(fileURLToPath(new URL("../assistant/receptionist.json", import.meta.url)), "utf8"),
);
await mkdir(outDir, { recursive: true });
const manifest = [];
for (const id of voiceIds) {
  const voice = all.find((v) => v.id === id);
  if (!voice) {
    console.error(`Unknown voice id: ${id}`);
    process.exit(1);
  }
  const speech = await fetch(`${BASE}/text-to-speech/speech`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      voice: id,
      text: settings.greeting,
      output_type: "binary_output",
      telnyx: { response_format: "mp3", voice_speed: 1.0 },
    }),
  });
  if (!speech.ok) {
    console.error(`${voice.name}: HTTP ${speech.status} ${(await speech.text()).slice(0, 300)}`);
    process.exit(1);
  }
  const bytes = Buffer.from(await speech.arrayBuffer());
  const file = `${id.replace(/[^A-Za-z0-9.-]/g, "_")}.mp3`;
  await writeFile(join(outDir, file), bytes);
  manifest.push({ id, name: voice.name, gender: voice.gender, accent: voice.accent ?? "", label: voice.label ?? "", model: voice.model_id, file, bytes: bytes.length });
  console.log(`${voice.name}: ${bytes.length} bytes`);
}
await writeFile(join(outDir, "manifest.json"), JSON.stringify({ greeting: settings.greeting, voices: manifest }, null, 1));
console.log(`Wrote ${manifest.length} samples and manifest.json to ${outDir}`);
