// GET and PUT /api/settings/ringing: the owner's ringing hours (ringhours.ts), read and saved by the app.
// Both answers carry the stored value plus `ringsNow` and a plain `reason`, so the app can say what a call
// would do this minute.

import { readRingConfig } from "../ring";
import { readRingHours, parseRingHours, ringHoursView, writeRingHours } from "../ringhours";
import { apiError, json, methodNotAllowed, readJsonObject } from "./http";

type Log = (event: string, data?: Record<string, unknown>) => void;

export async function handleSettings(request: Request, env: Env, log: Log, parts: string[]): Promise<Response> {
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
