// Checks the owner's Google connection with read-only requests, the same ones the Worker makes.
// Prints counts and yes/no only: no token, no names, no numbers, no event details.
// Run with: pass-env run -- node scripts/check-google-connection.mjs

const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN } = process.env;
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) {
  console.error("Run with: pass-env run -- node scripts/check-google-connection.mjs (all three GOOGLE_ entries must be in .env.pass)");
  process.exit(1);
}

const WANTED_SCOPES = [
  "https://www.googleapis.com/auth/contacts",
  "https://www.googleapis.com/auth/calendar.freebusy",
  "https://www.googleapis.com/auth/calendar.events.owned",
];
// The labels the Worker puts on contacts: Personal, the default line's (LABEL_DEFAULT_LINE) and any other line's
// `contact_label`. Name the extra ones in EXTRA_CONTACT_LABELS, comma-separated.
const WANTED_LABELS = ["Personal", ...(process.env.EXTRA_CONTACT_LABELS ?? "").split(",").map((l) => l.trim()).filter(Boolean)];

let failed = false;
const report = (label, ok, detail = "") => {
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? `: ${detail}` : ""}`);
};

const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  body: new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    client_secret: GOOGLE_CLIENT_SECRET,
    refresh_token: GOOGLE_REFRESH_TOKEN,
    grant_type: "refresh_token",
  }),
});
const token = await tokenRes.json();
if (!tokenRes.ok || !token.access_token) {
  report("Google accepts the stored token", false, `HTTP ${tokenRes.status} ${token.error ?? ""}`);
  process.exit(1);
}
report("Google accepts the stored token", true);

const granted = String(token.scope ?? "").split(" ");
for (const scope of WANTED_SCOPES) report(`permission ${scope.split("/").pop()}`, granted.includes(scope));

const auth = { Authorization: `Bearer ${token.access_token}` };

let contacts = 0;
let pageToken = "";
let contactsOk = true;
do {
  const query = new URLSearchParams({ personFields: "phoneNumbers", pageSize: "1000" });
  if (pageToken) query.set("pageToken", pageToken);
  const res = await fetch(`https://people.googleapis.com/v1/people/me/connections?${query}`, { headers: auth });
  if (!res.ok) {
    contactsOk = false;
    report("contacts can be read", false, `HTTP ${res.status}`);
    break;
  }
  const data = await res.json();
  contacts += (data.connections ?? []).length;
  pageToken = data.nextPageToken ?? "";
} while (pageToken);
if (contactsOk) report("contacts can be read", true, `${contacts} contacts`);

const groupsRes = await fetch("https://people.googleapis.com/v1/contactGroups?pageSize=1000", { headers: auth });
if (groupsRes.ok) {
  const names = ((await groupsRes.json()).contactGroups ?? []).map((g) => g.name);
  for (const label of WANTED_LABELS) console.log(`     label "${label}" exists: ${names.includes(label) ? "yes" : "no"}`);
} else {
  report("contact labels can be read", false, `HTTP ${groupsRes.status}`);
}

const now = Date.now();
const busyRes = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
  method: "POST",
  headers: { ...auth, "Content-Type": "application/json" },
  body: JSON.stringify({ timeMin: new Date(now).toISOString(), timeMax: new Date(now + 7 * 86400000).toISOString(), items: [{ id: "primary" }] }),
});
if (busyRes.ok) {
  const calendar = (await busyRes.json()).calendars?.primary;
  report("calendar availability can be read", !calendar?.errors, `${(calendar?.busy ?? []).length} busy blocks in the next 7 days`);
} else {
  report("calendar availability can be read", false, `HTTP ${busyRes.status}`);
}

// The calendars the receptionist books on and checks, when they are set (GOOGLE_CALENDAR_ID, GOOGLE_BUSY_CALENDAR_IDS).
// Counts and yes/no only: never an id. Position 1 is the events calendar, as in the Worker's log lines.
const eventsCalendar = process.env.GOOGLE_CALENDAR_ID?.trim() || "primary";
const listed = (process.env.GOOGLE_BUSY_CALENDAR_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const allCalendars = [eventsCalendar, ...listed.filter((id) => id !== eventsCalendar)];
if (process.env.GOOGLE_BUSY_CALENDAR_IDS?.trim() || process.env.GOOGLE_CALENDAR_ID?.trim()) {
  if (allCalendars.length > 50) {
    report("at most 50 calendars are checked", false, `${allCalendars.length} listed`);
  } else {
    const res = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ timeMin: new Date(now).toISOString(), timeMax: new Date(now + 7 * 86400000).toISOString(), items: allCalendars.map((id) => ({ id })) }),
    });
    if (res.ok) {
      const calendars = (await res.json()).calendars ?? {};
      const failedPositions = allCalendars.flatMap((id, i) => (!calendars[id] || calendars[id].errors?.length ? [i + 1] : []));
      report(
        "every calendar that counts as busy answers free/busy",
        failedPositions.length === 0,
        failedPositions.length === 0 ? `${allCalendars.length} calendars` : `${allCalendars.length - failedPositions.length} of ${allCalendars.length} answered, no answer for position ${failedPositions.join(", ")} (1 is the events calendar)`,
      );
    } else {
      report("every calendar that counts as busy answers free/busy", false, `HTTP ${res.status}`);
    }
  }
}
if (process.env.GOOGLE_CALENDAR_ID?.trim()) {
  // The events calendar must accept a write: the same create, move and delete test as check-google-calendar-write.mjs.
  const { spawnSync } = await import("node:child_process");
  const write = spawnSync(process.execPath, [new URL("./check-google-calendar-write.mjs", import.meta.url).pathname], { env: process.env, encoding: "utf8" });
  report("the events calendar accepts a write", write.status === 0);
  if (write.status !== 0) process.stdout.write(write.stdout ?? "");
}

process.exit(failed ? 1 : 0);
