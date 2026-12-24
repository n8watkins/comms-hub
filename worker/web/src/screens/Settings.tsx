// Settings: a page like every other screen. On a phone it is a list of sections, each opening as its
// own page with Back; on a desktop the list sits beside the open section. The line's state and the Google
// connection are read-only here (they are configured on the server); device tokens, sound and theme are
// managed here.

import { useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import type { Device, GoogleStatus, LineSettings, LineStatus, LineSummary, MeetingView, Retention, RetentionPeriod, RetentionPreview } from "../api/types";
import { LineMark } from "../ui/LineMark";
import { clearCache, useResource } from "../app/data";
import { useCalling, useHub } from "../app/hub";
import { useLines } from "../app/lines";
import type { DemoEngine } from "../calling/demo";
import type { CallingEngine } from "../calling/types";
import { ago, dollars, dollarsPerMinute, fullTime, megabytes } from "../lib/format";
import { COPY_BLOCKED, copyText, selectText } from "../lib/copy";
import { go, hrefFor, type SettingsSection } from "../lib/router";
import { applyTheme, readTheme, type Theme } from "../lib/theme";
import { capitalize } from "../lib/words";
import { Notice } from "../ui/bits";
import { Icon, type IconName } from "../ui/icons";
import { DevicePickers } from "./calling";

export const SECTION_INFO: Record<SettingsSection, { label: string; icon: IconName; lede: string }> = {
  line: { label: "Line", icon: "line", lede: "How your line is set up and what it has cost. These live on the server and are read-only here." },
  lines: {
    label: "Phone lines",
    icon: "keypad",
    lede: "Each number has its own icon, its own receptionist and its own settings. A setting left as Same as all lines follows the shared one.",
  },
  google: { label: "Contacts and calendar", icon: "calendar", lede: "Google contacts name your callers; your calendar is where Hazel holds proposed meetings." },
  calling: { label: "Calling", icon: "phone", lede: "Take and place calls in this browser while the Hub is open." },
  devices: { label: "Devices", icon: "device", lede: "The Android app signs in with a device token. Create one here, paste it into the app once, and revoke it if the phone is lost." },
  data: { label: "Data and storage", icon: "server", lede: "What the server keeps about your calls, and for how long." },
  app: { label: "Get the app", icon: "download", lede: "Install or update the Android app on your phone. Open this page on the phone and tap Download." },
  display: { label: "Display", icon: "sun", lede: "How the Hub looks on this device." },
  account: { label: "Account", icon: "human", lede: "Who is signed in, and what this device keeps." },
};

const ORDER: SettingsSection[] = ["line", "lines", "google", "calling", "devices", "data", "app", "display", "account"];

/** Cloudflare Access ends the session at this path on the app's own hostname. The preview has no session. */
export const SIGN_OUT_URL = __PREVIEW__ ? "#calls" : "/cdn-cgi/access/logout";

/** Sign out: clears what this device keeps; in the preview it simply returns to Calls. */
export function signOut(e: MouseEvent): void {
  clearCache();
  if (!__PREVIEW__) return;
  e.preventDefault();
  go({ name: "calls", filter: "all" });
}

/** The preview's simulated engine can show an incoming call on request. */
function isDemo(engine: CallingEngine): engine is DemoEngine {
  return "simulateIncoming" in engine;
}

function ringWords(mode: string | null, assistant: string): string {
  switch (mode) {
    case null:
      return "Not available in this version of the line";
    case "off":
      return `Every call goes to ${assistant}`;
    case "app":
      return `Rings this app first, then ${assistant}`;
    case "app_then_cell":
      return `Rings this app, then your cell, then ${assistant}`;
    case "cell":
      return `Rings your cell first, then ${assistant}`;
    default:
      return mode;
  }
}

function SectionHead({ id }: { id: SettingsSection }) {
  const info = SECTION_INFO[id];
  return (
    <>
      <h2 id={`sec-${id}`} className="section-title">
        {info.label}
      </h2>
      <p className="section-lede">{info.lede}</p>
    </>
  );
}

/** A group of settings: an icon and a title, then a card. */
function Group({ title, icon, children }: { title?: ReactNode; icon?: IconName; children: ReactNode }) {
  return (
    <div className="group">
      {title ? (
        <h3 className="group-title">
          {icon ? <Icon name={icon} size={16} /> : null}
          {title}
        </h3>
      ) : null}
      <div className="group-body">{children}</div>
    </div>
  );
}

function Meter({ label, spend }: { label: string; spend: { cents: number; limitCents: number; calls: number; over: boolean } }) {
  const pct = spend.limitCents > 0 ? Math.min(100, (spend.cents / spend.limitCents) * 100) : 100;
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <span className="num">
          {dollars(spend.cents)} of {dollars(spend.limitCents)}
        </span>
        <span className="quiet">
          {" "}
          ({spend.calls} {spend.calls === 1 ? "call" : "calls"})
        </span>
        <div className={`meter${spend.over ? " over" : ""}`} role="meter" aria-valuemin={0} aria-valuemax={spend.limitCents} aria-valuenow={spend.cents} aria-label={`${label} spending`}>
          <span style={{ width: `${pct}%` }} />
        </div>
      </dd>
    </>
  );
}

function LoadingBlock({ label, height = 220 }: { label: string; height?: number }) {
  return (
    <div role="status" className="sk" style={{ height, borderRadius: 14 }}>
      <span className="sr-only">{label}</span>
    </div>
  );
}

function LineSection() {
  const { api, assistant } = useHub();
  const { all: lines, several } = useLines();
  const res = useResource("status", () => api.status(), { live: true });
  const s: LineStatus | null = res.data;
  return (
    <section aria-labelledby="sec-line">
      <SectionHead id="line" />
      {res.error ? <Notice tone="error">{res.error.message}</Notice> : null}
      {!s ? (
        res.error ? null : <LoadingBlock label="Loading the line status" />
      ) : (
        <>
          <Group title="Your line" icon="line">
            <dl className="kv">
              {lines.length > 0 ? (
                <>
                  <dt>{several ? "Businesses" : "Business"}</dt>
                  <dd>
                    <ul className="line-names">
                      {lines.map((l) => (
                        <li key={l.id}>
                          <LineMark line={l} named size={20} />
                        </li>
                      ))}
                    </ul>
                  </dd>
                </>
              ) : null}
              <dt>Calls arriving</dt>
              <dd>{s.telnyx.lastEventAt ? `${s.telnyx.seenRecently ? "Yes" : "None lately"}, the last ${ago(s.telnyx.lastEventAt)}` : "None received yet"}</dd>
            </dl>
          </Group>
          <Group title="Ringing" icon="bell">
            <dl className="kv">
              <dt>Who rings first</dt>
              <dd>{ringWords(s.ringing.mode, assistant)}</dd>
              <dt>{s.ringing.ownHours ? "Hours" : "Quiet hours"}</dt>
              <dd className="num">
                {s.ringing.ownHours
                  ? "Set in the Android app"
                  : s.ringing.quietStart && s.ringing.quietEnd
                    ? s.ringing.quietStart === s.ringing.quietEnd
                      ? "Never"
                      : `${s.ringing.quietStart} to ${s.ringing.quietEnd} Pacific`
                    : "Not set"}
              </dd>
              <dt>Do not disturb</dt>
              <dd>{s.ringing.doNotDisturb === null ? "Not set" : s.ringing.doNotDisturb ? "On, nothing rings" : "Off"}</dd>
            </dl>
          </Group>
          <Group title="Spending" icon="dollar">
            <dl className="kv">
              {s.spend ? (
                <>
                  <Meter label="Today" spend={s.spend.today} />
                  <Meter label="This month" spend={s.spend.month} />
                  {s.spend.byLine && s.spend.byLine.length > 1 ? (
                    <>
                      <dt>By line</dt>
                      <dd>
                        <ul className="spend-lines">
                          {s.spend.byLine.map((b) => (
                            <li key={b.line.id}>
                              <span>{`${b.line.name}:`}</span>
                              <span className="num">{`${dollars(b.today.cents)} today, ${dollars(b.month.cents)} this month`}</span>
                            </li>
                          ))}
                        </ul>
                        <span className="quiet">One limit covers every line.</span>
                      </dd>
                    </>
                  ) : null}
                  <dt>Limit</dt>
                  <dd>
                    {s.spend.limitReached
                      ? `Reached: callers get voicemail until ${s.spend.limitReached === "daily_limit" ? "midnight" : "the month ends"} (Pacific time).`
                      : `Not reached. ${capitalize(assistant)} costs about ${dollarsPerMinute(s.spend.centsPerMinute)} a minute.`}
                  </dd>
                </>
              ) : (
                <>
                  <dt>Spending</dt>
                  <dd>Could not be read right now.</dd>
                </>
              )}
            </dl>
          </Group>
          <Group title="Server" icon="server">
            <dl className="kv">
              <dt>Version</dt>
              <dd className="num">
                {s.worker.versionId ? s.worker.versionId.slice(0, 8) : "Unknown"}
                {s.worker.deployedAt ? <span className="quiet">, deployed {fullTime(s.worker.deployedAt)}</span> : null}
              </dd>
            </dl>
          </Group>
        </>
      )}
    </section>
  );
}

/** "8:00 AM" for minutes after midnight. */
function minutesClock(m: number): string {
  const h = Math.floor(m / 60);
  const min = m % 60;
  return `${((h + 11) % 12) + 1}:${String(min).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** "30 minutes, Mon to Fri, calls 8:00 AM to 12:00 PM" */
export function meetingWords(m: MeetingView): string {
  return `${m.minutes} minutes, ${dayWords(m.days)}, calls ${minutesClock(m.callWindow[0])} to ${minutesClock(m.callWindow[1])}`;
}

type TakeAll = "same" | "on" | "off";
const TAKE_ALL: Array<{ id: TakeAll; label: string }> = [
  // Short enough that the three fit one row at 360 px; the lede and the "Now:" line say what it means.
  { id: "same", label: "Same as all" },
  { id: "on", label: "Every call" },
  { id: "off", label: "Ring me first" },
];
const MEETING_LENGTHS = [15, 30, 45, 60];

/** One line: what is set on the server (read-only), and the settings it may have of its own. */
function LineCard({ line }: { line: LineSummary }) {
  const { api, assistant, toast, reportError } = useHub();
  const res = useResource(`line-settings:${line.id}`, () => api.lineSettings(line.id));
  const [busy, setBusy] = useState(false);
  const s = res.data;
  const save = (write: () => Promise<LineSettings>, done: string) => {
    setBusy(true);
    write().then(
      () => {
        setBusy(false);
        res.reload();
        toast(done);
      },
      (error: unknown) => {
        setBusy(false);
        reportError(error);
      },
    );
  };
  const takeAll: TakeAll = s?.ringing.takeAll === null || s === null ? "same" : s.ringing.takeAll ? "on" : "off";
  const ownLength = s?.meetings.own?.minutes ?? null;
  return (
    <Group
      title={
        <span className="line-title">
          <LineMark line={line} named size={20} />
          {line.numberLast4 ? <span className="quiet num">ending {line.numberLast4}</span> : null}
          {line.isDefault ? <span className="quiet">(main line)</span> : null}
        </span>
      }
    >
      <dl className="kv">
        <dt>Number</dt>
        <dd>{line.configured.number ? "Set" : "Not set yet: no call reaches this line"}</dd>
        <dt>Receptionist</dt>
        <dd>{line.configured.assistant ? `${capitalize(assistant)}, this line's own` : "Not set up: callers can leave a message"}</dd>
        <dt>Meetings go on</dt>
        <dd>{line.configured.bookingCalendar ? "This line's calendar" : "Your main calendar"}</dd>
        <dt>Call emails go to</dt>
        <dd>{line.configured.summaryEmail ? "This line's address" : "Your address"}</dd>
        <dt>Texting</dt>
        <dd>Off</dd>
      </dl>
      {res.error ? <Notice tone="error">{res.error.message}</Notice> : null}
      {!s ? (
        res.error ? null : <LoadingBlock label={`Loading the settings of ${line.name}`} height={120} />
      ) : (
        <div className="fields line-fields">
          <div className="field">
            <span className="field-label" id={`take-all-${line.id}`}>
              {capitalize(assistant)} takes
            </span>
            <div className="seg" role="group" aria-labelledby={`take-all-${line.id}`}>
              {TAKE_ALL.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  aria-pressed={takeAll === o.id}
                  disabled={busy}
                  onClick={() => {
                    if (o.id === takeAll) return;
                    const value = o.id === "same" ? null : o.id === "on";
                    save(() => api.saveLineTakeAll(line.id, value, s.ringing.schedules), `${line.name}: saved`);
                  }}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <p className="group-text">
              Now: {s.ringing.effective.takeAll ? `${capitalize(assistant)} answers every call on this line.` : "Your phones ring first during your hours."}
              {s.ringing.schedules ? " This line has hours of its own, set in the Android app." : ""}
            </p>
          </div>
          <div className="field">
            <label htmlFor={`length-${line.id}`}>Meeting length</label>
            <select
              id={`length-${line.id}`}
              value={ownLength === null ? "same" : String(ownLength)}
              disabled={busy}
              onChange={(e) => {
                const v = e.target.value;
                const rest = { ...(s.meetings.own ?? {}) };
                delete rest.minutes;
                const next = v === "same" ? rest : { ...rest, minutes: Number(v) };
                save(() => api.saveLineMeetings(line.id, Object.keys(next).length > 0 ? next : null), `${line.name}: saved`);
              }}
            >
              <option value="same">Same as all lines ({s.meetings.shared.minutes} minutes)</option>
              {MEETING_LENGTHS.map((m) => (
                <option key={m} value={String(m)}>
                  {m} minutes
                </option>
              ))}
            </select>
            <p className="group-text">Meetings now: {meetingWords(s.meetings.effective)}.</p>
          </div>
        </div>
      )}
    </Group>
  );
}

function LinesSection() {
  const { api } = useHub();
  const res = useResource("lines", () => api.lines());
  return (
    <section aria-labelledby="sec-lines">
      <SectionHead id="lines" />
      {res.error ? <Notice tone="error">{res.error.message}</Notice> : null}
      {res.data === null ? (
        res.error ? null : res.loading ? (
          <LoadingBlock label="Loading the lines" />
        ) : (
          <p className="quiet">This server has one line and no line settings yet.</p>
        )
      ) : (
        <>
          {res.data.map((l) => (
            <LineCard key={l.id} line={l} />
          ))}
          <Group title="Shared by every line" icon="shield">
            <p className="group-text">The block list, spam screening, the spending limit, how long recordings are kept, your contacts, devices and alerts are the same for every line. Free and busy times are checked on every line's calendar.</p>
          </Group>
        </>
      )}
    </section>
  );
}

const DAY_NAMES = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Mon to Fri" for a run of days, else "Mon, Wed, Fri". */
export function dayWords(days: number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.length === 0) return "No days";
  if (sorted.length === 7) return "Every day";
  const run = sorted.every((d, i) => i === 0 || d === (sorted[i - 1] ?? 0) + 1);
  if (run && sorted.length > 2) return `${DAY_NAMES[sorted[0] ?? 1]} to ${DAY_NAMES[sorted[sorted.length - 1] ?? 1]}`;
  return sorted.map((d) => DAY_NAMES[d]).join(", ");
}

function clock(hhmm: string): string {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  const suffix = h >= 12 ? "PM" : "AM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return m ? `${hour}:${String(m).padStart(2, "0")} ${suffix}` : `${hour} ${suffix}`;
}

function GoogleSection() {
  const { api, assistant } = useHub();
  const res = useResource("status", () => api.status(), { live: true });
  const g: GoogleStatus | null | undefined = res.data ? (res.data.google ?? null) : undefined;
  return (
    <section aria-labelledby="sec-google">
      <SectionHead id="google" />
      {res.error ? <Notice tone="error">{res.error.message}</Notice> : null}
      {g === undefined ? (
        res.error ? null : <LoadingBlock label="Loading the Google connection" height={160} />
      ) : g === null ? (
        <Notice icon="calendar">This server does not report its Google connection yet. Contacts and meeting holds still work from the call emails.</Notice>
      ) : (
        <>
          <Group title="Google account" icon="shield">
            <div className={`status-row${g.connected ? " ok" : ""}`}>
              <span className="status-dot" aria-hidden="true" />
              <div>
                <strong>{g.connected ? "Connected" : "Not connected"}</strong>
                <p className="quiet">
                  {g.connected
                    ? `${capitalize(assistant)} greets your contacts by name and proposes times from your calendar.`
                    : `Until it is connected, callers are not matched to your contacts and ${assistant} cannot hold meetings. Connect it once with the link that worker/scripts/google-connect-link.mjs prints.`}
                </p>
              </div>
            </div>
          </Group>
          {g.connected ? (
            <>
              <Group title="Contacts" icon="contact">
                <dl className="kv">
                  <dt>Contacts with a number</dt>
                  <dd className="num">{g.contacts ? g.contacts.count.toLocaleString("en-US") : "Not read yet"}</dd>
                  <dt>Last refreshed</dt>
                  <dd>{g.contacts?.refreshedAt ? ago(g.contacts.refreshedAt) : "Not yet"}</dd>
                </dl>
              </Group>
              <Group title="Calendar" icon="calendar">
                <dl className="kv">
                  <dt>Holds go on</dt>
                  <dd>{g.calendar?.name ?? "Not set"}</dd>
                  {g.meetings ? (
                    <>
                      <dt>Calls offered</dt>
                      <dd>
                        {dayWords(g.meetings.days)}, <span className="num">{clock(g.meetings.callWindow[0])}</span> to <span className="num">{clock(g.meetings.callWindow[1])}</span>
                      </dd>
                      <dt>In person offered</dt>
                      <dd>
                        {dayWords(g.meetings.days)}, <span className="num">{clock(g.meetings.inPersonWindow[0])}</span> to <span className="num">{clock(g.meetings.inPersonWindow[1])}</span>
                      </dd>
                      <dt>A hold lasts</dt>
                      <dd>{g.meetings.holdExpiryHours} hours unless you confirm or decline it</dd>
                    </>
                  ) : null}
                </dl>
              </Group>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}

function CallingSection() {
  const { engine } = useHub();
  const calling = useCalling();
  const lineWords: Record<typeof calling.line, string> = {
    idle: "Starting",
    connecting: "Connecting",
    ready: calling.simulated ? "Ready (preview, simulated)" : "Ready: calls to your line can ring here",
    offline: "Offline",
    error: calling.message ?? "Not available",
    not_configured: "Not set up yet",
  };
  return (
    <section aria-labelledby="sec-calling">
      <SectionHead id="calling" />
      <Group title="This browser" icon="phone">
        <dl className="kv">
          <dt>Browser calling</dt>
          <dd>
            <span className={`line-dot ${calling.line}`} aria-hidden="true" />
            {lineWords[calling.line]}
          </dd>
          <dt>Sound</dt>
          <dd>{calling.audioUnlocked ? "On" : "Silent until you tap or click the page once (a browser rule for every site)"}</dd>
          <dt>Microphone</dt>
          <dd>{calling.mic === "granted" ? "Allowed" : calling.mic === "denied" ? "Blocked in your browser's site settings" : "The browser asks on your first call"}</dd>
        </dl>
      </Group>
      {calling.line === "not_configured" ? (
        <Notice icon="phone">The server has no calling credential yet. Once one is set, this browser can ring and place calls; nothing else changes.</Notice>
      ) : null}
      <Group title="Microphone and speaker" icon="speaker">
        <div className="fields">
          <DevicePickers />
        </div>
      </Group>
      {isDemo(engine) ? (
        <Group title="Try it in the preview" icon="phone">
          <button
            type="button"
            className="btn"
            onClick={() => {
              go({ name: "calls", filter: "all" });
              window.setTimeout(() => engine.simulateIncoming("+12135550142", "Priya Sample"), 400);
            }}
          >
            <Icon name="phone" size={18} /> Show an incoming call
          </button>
        </Group>
      ) : null}
    </section>
  );
}

function DevicesSection() {
  const { api, toast, reportError, session } = useHub();
  const res = useResource("devices", () => api.devices());
  const [name, setName] = useState("");
  const [created, setCreated] = useState<{ device: Device; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [copied, setCopied] = useState<"idle" | "copied" | "blocked">("idle");
  const tokenRef = useRef<HTMLElement>(null);
  const signedInByDevice = session.status === "ready" && session.session.signedInAs.kind === "device";

  const create = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    api.createDevice(name.trim()).then(
      (r) => {
        setBusy(false);
        setCreated(r);
        setName("");
        res.reload();
      },
      (error: unknown) => {
        setBusy(false);
        reportError(error);
        toast(error instanceof Error ? error.message : "The token could not be created.", { tone: "error" });
      },
    );
  };

  const revoke = (d: Device) => {
    setBusy(true);
    api.revokeDevice(d.id).then(
      () => {
        setBusy(false);
        setConfirm(null);
        toast(`Revoked ${d.name}. It is signed out now.`);
        res.reload();
      },
      (error: unknown) => {
        setBusy(false);
        reportError(error);
        toast(`Could not revoke ${d.name}. Nothing changed.`, { tone: "error" });
      },
    );
  };

  return (
    <section aria-labelledby="sec-devices">
      <SectionHead id="devices" />
      {created ? (
        <div className="token-box" role="status">
          <strong>Token for {created.device.name}</strong>
          {__PREVIEW__ ? <span className="fake-mark">Preview: a made-up token. It works nowhere.</span> : <span>Copy it now. It is shown only once; the server keeps only a fingerprint.</span>}
          <code ref={tokenRef}>{created.token}</code>
          <div className="row-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                void copyText(created.token).then((ok) => {
                  setCopied(ok ? "copied" : "blocked");
                  if (!ok) selectText(tokenRef.current);
                });
              }}
            >
              <Icon name={copied === "copied" ? "check" : "copy"} size={18} /> {copied === "copied" ? "Copied" : "Copy token"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setCreated(null);
                setCopied("idle");
              }}
            >
              Done
            </button>
          </div>
          {copied === "blocked" ? <p role="alert">{COPY_BLOCKED}</p> : null}
        </div>
      ) : signedInByDevice ? (
        <Notice>New device tokens are created from the Hub in a browser.</Notice>
      ) : (
        <Group title="Add a device" icon="plus">
          <form className="add-form two" onSubmit={create}>
            <div className="field">
              <label htmlFor="dev-name">Device name</label>
              <input id="dev-name" maxLength={60} placeholder="Pixel 9" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>
              <Icon name="plus" size={18} /> Create token
            </button>
          </form>
        </Group>
      )}
      <Group title="Signed-in devices" icon="device">
        {!res.data ? (
          res.error ? <Notice tone="error">{res.error.message}</Notice> : <LoadingBlock label="Loading devices" height={72} />
        ) : res.data.length === 0 ? (
          <p className="quiet">No devices yet. A token you create above appears here.</p>
        ) : (
          <ul className="rows">
            {res.data.map((d) => (
              <li key={d.id}>
                <div className="row-text">
                  <div className="primary">
                    <Icon name="device" size={16} /> {d.name}
                    {d.current ? <span className="quiet"> (this device)</span> : null}
                  </div>
                  <div className="secondary">
                    <span className="num">{d.prefix}...</span>, added {ago(d.createdAt)}, {d.lastUsedAt ? `last used ${ago(d.lastUsedAt)}` : "not used yet"}
                  </div>
                  {confirm === d.id ? (
                    <div className="confirm-row">
                      <span>The app on {d.name} is signed out at once and needs a new token.</span>
                      <button type="button" className="btn btn-danger" disabled={busy} onClick={() => revoke(d)}>
                        Revoke {d.name}
                      </button>
                      <button type="button" className="btn" onClick={() => setConfirm(null)}>
                        Keep it
                      </button>
                    </div>
                  ) : null}
                </div>
                {confirm === d.id ? null : (
                  <button type="button" className="btn" onClick={() => setConfirm(d.id)}>
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Group>
    </section>
  );
}

/**
 * A size as the Android app shows it: binary megabytes, one decimal under 10 MB, so the backup's 20 MB
 * ceiling reads "20 MB" (format.ts's megabytes() is decimal, for downloads).
 */
export function storageSize(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(Math.round((mb / 1024) * 10) / 10).toString()} GB`;
  if (mb >= 10) return `${Math.round(mb).toString()} MB`;
  return `${(Math.round(Math.max(mb, 0.1) * 10) / 10).toString()} MB`;
}

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "This deletes 14 recordings and 3 transcripts older than 90 days." */
export function deletionSentence(p: RetentionPreview, label: (id: RetentionPeriod) => string): string {
  const rec = plural(p.recordings.count, "recording", "recordings");
  const tx = plural(p.transcripts.count, "transcript", "transcripts");
  const recAge = label(p.recordings.period).toLowerCase();
  const txAge = label(p.transcripts.period).toLowerCase();
  if (p.recordings.count > 0 && p.transcripts.count > 0) {
    return recAge === txAge ? `This deletes ${rec} and ${tx} older than ${recAge}.` : `This deletes ${rec} older than ${recAge} and ${tx} older than ${txAge}.`;
  }
  return p.recordings.count > 0 ? `This deletes ${rec} older than ${recAge}.` : `This deletes ${tx} older than ${txAge}.`;
}

function DataSection() {
  const { api, reportError } = useHub();
  const storage = useResource("storage", () => api.storage());
  const retention = useResource("retention", () => api.retention());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState<RetentionPreview | null>(null);
  const r = retention.data;
  const s = storage.data;
  const label = (id: RetentionPeriod): string => r?.choices.find((c) => c.id === id)?.label ?? id;

  const fail = (error: unknown) => {
    setBusy(false);
    reportError(error);
    setProblem(error instanceof Error ? error.message : "Nothing was changed.");
  };
  const save = (recordings: RetentionPeriod, transcripts: RetentionPeriod) => {
    setBusy(true);
    setPending(null);
    api.saveRetention(recordings, transcripts).then(() => {
      setBusy(false);
      retention.reload();
    }, fail);
  };
  // Never saved blind: what the choice would delete is counted first, and anything at all is asked about.
  const propose = (recordings: RetentionPeriod, transcripts: RetentionPeriod) => {
    setBusy(true);
    setProblem(null);
    api.retentionPreview(recordings, transcripts).then((p) => {
      if (p.recordings.count === 0 && p.transcripts.count === 0) save(recordings, transcripts);
      else {
        setBusy(false);
        setPending(p);
      }
    }, fail);
  };

  return (
    <section aria-labelledby="sec-data">
      <SectionHead id="data" />
      {storage.error ? <Notice tone="error">{storage.error.message}</Notice> : null}
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      {storage.loading && !s ? (
        <LoadingBlock label="Loading what the server holds" height={160} />
      ) : s === null && r === null ? (
        <Notice icon="server">This server does not report its storage or keep these settings yet.</Notice>
      ) : (
        <>
          {s ? (
            <Group title="Space used" icon="server">
              <dl className="kv">
                <dt>Database</dt>
                <dd>
                  <span className="num">{s.database.bytes === null ? "Size not known yet" : `${storageSize(s.database.bytes)} of ${storageSize(s.database.backupLimitBytes)}`}</span>
                  {s.database.bytes !== null ? (
                    <div
                      className={`meter${s.database.attention ? " over" : ""}`}
                      role="meter"
                      aria-valuemin={0}
                      aria-valuemax={s.database.backupLimitBytes}
                      aria-valuenow={s.database.bytes}
                      aria-label="Database size against the backup limit"
                    >
                      <span style={{ width: `${Math.min(100, (s.database.bytes / s.database.backupLimitBytes) * 100).toString()}%` }} />
                    </div>
                  ) : null}
                  <span className="quiet">
                    {s.database.attention
                      ? `Nearly too big for the nightly backup (${storageSize(s.database.backupLimitBytes)} at most). Keeping recordings and transcripts for less time makes room.`
                      : `The nightly backup copies up to ${storageSize(s.database.backupLimitBytes)}.`}
                  </span>
                </dd>
                <dt>Audio</dt>
                <dd>
                  <span className="num">
                    {plural(s.recordings.count, "recording", "recordings")}, {storageSize(s.recordings.bytes)}
                  </span>
                  <span className="quiet"> (stored apart from the database)</span>
                </dd>
                <dt>Calls</dt>
                <dd>
                  <span className="num">{plural(s.calls.count, "call", "calls")}</span>
                  {s.calls.oldest ? <span className="quiet">, oldest from {fullTime(s.calls.oldest)}</span> : null}
                </dd>
              </dl>
            </Group>
          ) : null}
          {r ? (
            <Group title="How long to keep" icon="clock">
              {!r.chosen ? (
                <div className="group-text" style={{ display: "grid", gap: 12, justifyItems: "start" }}>
                  <p style={{ margin: 0 }}>
                    <strong>Nothing is deleted yet.</strong> Everything is kept until you choose. Suggested: recordings for {label(r.recommended.recordings).toLowerCase()}, transcripts and summaries for{" "}
                    {label(r.recommended.transcripts).toLowerCase()}.
                  </p>
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => propose(r.recommended.recordings, r.recommended.transcripts)}>
                    Use suggested
                  </button>
                </div>
              ) : null}
              <div className="fields">
                <PeriodPick id="keep-rec" title="Recordings (voicemail and call audio)" value={r.recordings} retention={r} disabled={busy || pending !== null} onPick={(p) => propose(p, r.transcripts)} />
                <PeriodPick id="keep-tx" title="Transcripts and summaries" value={r.transcripts} retention={r} disabled={busy || pending !== null} onPick={(p) => propose(r.recordings, p)} />
              </div>
              {pending ? (
                <div className="confirm-row" role="alert">
                  <span>{deletionSentence(pending, label)} This cannot be undone. The calls stay in your call log.</span>
                  <button type="button" className="btn btn-danger" disabled={busy} onClick={() => save(pending.recordings.period, pending.transcripts.period)}>
                    Delete
                  </button>
                  <button type="button" className="btn" onClick={() => setPending(null)}>
                    Keep everything
                  </button>
                </div>
              ) : null}
              <p className="group-text">
                Your call log is always kept. Calls with an upcoming meeting keep everything until it has passed. Internal logs are kept {r.logDays} days.
              </p>
            </Group>
          ) : null}
        </>
      )}
    </section>
  );
}

function PeriodPick({ id, title, value, retention, disabled, onPick }: { id: string; title: string; value: RetentionPeriod; retention: Retention; disabled: boolean; onPick: (p: RetentionPeriod) => void }) {
  const suggested = id === "keep-rec" ? retention.recommended.recordings : retention.recommended.transcripts;
  return (
    <div className="field">
      <label htmlFor={id}>{title}</label>
      <select id={id} value={value} disabled={disabled} onChange={(e) => onPick(e.target.value as RetentionPeriod)}>
        {retention.choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
            {c.id === suggested ? " (suggested)" : ""}
            {c.id === value && !retention.chosen ? " (not chosen yet)" : ""}
          </option>
        ))}
      </select>
    </div>
  );
}

function AppSection() {
  const { api } = useHub();
  const res = useResource("app-build", () => api.latestBuild());
  const build = res.data;
  return (
    <section aria-labelledby="sec-app">
      <SectionHead id="app" />
      {res.error ? (
        <Notice tone="error">{res.error.message}</Notice>
      ) : !res.loading && !build ? (
        <Group title="Newest version" icon="download">
          <p className="quiet">No build is published yet.</p>
        </Group>
      ) : !build ? (
        <LoadingBlock label="Loading the newest version" height={140} />
      ) : (
        <Group title="Newest version" icon="download">
          <dl className="kv">
            <dt>Version</dt>
            <dd>{build.versionName}</dd>
            <dt>Size</dt>
            <dd>{megabytes(build.sizeBytes)}</dd>
            <dt>Published</dt>
            <dd>{fullTime(build.publishedAt)}</dd>
            {build.notes ? (
              <>
                <dt>What changed</dt>
                <dd>{build.notes}</dd>
              </>
            ) : null}
          </dl>
          {__PREVIEW__ ? (
            <p className="group-text">
              <span className="fake-mark">Preview: a made-up build. The button downloads nothing.</span>
            </p>
          ) : null}
          <a className="btn btn-primary" href={api.appDownloadUrl(build.versionCode)} download>
            <Icon name="download" size={18} /> Download {build.versionName}
          </a>
          <p className="group-text">After it downloads, open the file to install it. Android may ask once to allow installs from your browser.</p>
        </Group>
      )}
    </section>
  );
}

function DisplaySection() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <section aria-labelledby="sec-display">
      <SectionHead id="display" />
      <Group title="Theme" icon="sun">
        <div className="seg" role="group" aria-label="Theme">
          {(["system", "light", "dark"] as Theme[]).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={theme === t}
              onClick={() => {
                setTheme(t);
                applyTheme(t);
              }}
            >
              {capitalize(t)}
            </button>
          ))}
        </div>
      </Group>
      <Group title="Times" icon="clock">
        <p className="group-text">
          Shown in this device's time zone ({zone.replace(/_/g, " ")}).
          {zone !== "America/Los_Angeles" ? " Each call also shows Pacific time, the line's own zone." : ""}
        </p>
      </Group>
    </section>
  );
}

function AccountSection() {
  const { session } = useHub();
  const who = session.status === "ready" ? session.session.signedInAs : null;
  return (
    <section aria-labelledby="sec-account">
      <SectionHead id="account" />
      <Group title="Signed in" icon="human">
        <dl className="kv">
          <dt>Signed in as</dt>
          <dd>{who ? (who.kind === "access" ? who.email : `Device: ${who.name}`) : "Unknown"}</dd>
          <dt>Protected by</dt>
          <dd>{__PREVIEW__ ? "Nothing: this is a preview with made-up calls. The real Hub signs in with Google through Cloudflare Access." : "Cloudflare Access; only your address can open the Hub."}</dd>
        </dl>
      </Group>
      <Group title="This device" icon="device">
        <p className="group-text">The last call lists are kept here so the app opens fast and offline. Signing out removes them.</p>
        <a className="btn btn-danger" href={SIGN_OUT_URL} onClick={signOut}>
          <Icon name="signOut" size={18} /> Sign out
        </a>
      </Group>
    </section>
  );
}

/** One line under each section's name in the list: its state at a glance. */
function useSectionHints(): Partial<Record<SettingsSection, string>> {
  const { api, session } = useHub();
  const calling = useCalling();
  const status = useResource("status", () => api.status());
  const build = useResource("app-build", () => api.latestBuild());
  const storage = useResource("storage", () => api.storage());
  const lines = useResource("lines", () => api.lines());
  const g = status.data?.google;
  const who = session.status === "ready" ? session.session.signedInAs : null;
  return {
    line: status.data?.spend ? `${dollars(status.data.spend.today.cents)} today` : undefined,
    lines: lines.data ? (lines.data.length === 1 ? "One line" : `${lines.data.length} lines`) : undefined,
    google: g ? (g.connected ? "Connected" : "Not connected") : undefined,
    calling: calling.line === "ready" ? "Ready" : calling.line === "not_configured" ? "Not set up" : calling.line === "error" ? "Problem" : calling.line === "offline" ? "Offline" : "Connecting",
    data: storage.data?.database.bytes != null ? `${storageSize(storage.data.database.bytes)} of ${storageSize(storage.data.database.backupLimitBytes)}` : undefined,
    app: build.data ? `Version ${build.data.versionName}` : undefined,
    display: { system: "System", light: "Light", dark: "Dark" }[readTheme()],
    account: who ? (who.kind === "access" ? who.email : who.name) : undefined,
  };
}

/**
 * The list of sections, laid out like the call list: the same pane on a desktop (beside the open
 * section, as the calls sit beside the open call), the same rows with an icon tile, no card around it.
 */
export function SettingsNav({ section }: { section: SettingsSection | null }) {
  const hints = useSectionHints();
  // A desktop always shows a section; a phone shows the list until one is picked.
  const shown = section ?? "line";
  return (
    <>
      <div className="pane-head">
        <h1>Settings</h1>
      </div>
      <nav className="settings-nav" aria-label="Settings sections">
        <ul className="call-list">
          {ORDER.map((id) => (
            <li key={id}>
              <a
                className="call-row settings-row"
                href={hrefFor({ name: "settings", section: id })}
                aria-current={shown === id ? "page" : undefined}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  // Moving between sections on a desktop replaces; opening one from the phone list pushes.
                  go({ name: "settings", section: id }, { replace: section !== null });
                }}
              >
                <span className="kind-glyph" aria-hidden="true">
                  <Icon name={SECTION_INFO[id].icon} size={21} />
                </span>
                <span className="row-main">
                  <span className="row-name">
                    <strong>{SECTION_INFO[id].label}</strong>
                  </span>
                  {hints[id] ? <span className="row-sub">{hints[id]}</span> : null}
                </span>
                <span className="row-meta" aria-hidden="true">
                  <Icon name="chevron" size={18} className="nav-chevron" />
                </span>
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}

/** The open section (the first one on a desktop when none is picked). */
export function SettingsPanel({ section }: { section: SettingsSection | null }) {
  const shown = section ?? "line";
  return (
    <div className="detail settings-panel">
      {shown === "line" ? <LineSection /> : null}
      {shown === "lines" ? <LinesSection /> : null}
      {shown === "google" ? <GoogleSection /> : null}
      {shown === "calling" ? <CallingSection /> : null}
      {shown === "devices" ? <DevicesSection /> : null}
      {shown === "data" ? <DataSection /> : null}
      {shown === "app" ? <AppSection /> : null}
      {shown === "display" ? <DisplaySection /> : null}
      {shown === "account" ? <AccountSection /> : null}
    </div>
  );
}
