// Proves the owner's Google connection can write to the calendar, the way a booking does: creates one
// clearly labeled test event (no guests, no notifications), moves it by 30 minutes, then deletes it.
// Prints yes/no only: no token, no calendar id, no event details. If the delete fails it says so, so the
// event can be removed by hand.
// The calendar is GOOGLE_CALENDAR_ID when it is set in .env.pass, else "primary", exactly as the Worker picks it.
// Run with: pass-env run -- node scripts/check-google-calendar-write.mjs

const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN } = process.env;
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) {
  console.error("Run with: pass-env run -- node scripts/check-google-calendar-write.mjs (all three GOOGLE_ entries must be in .env.pass)");
  process.exit(1);
}
const calendarId = process.env.GOOGLE_CALENDAR_ID?.trim() || "primary";
const TIME_ZONE = "America/Los_Angeles";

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
const headers = { Authorization: `Bearer ${token.access_token}`, "Content-Type": "application/json" };
const events = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;

// Three in the morning, a week out: nothing real is there, and nobody is notified.
const start = new Date(Date.now() + 7 * 24 * 3600 * 1000);
start.setUTCHours(11, 0, 0, 0);
const at = (ms) => ({ dateTime: new Date(ms).toISOString(), timeZone: TIME_ZONE });

const created = await fetch(`${events}?sendUpdates=none`, {
  method: "POST",
  headers,
  body: JSON.stringify({
    summary: "Comms Hub write test (safe to delete)",
    description: "Created and removed by scripts/check-google-calendar-write.mjs.",
    start: at(start.getTime()),
    end: at(start.getTime() + 30 * 60 * 1000),
    transparency: "transparent",
    reminders: { useDefault: false },
  }),
});
const event = await created.json().catch(() => null);
report("an event can be created", created.ok && Boolean(event?.id), created.ok ? "" : `HTTP ${created.status} ${event?.error?.status ?? ""}`);
if (!created.ok || !event?.id) process.exit(1);
const one = `${events}/${encodeURIComponent(event.id)}`;

const moved = await fetch(`${one}?sendUpdates=none`, {
  method: "PATCH",
  headers,
  body: JSON.stringify({ start: at(start.getTime() + 30 * 60 * 1000), end: at(start.getTime() + 60 * 60 * 1000) }),
});
report("the event can be moved", moved.ok, moved.ok ? "" : `HTTP ${moved.status}`);

const removed = await fetch(`${one}?sendUpdates=none`, { method: "DELETE", headers });
report("the event can be deleted", removed.ok || removed.status === 410, removed.ok ? "" : `HTTP ${removed.status}`);
if (!removed.ok && removed.status !== 410) {
  console.log('The test event is still on the calendar a week from today around 3 AM, named "Comms Hub write test (safe to delete)". Remove it by hand.');
}
process.exit(failed ? 1 : 0);
