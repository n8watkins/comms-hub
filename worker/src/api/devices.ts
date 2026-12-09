// Device tokens for clients that cannot sign in through Cloudflare Access (the Android app).
//
// A token is `chd_` followed by 43 base64url characters (32 random bytes). It is created from a signed-in
// web session only, returned once, and stored only as its SHA-256 hash (migration 0007). A request sends
// it as `Authorization: Bearer chd_...`. Revoking deletes the row, so the token stops working at once.

const TOKEN_PREFIX = "chd_";
const TOKEN_PATTERN = /^chd_[A-Za-z0-9_-]{43}$/;
/** last_used_at is written at most this often per token, so reads do not turn into writes. */
export const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
export const MAX_DEVICES = 20;
export const MAX_NAME_LENGTH = 60;

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface DeviceToken {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface DeviceRow {
  id: string;
  name: string;
  prefix: string;
  created_at: string;
  last_used_at: string | null;
}

const toDevice = (r: DeviceRow): DeviceToken => ({ id: r.id, name: r.name, prefix: r.prefix, createdAt: r.created_at, lastUsedAt: r.last_used_at });

/** A device name as plain, short, single-line text; "" when nothing usable is left. */
export function cleanDeviceName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .trim();
}

export async function listDevices(db: D1Database): Promise<DeviceToken[]> {
  const { results } = await db
    .prepare("SELECT id, name, prefix, created_at, last_used_at FROM device_tokens ORDER BY created_at DESC")
    .all<DeviceRow>();
  return results.map(toDevice);
}

export type CreateResult = { ok: true; device: DeviceToken; token: string } | { ok: false; reason: "too_many" };

export async function createDevice(db: D1Database, name: string, now: Date = new Date()): Promise<CreateResult> {
  const count = await db.prepare("SELECT COUNT(*) AS n FROM device_tokens").first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_DEVICES) return { ok: false, reason: "too_many" };
  const token = `${TOKEN_PREFIX}${base64Url(crypto.getRandomValues(new Uint8Array(32)))}`;
  const id = base64Url(crypto.getRandomValues(new Uint8Array(9)));
  const prefix = token.slice(0, TOKEN_PREFIX.length + 6);
  const createdAt = now.toISOString();
  await db
    .prepare("INSERT INTO device_tokens (id, name, token_hash, prefix, created_at) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(id, name, await sha256Hex(token), prefix, createdAt)
    .run();
  return { ok: true, token, device: { id, name, prefix, createdAt, lastUsedAt: null } };
}

/** Deletes a device token. True when it existed. */
export async function revokeDevice(db: D1Database, id: string): Promise<boolean> {
  const result = await db.prepare("DELETE FROM device_tokens WHERE id = ?1").bind(id).run();
  return result.meta.changes === 1;
}

/** The bearer token of a request when it has the device token shape, else null. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  const token = match?.[1] ?? "";
  return TOKEN_PATTERN.test(token) ? token : null;
}

/**
 * Looks a token up by its hash. The hash of 32 random bytes cannot be found by timing the lookup, so a
 * plain indexed equality is safe here. Refreshes last_used_at when it is older than TOUCH_INTERVAL_MS.
 */
export async function findDevice(db: D1Database, token: string, now: Date = new Date()): Promise<DeviceToken | null> {
  const row = await db
    .prepare("SELECT id, name, prefix, created_at, last_used_at FROM device_tokens WHERE token_hash = ?1")
    .bind(await sha256Hex(token))
    .first<DeviceRow>();
  if (!row) return null;
  const last = row.last_used_at ? Date.parse(row.last_used_at) : NaN;
  if (Number.isNaN(last) || now.getTime() - last >= TOUCH_INTERVAL_MS) {
    row.last_used_at = now.toISOString();
    await db.prepare("UPDATE device_tokens SET last_used_at = ?2 WHERE id = ?1").bind(row.id, row.last_used_at).run();
  }
  return toDevice(row);
}
