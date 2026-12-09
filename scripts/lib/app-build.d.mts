export const KEEP_BUILDS: number;
export const MAX_NOTES_CHARS: number;
export function parseBadging(text: string): { packageName: string; versionCode: number; versionName: string };
export function assertNewer(versionCode: number, newestPublished: number | null): void;
export function planRetention(existing: number[], incoming: number, keep?: number): { keep: number[]; remove: number[] };
export function cleanNotes(text: unknown): string;
export function sqlString(value: unknown): string;
export function buildKey(versionCode: number): string;
export function insertStatement(build: { versionCode: number; versionName: string; sizeBytes: number; sha256: string; notes: string; publishedAt: string }): string;
