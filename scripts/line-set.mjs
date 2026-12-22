// Sets a phone line's own values in the live database (the `lines` table, migration 0024), through wrangler.
// Real numbers, calendar ids and addresses never live in the repository: they are set here, on the server.
//
//   pass-env run -- node scripts/line-set.mjs <line> [options] --dry-run    prints the SQL; runs nothing
//   pass-env run -- node scripts/line-set.mjs <line> [options]              runs it on the live database
//   node scripts/line-set.mjs --list                                         lists the lines (what is set, not values)
//
// Options (each value may be env:NAME to read it from an environment variable, for values kept in pass):
//   --create --name <name>     add the line when it does not exist yet (it has no icon unless --icon is given
//                              and shows its name on the teal chip)
//   --name <name>              the name shown beside the icon ("Second line")
//   --number <+1...>           the line's own number, E.164; calls to it are this line's
//   --assistant-id <id>        the line's Telnyx AI assistant (scripts/telnyx-assistant-sync.mjs prints it)
//   --calendar-id <id>         where this line's holds and meetings are written (all lines' calendars count as busy)
//   --summary-email <address>  where this line's call emails go; it must be a verified Email Routing destination
//   --contact-label <label>    the Google contact label of contacts saved from this line's calls
//   --icon <set|default|none>  one of your own icon sets (brand/README.md), the generic tile, or none (the name
//                              is shown); deploy the Worker afterwards when the set is new
//   --clear <field>            set a field back to unset: number, assistant-id, calendar-id, summary-email, contact-label
//   --backfill                 also move past calls to or from --number onto this line (and their meetings)
//   --local                    run on the local development database instead of the live one
//
// Example (the order the owner runs them in worker/README.md, "Lines"):
//   pass-env run -- node scripts/line-set.mjs second --create --name "Second line" --number env:SECOND_NUMBER --dry-run

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { configArgs } from "./lib/wrangler-config.mjs";

const DATABASE = "comms-hub-calls";
const workerDir = fileURLToPath(new URL("../worker/", import.meta.url));
const NEW_LINE_CHIP = { bg: "#0b5e5a", fg: "#ffffff" };
// Your own icon sets, one PNG per size. A line made with --create has no icon unless --icon is given.
const iconDir = fileURLToPath(new URL("../brand/local/line-icons/", import.meta.url));
const ICON_SIZES = [24, 48, 72];

/** What is wrong with an icon set's name or files, or null when it can be used. */
function iconProblem(set) {
  if (set === "default") return null;
  if (!/^[a-z0-9][a-z0-9-]{0,29}$/.test(set)) return "--icon must be none, default, or a set name of lowercase letters, digits and dashes.";
  const missing = ICON_SIZES.map((s) => `${set}-tile-${s}.png`).filter((f) => !existsSync(`${iconDir}${f}`));
  return missing.length > 0 ? `--icon ${set}: brand/local/line-icons has no ${missing.join(", ")} (see brand/README.md).` : null;
}

const FIELDS = {
  number: "number",
  "assistant-id": "assistant_id",
  "calendar-id": "booking_calendar_id",
  "summary-email": "summary_email",
  "contact-label": "contact_label",
};

function fail(message) {
  console.error(message);
  console.error("Usage: pass-env run -- node scripts/line-set.mjs <line> [--create] [--name ..] [--number ..] [--assistant-id ..] [--calendar-id ..] [--summary-email ..] [--contact-label ..] [--icon <set>|default|none] [--clear <field>] [--backfill] [--local] [--dry-run]");
  process.exit(1);
}

function sqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

// -- Arguments -------------------------------------------------------------------------------------

const argv = process.argv.slice(2);
const flags = new Set(["--create", "--backfill", "--local", "--dry-run", "--list"]);
const opts = { clear: [] };
let lineId = null;
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (flags.has(a)) {
    opts[a.slice(2)] = true;
  } else if (a === "--clear") {
    const field = argv[++i];
    if (!FIELDS[field]) fail(`--clear takes one of: ${Object.keys(FIELDS).join(", ")}.`);
    opts.clear.push(field);
  } else if (a.startsWith("--")) {
    const value = argv[++i];
    if (value === undefined) fail(`${a} needs a value.`);
    opts[a.slice(2)] = value;
  } else if (lineId === null) {
    lineId = a;
  } else {
    fail(`Unexpected argument ${a}.`);
  }
}
const dryRun = opts["dry-run"] === true;
const where = opts.local ? "--local" : "--remote";

function wrangler(args) {
  return execFileSync("npx", ["wrangler", ...configArgs(workerDir), ...args], { cwd: workerDir, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 16 * 1024 * 1024 });
}

if (opts.list) {
  // Only what is set, never the values: this output may be pasted into a report.
  const sql =
    "SELECT id, name, is_default, position, icon, number IS NOT NULL AS has_number, assistant_id IS NOT NULL AS has_assistant, " +
    "booking_calendar_id IS NOT NULL AS has_calendar, summary_email IS NOT NULL AS has_summary_email, contact_label IS NOT NULL AS has_label, " +
    "substr(number, -4) AS number_last4 FROM lines ORDER BY is_default DESC, position, id";
  if (dryRun) {
    console.log(sql);
    process.exit(0);
  }
  const out = JSON.parse(wrangler(["d1", "execute", DATABASE, where, "--json", "--command", sql]));
  console.table(out?.[0]?.results ?? []);
  process.exit(0);
}

if (!lineId || !/^[a-z0-9-]{1,32}$/.test(lineId)) fail("Give the line id first: lowercase letters, digits and -, like second.");

/** A value from the command line, or from the environment for env:NAME. `shown` is what the dry run prints. */
function readValue(option) {
  const raw = opts[option];
  if (raw === undefined) return null;
  if (typeof raw !== "string") fail(`--${option} needs a value.`);
  const env = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(raw);
  if (env) {
    const value = process.env[env[1]];
    if (!value) fail(`${env[1]} is not set: run through pass-env (see .env.pass).`);
    return { value: value.trim(), shown: `<${env[1]}>` };
  }
  return { value: raw.trim(), shown: null };
}

const values = {};
const checks = {
  name: (v) => v.length >= 1 && v.length <= 40,
  number: (v) => /^\+[1-9]\d{6,14}$/.test(v),
  "assistant-id": (v) => /^[A-Za-z0-9_-]{1,100}$/.test(v),
  // A Google calendar id: an address-like id or "primary"; no quotes or control characters.
  "calendar-id": (v) => v.length <= 200 && /^[^\s'"\\]+$/.test(v),
  "summary-email": (v) => v.length <= 200 && /^[^\s@<>()'"]+@[^\s@<>()'"]+\.[^\s@<>()'"]+$/.test(v),
  "contact-label": (v) => v.length >= 1 && v.length <= 60 && !/[\u0000-\u001f]/.test(v),
};
const words = {
  name: "1 to 40 characters",
  number: "E.164, like +15555550123",
  "assistant-id": "the id Telnyx gave the assistant",
  "calendar-id": "a calendar id without spaces or quotes",
  "summary-email": "an email address",
  "contact-label": "1 to 60 characters",
};
for (const option of ["name", ...Object.keys(FIELDS)]) {
  const v = readValue(option);
  if (!v) continue;
  if (!checks[option](v.value)) fail(`--${option} must be ${words[option]}.`);
  if (opts.clear.includes(option)) fail(`--${option} and --clear ${option} cannot go together.`);
  values[option] = v;
}
let icon;
if (opts.icon !== undefined) {
  const wrong = opts.icon === "none" ? null : iconProblem(opts.icon);
  if (wrong) fail(wrong);
  icon = opts.icon === "none" ? null : opts.icon;
}
if (opts.backfill && !values.number) fail("--backfill needs --number: past calls are moved by the number they were made to.");
if (opts.create && !values.name) fail("--create needs --name.");

// -- The SQL ---------------------------------------------------------------------------------------

const now = new Date().toISOString();
const statements = []; // { sql, shown }
const lit = (v) => ({ sql: sqlString(v.value), shown: v.shown ?? sqlString(v.value) });

if (opts.create) {
  const name = lit(values.name);
  const head = "INSERT INTO lines (id, name, is_default, position, icon, chip_bg, chip_fg, created_at, updated_at) VALUES (";
  const newIcon = "NULL";
  const tail = `, 0, (SELECT COALESCE(MAX(position), 0) + 1 FROM lines), ${newIcon}, ${sqlString(NEW_LINE_CHIP.bg)}, ${sqlString(NEW_LINE_CHIP.fg)}, ${sqlString(now)}, ${sqlString(now)}) ON CONFLICT (id) DO NOTHING;`;
  statements.push({ sql: `${head}${sqlString(lineId)}, ${name.sql}${tail}`, shown: `${head}${sqlString(lineId)}, ${name.shown}${tail}` });
}

const sets = [];
if (values.name) sets.push(["name", lit(values.name)]);
for (const [option, column] of Object.entries(FIELDS)) {
  if (values[option]) sets.push([column, lit(values[option])]);
  if (opts.clear.includes(option)) sets.push([column, { sql: "NULL", shown: "NULL" }]);
}
if (icon !== undefined) sets.push(["icon", { sql: icon === null ? "NULL" : sqlString(icon), shown: icon === null ? "NULL" : sqlString(icon) }]);
if (sets.length > 0) {
  const assign = (key) => sets.map(([c, v]) => `${c} = ${v[key]}`).join(", ");
  const tail = `, updated_at = ${sqlString(now)} WHERE id = ${sqlString(lineId)};`;
  statements.push({ sql: `UPDATE lines SET ${assign("sql")}${tail}`, shown: `UPDATE lines SET ${assign("shown")}${tail}` });
}

if (opts.backfill) {
  const n = lit(values.number);
  const calls = (v) =>
    `UPDATE calls SET line_id = ${sqlString(lineId)} WHERE ((direction IS NULL OR direction = 'incoming') AND to_number = ${v}) OR (direction = 'outgoing' AND from_number = ${v});`;
  statements.push({ sql: calls(n.sql), shown: calls(n.shown) });
  const bookings = `UPDATE bookings SET line_id = ${sqlString(lineId)} WHERE call_control_id IN (SELECT call_control_id FROM calls WHERE line_id = ${sqlString(lineId)} AND call_control_id IS NOT NULL);`;
  statements.push({ sql: bookings, shown: bookings });
}

if (statements.length === 0) fail("Nothing to set: give at least one option.");

// A check that the line exists afterwards, so a typo in the id does not pass silently.
const check = `SELECT id, name, number IS NOT NULL AS has_number, assistant_id IS NOT NULL AS has_assistant, booking_calendar_id IS NOT NULL AS has_calendar, summary_email IS NOT NULL AS has_summary_email FROM lines WHERE id = ${sqlString(lineId)};`;

console.log(`${dryRun ? "Dry run: this SQL would run" : "Running"} on the ${opts.local ? "local" : "live"} database ${DATABASE}:`);
for (const s of statements) console.log(`  ${s.shown}`);
if (dryRun) {
  console.log("Nothing was changed. Values read from env: are shown as <NAME>.");
  process.exit(0);
}

wrangler(["d1", "execute", DATABASE, where, "--command", statements.map((s) => s.sql).join("\n")]);
const out = JSON.parse(wrangler(["d1", "execute", DATABASE, where, "--json", "--command", check]));
const row = out?.[0]?.results?.[0];
if (!row) {
  console.error(`There is no line ${lineId}: nothing was set. Add it with --create --name <name>.`);
  process.exit(1);
}
console.log(`Line ${row.id} (${row.name}): number ${row.has_number ? "set" : "not set"}, assistant ${row.has_assistant ? "set" : "not set"}, calendar ${row.has_calendar ? "set" : "shared"}, summary email ${row.has_summary_email ? "set" : "the owner's"}.`);
