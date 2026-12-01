// Settings: one dialog with sections. The line's state is read-only here (it is configured on the
// server); device tokens, sound and theme are managed here.

import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import type { Device, LineStatus } from "../api/types";
import { clearCache, useResource } from "../app/data";
import { useCalling, useHub } from "../app/hub";
import type { DemoEngine } from "../calling/demo";
import type { CallingEngine } from "../calling/types";
import { ago, dollars, fullTime } from "../lib/format";
import { COPY_BLOCKED, copyText, selectText } from "../lib/copy";
import { closeSettings, go, openSettings, type SettingsSection } from "../lib/router";
import { applyTheme, readTheme, type Theme } from "../lib/theme";
import { capitalize } from "../lib/words";
import { Notice } from "../ui/bits";
import { Icon } from "../ui/icons";
import { DevicePickers } from "./calling";

const SECTIONS: Array<{ id: SettingsSection; label: string }> = [
  { id: "line", label: "Line" },
  { id: "calling", label: "Calling" },
  { id: "devices", label: "Devices" },
  { id: "display", label: "Display" },
  { id: "account", label: "Account" },
];

/** Cloudflare Access ends the session at this path on the app's own hostname. The preview has no session. */
export const SIGN_OUT_URL = __PREVIEW__ ? "#calls" : "/cdn-cgi/access/logout";

/** Sign out: clears what this device keeps; in the preview it simply returns to Calls. */
export function signOut(e: MouseEvent): void {
  clearCache();
  if (!__PREVIEW__) return;
  e.preventDefault();
  closeSettings();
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

function Meter({ label, spend }: { label: string; spend: { cents: number; limitCents: number; calls: number; over: boolean } }) {
  const pct = spend.limitCents > 0 ? Math.min(100, (spend.cents / spend.limitCents) * 100) : 100;
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <span className="num">
          {dollars(spend.cents)} of {dollars(spend.limitCents)}
        </span>
        <span style={{ color: "var(--ink-3)" }}>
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

function LineSection() {
  const { api, assistant } = useHub();
  const res = useResource("status", () => api.status(), { live: true });
  const s: LineStatus | null = res.data;
  return (
    <section aria-labelledby="sec-line">
      <h3 id="sec-line" className="section-title">
        Line
      </h3>
      <p className="section-lede">How your line is set up and what it has cost today. These settings live on the server and are read-only here.</p>
      {res.error ? <Notice tone="error">{res.error.message}</Notice> : null}
      {!s ? (
        <div role="status" className="sk" style={{ height: 220, borderRadius: 14 }}>
          <span className="sr-only">Loading the line status</span>
        </div>
      ) : (
        <dl className="kv">
          <dt>Telnyx events</dt>
          <dd>{s.telnyx.lastEventAt ? `${s.telnyx.seenRecently ? "Arriving" : "None lately"}, last ${ago(s.telnyx.lastEventAt)}` : "None received yet"}</dd>
          {s.spend ? (
            <>
              <Meter label="Today" spend={s.spend.today} />
              <Meter label="This month" spend={s.spend.month} />
              <dt>Limit</dt>
              <dd>
                {s.spend.limitReached
                  ? `Reached: callers get voicemail until ${s.spend.limitReached === "daily_limit" ? "midnight" : "the month ends"} (Pacific time).`
                  : `Not reached. ${capitalize(assistant)} costs about ${s.spend.centsPerMinute} cents a minute.`}
              </dd>
            </>
          ) : (
            <>
              <dt>Spending</dt>
              <dd>Could not be read right now.</dd>
            </>
          )}
          <dt>Ringing</dt>
          <dd>{ringWords(s.ringing.mode, assistant)}</dd>
          <dt>Quiet hours</dt>
          <dd className="num">{s.ringing.quietStart && s.ringing.quietEnd ? (s.ringing.quietStart === s.ringing.quietEnd ? "Never" : `${s.ringing.quietStart} to ${s.ringing.quietEnd} Pacific`) : "Not set"}</dd>
          <dt>Do not disturb</dt>
          <dd>{s.ringing.doNotDisturb === null ? "Not set" : s.ringing.doNotDisturb ? "On, nothing rings" : "Off"}</dd>
          <dt>Server version</dt>
          <dd className="num">
            {s.worker.versionId ? s.worker.versionId.slice(0, 8) : "Unknown"}
            {s.worker.deployedAt ? <span style={{ color: "var(--ink-3)" }}>, deployed {fullTime(s.worker.deployedAt)}</span> : null}
          </dd>
        </dl>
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
      <h3 id="sec-calling" className="section-title">
        Calling
      </h3>
      <p className="section-lede">Take and place calls in this browser while the Hub is open.</p>
      <dl className="kv" style={{ marginBottom: 18 }}>
        <dt>Browser calling</dt>
        <dd>
          <span className={`line-dot ${calling.line}`} style={{ display: "inline-block", marginRight: 8 }} />
          {lineWords[calling.line]}
        </dd>
        <dt>Sound</dt>
        <dd>{calling.audioUnlocked ? "On" : "Silent until you tap or click the page once (a browser rule for every site)"}</dd>
        <dt>Microphone</dt>
        <dd>{calling.mic === "granted" ? "Allowed" : calling.mic === "denied" ? "Blocked in your browser's site settings" : "The browser asks on your first call"}</dd>
      </dl>
      {calling.line === "not_configured" ? (
        <Notice icon="phone">The server has no calling credential yet. Once one is set, this browser can ring and place calls; nothing else changes.</Notice>
      ) : null}
      <div style={{ display: "grid", gap: 12, maxWidth: 420 }}>
        <DevicePickers />
      </div>
      {isDemo(engine) ? (
        <div style={{ marginTop: 20 }}>
          <button
            type="button"
            className="btn"
            onClick={() => {
              closeSettings();
              window.setTimeout(() => engine.simulateIncoming("+12135550142", "Priya Sample"), 400);
            }}
          >
            <Icon name="phone" size={18} /> Show an incoming call
          </button>
        </div>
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
      <h3 id="sec-devices" className="section-title">
        Devices
      </h3>
      <p className="section-lede">The Android app signs in with a device token. Create one here, paste it into the app once, and revoke it if the phone is lost.</p>
      {created ? (
        <div className="token-box" role="status" style={{ marginBottom: 16 }}>
          <strong>Token for {created.device.name}</strong>
          {__PREVIEW__ ? (
            <span className="fake-mark">Preview: a made-up token. It works nowhere.</span>
          ) : (
            <span>Copy it now. It is shown only once; the server keeps only a fingerprint.</span>
          )}
          <code ref={tokenRef}>{created.token}</code>
          <div style={{ display: "flex", gap: 8 }}>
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
        <form className="add-form" onSubmit={create} style={{ marginBottom: 16, gridTemplateColumns: "minmax(0,1fr) auto" }}>
          <div className="field">
            <label htmlFor="dev-name">Device name</label>
            <input id="dev-name" maxLength={60} placeholder="Pixel 9" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>
            <Icon name="plus" size={18} /> Create token
          </button>
        </form>
      )}
      {!res.data ? (
        res.error ? (
          <Notice tone="error">{res.error.message}</Notice>
        ) : (
          <div role="status" className="sk" style={{ height: 72, borderRadius: 12 }}>
            <span className="sr-only">Loading devices</span>
          </div>
        )
      ) : res.data.length === 0 ? (
        <p className="section-lede">No devices yet.</p>
      ) : (
        <ul className="rows">
          {res.data.map((d) => (
            <li key={d.id}>
              <div style={{ minWidth: 0 }}>
                <div className="primary">
                  <Icon name="device" size={16} /> {d.name}
                  {d.current ? <span style={{ color: "var(--ink-3)", fontWeight: 500 }}> (this device)</span> : null}
                </div>
                <div className="secondary">
                  <span className="num">{d.prefix}...</span>, added {ago(d.createdAt)}, {d.lastUsedAt ? `last used ${ago(d.lastUsedAt)}` : "not used yet"}
                </div>
                {confirm === d.id ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10, alignItems: "center" }}>
                    <span style={{ fontSize: 14 }}>The app on {d.name} is signed out at once and needs a new token.</span>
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
    </section>
  );
}

function DisplaySection() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <section aria-labelledby="sec-display">
      <h3 id="sec-display" className="section-title">
        Display
      </h3>
      <p className="section-lede">How the Hub looks on this device.</p>
      <div className="field" style={{ marginBottom: 20 }}>
        <span id="theme-l" style={{ fontSize: 13, fontWeight: 700, color: "var(--ink-2)" }}>
          Theme
        </span>
        <div className="seg" role="group" aria-labelledby="theme-l">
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
      </div>
      <dl className="kv">
        <dt>Times</dt>
        <dd>
          Shown in this device's time zone ({zone.replace(/_/g, " ")}).
          {zone !== "America/Los_Angeles" ? " Each call also shows Pacific time, the line's own zone." : ""}
        </dd>
      </dl>
    </section>
  );
}

function AccountSection() {
  const { session } = useHub();
  const who = session.status === "ready" ? session.session.signedInAs : null;
  return (
    <section aria-labelledby="sec-account">
      <h3 id="sec-account" className="section-title">
        Account
      </h3>
      <p className="section-lede">
        {__PREVIEW__
          ? "This is a preview with made-up calls. The real app signs in with Google through Cloudflare Access, and only your address can open it."
          : "The Hub is protected by Cloudflare Access; only your address can open it."}
      </p>
      <dl className="kv" style={{ marginBottom: 18 }}>
        <dt>Signed in as</dt>
        <dd>{who ? (who.kind === "access" ? who.email : `Device: ${who.name}`) : "Unknown"}</dd>
        <dt>On this device</dt>
        <dd>The last call list is kept here so the app opens fast and offline. Signing out removes it.</dd>
      </dl>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <a
          className="btn btn-danger"
          href={SIGN_OUT_URL}
          onClick={signOut}
        >
          <Icon name="signOut" size={18} /> Sign out
        </a>
      </div>
    </section>
  );
}

export function SettingsDialog({ section }: { section: SettingsSection | null }) {
  const ref = useRef<HTMLDialogElement>(null);
  const open = section !== null;
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    if (!open && dlg.open) dlg.close();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby="settings-h"
      onCancel={(e) => {
        e.preventDefault();
        closeSettings();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) closeSettings();
      }}
    >
      {open ? (
        // The dialog's body takes focus on open (not the close button), so no stray focus ring shows.
        <div className="dlg-body" tabIndex={-1} autoFocus style={{ outline: "none" }}>
          <div className="dlg-head">
            <h2 id="settings-h">Settings</h2>
            <button type="button" className="icon-btn" aria-label="Close settings" onClick={() => closeSettings()}>
              <Icon name="close" />
            </button>
          </div>
          <div className="settings">
            <div className="settings-nav" role="tablist" aria-label="Settings sections" aria-orientation="vertical">
              {SECTIONS.map((s) => (
                <button key={s.id} type="button" role="tab" aria-selected={section === s.id} aria-controls="settings-panel" onClick={() => openSettings(s.id)}>
                  {s.label}
                </button>
              ))}
            </div>
            <div className="settings-panel" id="settings-panel" role="tabpanel">
              {section === "line" ? <LineSection /> : null}
              {section === "calling" ? <CallingSection /> : null}
              {section === "devices" ? <DevicesSection /> : null}
              {section === "display" ? <DisplaySection /> : null}
              {section === "account" ? <AccountSection /> : null}
            </div>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
