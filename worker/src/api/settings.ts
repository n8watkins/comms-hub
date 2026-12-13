// The owner's settings, read and saved by the app:
//   GET and PUT /api/settings/ringing     the ringing hours (ringhours.ts). Both answers carry the stored value plus
//                                         `ringsNow` and a plain `reason`, so the app can say what a call would do.
//   GET and PUT /api/settings/retention   how long recordings and transcripts are kept (retention.ts)
//   GET /api/settings/retention/preview   what a choice would remove, counted without removing anything

import { readRingConfig } from "../ring";
import { readRingHours, parseRingHours, ringHoursView, writeRingHours } from "../ringhours";
import { LOG_KEEP_DAYS, PERIODS, PERIOD_LABELS, RECOMMENDED, isPeriod, parseRetention, previewRetention, readRetention, writeRetention, type RetentionSettings } from "../retention";
import { apiError, json, methodNotAllowed, readJsonObject } from "./http";

type Log = (event: string, data?: Record<string, unknown>) => void;

/** The retention answer: the stored choice, the suggestion, and the choices with their words. */
export function retentionView(settings: RetentionSettings): unknown {
  return {
    retention: {
      recordings: settings.recordings,
      transcripts: settings.transcripts,
      chosen: settings.chosen,
      updatedAt: settings.updatedAt,
      recommended: RECOMMENDED,
      choices: PERIODS.map((id) => ({ id, label: PERIOD_LABELS[id] })),
      logDays: LOG_KEEP_DAYS,
    },
  };
}

async function handleRetention(request: Request, db: D1Database, log: Log, rest: string[]): Promise<Response> {
  if (rest.length === 1 && rest[0] === "preview") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const url = new URL(request.url);
    const recordings = url.searchParams.get("recordings");
    const transcripts = url.searchParams.get("transcripts");
    if (!isPeriod(recordings) || !isPeriod(transcripts)) {
      return apiError(400, "bad_settings", `Give recordings and transcripts, each one of: ${PERIODS.join(", ")}.`);
    }
    return json(200, { preview: await previewRetention(db, { recordings, transcripts }) });
  }
  if (rest.length > 0) return apiError(404, "not_found", "There is nothing here.");
  if (request.method === "GET") return json(200, retentionView(await readRetention(db)));
  if (request.method === "PUT") {
    const parsed = parseRetention(await readJsonObject(request));
    if (!parsed.ok) return apiError(400, "bad_settings", `${parsed.message} Nothing was changed.`);
    const stored = await writeRetention(db, parsed.value);
    // The periods are the owner's choice, not personal data; logging them explains a later cleanup.
    log("retention_saved", { recordings: stored.recordings, transcripts: stored.transcripts });
    return json(200, retentionView(stored));
  }
  return methodNotAllowed("GET, PUT");
}

export async function handleSettings(request: Request, env: Env, log: Log, parts: string[]): Promise<Response> {
  if (parts[0] === "retention") return handleRetention(request, env.DB, log, parts.slice(1));
  if (parts.length !== 1 || parts[0] !== "ringing") return apiError(404, "not_found", "There is nothing here.");
  const config = readRingConfig(env, log);
  if (request.method === "GET") {
    return json(200, ringHoursView(config, await readRingHours(env.DB), new Date()));
  }
  if (request.method === "PUT") {
    const parsed = parseRingHours(await readJsonObject(request));
    if (!parsed.ok) return apiError(400, "bad_settings", `${parsed.message} Nothing was changed.`);
    const stored = await writeRingHours(env.DB, parsed.hours);
    return json(200, ringHoursView(config, stored, new Date()));
  }
  return methodNotAllowed("GET, PUT");
}
