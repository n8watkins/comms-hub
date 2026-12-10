// Loads one nightly backup (daily/<day>.sql.gz from the comms-hub-db-backups bucket) into a NEW, EMPTY local
// D1 database, and checks that every table has the row count the backup says it should.
//
// Run from the worker folder, never with a key:
//   node scripts/restore-backup.mjs <backup.sql.gz> <new-folder-for-the-local-database>
//
// It only ever uses `wrangler d1 execute --local --persist-to <new folder>`: the live database cannot be
// reached by it. It refuses a folder that already exists and is not empty, so a restore never lands on top of
// another local database. Get the file first (the owner's login, read-only):
//   npx wrangler r2 object get comms-hub-db-backups/daily/2026-12-09.sql.gz --remote --file backup.sql.gz
// See worker/README.md, "Nightly database backup", for the whole procedure.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const DATABASE = "comms-hub-calls";
const workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  console.error(message);
  process.exit(1);
}

const [backupPath, targetArg] = process.argv.slice(2);
if (!backupPath || !targetArg || process.argv.length > 4) fail("Usage: node scripts/restore-backup.mjs <backup.sql.gz> <new-folder-for-the-local-database>");
if (!existsSync(backupPath)) fail(`No such file: ${backupPath}`);
const target = path.resolve(targetArg);
if (existsSync(target) && readdirSync(target).length > 0) fail(`${target} is not empty. Give a new folder: a restore never goes on top of another database.`);

let sql;
try {
  sql = gunzipSync(readFileSync(backupPath)).toString("utf8");
} catch {
  fail("That file is not a gzip-compressed backup.");
}
if (!sql.startsWith("-- Comms Hub database backup")) fail("That file does not look like a Comms Hub backup.");

// The backup ends each table with "-- <table>: <n> rows"; those are the counts to check against.
const expected = [...sql.matchAll(/^-- ([A-Za-z0-9_]+): (\d+) rows$/gm)].map((m) => [m[1], Number(m[2])]);

const work = mkdtempSync(path.join(tmpdir(), "comms-restore-"));
const file = path.join(work, "restore.sql");
writeFileSync(file, sql);

function wrangler(args) {
  return spawnSync("npx", ["wrangler", "d1", "execute", DATABASE, "--local", "--persist-to", target, ...args], { cwd: workerDir, encoding: "utf8" });
}

try {
  const load = wrangler(["--file", file]);
  if (load.status !== 0) fail(`Loading the backup failed:\n${load.stdout}\n${load.stderr}`);

  // One statement per table (D1 allows only a few terms in one compound SELECT).
  const counts = expected.map(([name]) => `SELECT COUNT(*) AS n FROM "${name}"`).join("; ");
  const check = wrangler(["--json", "--command", counts]);
  if (check.status !== 0) fail(`Counting the restored rows failed:\n${check.stdout}\n${check.stderr}`);
  const parsed = JSON.parse(check.stdout);
  const got = new Map(expected.map(([name], i) => [name, parsed[i]?.results?.[0]?.n]));

  let bad = 0;
  for (const [name, n] of expected) {
    const same = got.get(name) === n;
    if (!same) bad += 1;
    console.log(`${same ? "ok  " : "BAD "} ${name}: ${got.get(name)} rows (backup says ${n})`);
  }
  if (bad > 0) fail(`${bad} table(s) do not match the backup.`);
  console.log(`\nRestored ${expected.length} tables into ${target}. Inspect it with:`);
  console.log(`  npx wrangler d1 execute ${DATABASE} --local --persist-to ${target} --command "SELECT COUNT(*) FROM calls"`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
