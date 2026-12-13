// Calling in the app: starting a call (with a plain word about the microphone first), the incoming-call
// sheet, and the in-call bar that stays on screen while the owner moves around the app.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CallListItem } from "../api/types";
import { useCalling, useHub } from "../app/hub";
import type { ActiveCall } from "../calling/types";
import { formatDuration, formatPhone } from "../lib/format";
import { Icon } from "../ui/icons";
import { tidyName } from "../lib/words";
import { KEYS } from "./keys";

// -- Starting a call -----------------------------------------------------------------------------

let pendingNumber: string | null = null;
let pendingLine: string | null = null;
const promptListeners = new Set<() => void>();
const setPending = (n: string | null, line: string | null = null) => {
  pendingNumber = n;
  pendingLine = line;
  for (const l of promptListeners) l();
};

/**
 * Places a call; the first time, it says why the browser is about to ask for the microphone. `line` is the line
 * the call goes out on, or null to let the Worker choose (it does with one line).
 */
export function useStartCall(): (number: string, line?: string | null) => void {
  const { engine } = useHub();
  const calling = useCalling();
  return (number: string, line: string | null = null) => {
    if (calling.mic === "granted" || calling.simulated) void (line ? engine.dial(number, { line }) : engine.dial(number));
    else setPending(number, line);
  };
}

export function MicPrompt() {
  const { engine } = useHub();
  const calling = useCalling();
  const number = useSyncExternalStore(
    (l) => {
      promptListeners.add(l);
      return () => promptListeners.delete(l);
    },
    () => pendingNumber,
  );
  const go = useRef<HTMLButtonElement>(null);
  useEffect(() => go.current?.focus(), [number]);
  if (!number) return null;
  const denied = calling.mic === "denied";
  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && setPending(null)}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="mic-h" onKeyDown={(e) => e.key === "Escape" && setPending(null)}>
        <span className="kind-glyph kind-human" style={{ justifySelf: "center" }}>
          <Icon name="mic" size={22} />
        </span>
        <h2 id="mic-h" style={{ fontSize: 20 }}>
          {denied ? "The microphone is turned off for this site" : "Calls use your microphone"}
        </h2>
        <p style={{ color: "var(--ink-2)" }}>
          {denied
            ? "Turn it on in your browser's site settings (the icon next to the address), then try again."
            : "Your browser will ask for permission next. Your voice goes only to the person you call, and nothing is recorded by the Hub."}
        </p>
        <div className="answer-row">
          <button type="button" className="btn" style={{ minHeight: 52 }} onClick={() => setPending(null)}>
            Cancel
          </button>
          <button
            ref={go}
            type="button"
            className="btn btn-primary"
            style={{ minHeight: 52 }}
            disabled={denied}
            onClick={() => {
              const line = pendingLine;
              setPending(null);
              void (line ? engine.dial(number, { line }) : engine.dial(number));
            }}
          >
            Continue
          </button>
        </div>
      </div>
    </div>
  );
}

// -- Who is calling ------------------------------------------------------------------------------

/** A name for a number from the last call list kept on this device, if it called before. */
function knownName(number: string): string | null {
  try {
    const raw = localStorage.getItem("hub.cache.calls.all");
    const calls = raw ? (JSON.parse(raw) as { value: { calls: CallListItem[] } }).value.calls : [];
    return calls.find((c) => c.from === number && c.name)?.name ?? null;
  } catch {
    return null;
  }
}

function who(call: ActiveCall): { title: string; sub: string } {
  const number = formatPhone(call.remote) || "Unknown number";
  const raw = call.remoteName ?? knownName(call.remote);
  const name = raw ? tidyName(raw) : null;
  return name ? { title: name, sub: number } : { title: number, sub: "" };
}

function useTicker(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [active]);
  return now;
}

// -- Incoming ------------------------------------------------------------------------------------

export function IncomingSheet() {
  const { engine } = useHub();
  const calling = useCalling();
  const answerRef = useRef<HTMLButtonElement>(null);
  const call = calling.call;
  const ringing = call?.phase === "ringing_in";
  useEffect(() => {
    if (ringing) answerRef.current?.focus();
  }, [ringing]);
  if (!call || !ringing) return null;
  const { title, sub } = who(call);
  return (
    <div className="scrim">
      <div className="sheet incoming" role="alertdialog" aria-modal="true" aria-labelledby="in-h" aria-describedby="in-sub">
        <span className="ring-label">
          <span className="pulse" aria-hidden="true" />
          <span className="ring-text">Incoming call to your line</span>
        </span>
        <div>
          <h2 id="in-h">{title}</h2>
          <p id="in-sub" className="sub num">
            {sub}
          </p>
        </div>
        {!calling.audioUnlocked ? (
          <div className="sound-note" role="note">
            <Icon name="sound" size={18} />
            <span>The ringtone is silent until you tap or click this page once. Browsers only play sound after you interact with a page.</span>
          </div>
        ) : null}
        {calling.mic !== "granted" && !calling.simulated ? (
          <p style={{ fontSize: 13, color: "var(--ink-3)" }}>Answering asks your browser for the microphone. Your voice goes only to the caller.</p>
        ) : null}
        <div className="answer-row">
          <button type="button" className="decline" onClick={() => engine.decline()}>
            <Icon name="hangup" size={22} /> Decline
          </button>
          <button ref={answerRef} type="button" className="accept" onClick={() => void engine.answer()}>
            <Icon name="phone" size={20} /> Answer
          </button>
        </div>
      </div>
    </div>
  );
}

// -- In call -------------------------------------------------------------------------------------

function stateWords(call: ActiveCall, now: number): string {
  switch (call.phase) {
    case "dialing":
      return "Calling...";
    case "ringing_out":
      return "Ringing...";
    case "active":
      return formatDuration(call.connectedAt ? (now - call.connectedAt) / 1000 : 0);
    case "held":
      return `On hold, ${formatDuration(call.connectedAt ? (now - call.connectedAt) / 1000 : 0)}`;
    case "ended":
      return call.endedReason ?? "Call ended";
    case "ringing_in":
      return "Ringing";
  }
}

export function CallBar() {
  const calling = useCalling();
  const call = calling.call;
  if (!call || call.phase === "ringing_in") return null;
  // A new call starts with a fresh bar (panels closed, no tones shown).
  return <CallBarFor key={call.key} call={call} />;
}

function CallBarFor({ call }: { call: ActiveCall }) {
  const { engine } = useHub();
  const calling = useCalling();
  const [panel, setPanel] = useState<"none" | "keys" | "devices">("none");
  const now = useTicker(call.phase === "active" || call.phase === "held");
  const [sent, setSent] = useState("");
  const { title } = who(call);
  const live = call.phase === "active" || call.phase === "held";
  const ended = call.phase === "ended";
  return (
    <section className={`callbar${panel !== "none" && !ended ? " has-panel" : ""}`} aria-label="Current call" aria-live="polite">
      <div className="callbar-info">
        <div className="who">{title}</div>
        <div className="state num">
          {stateWords(call, now)}
          {call.muted && live ? ", muted" : ""}
          {calling.simulated ? " (simulated)" : ""}
        </div>
      </div>
      {!ended ? (
        <button type="button" className="icon-btn hang" aria-label="Hang up" onClick={() => engine.hangup()}>
          <Icon name="hangup" />
        </button>
      ) : null}
      <div className="controls">
        {!ended ? (
          <>
            <button type="button" className="icon-btn" aria-pressed={call.muted} aria-label={call.muted ? "Unmute" : "Mute"} onClick={() => engine.toggleMute()}>
              <Icon name={call.muted ? "micOff" : "mic"} />
            </button>
            <button type="button" className="icon-btn" aria-pressed={panel === "keys"} aria-label="Keypad" disabled={!live} onClick={() => setPanel(panel === "keys" ? "none" : "keys")}>
              <Icon name="keypad" />
            </button>
            {calling.canHold && live ? (
              <button type="button" className="icon-btn" aria-pressed={call.phase === "held"} aria-label={call.phase === "held" ? "Resume" : "Hold"} onClick={() => void engine.toggleHold()}>
                <Icon name={call.phase === "held" ? "play" : "hold"} />
              </button>
            ) : null}
            <button type="button" className="icon-btn" aria-pressed={panel === "devices"} aria-label="Microphone and speaker" onClick={() => setPanel(panel === "devices" ? "none" : "devices")}>
              <Icon name="speaker" />
            </button>
          </>
        ) : null}
      </div>
      {panel === "keys" && live ? (
        <div className="callbar-panel">
          <div className="dial-hint num" aria-live="polite" style={{ color: "inherit", opacity: 0.8 }}>
            {sent || "Tones are sent as you press"}
          </div>
          <div className="keys">
            {KEYS.map(([digit, letters]) => (
              <button
                key={digit}
                type="button"
                className="key"
                aria-label={digit}
                onClick={() => {
                  engine.dtmf(digit);
                  setSent((s) => (s + digit).slice(-16));
                }}
              >
                <span className="digit num">{digit}</span>
                <span className="letters" aria-hidden="true">
                  {letters}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {panel === "devices" && !ended ? (
        <div className="callbar-panel">
          <DevicePickers />
        </div>
      ) : null}
    </section>
  );
}

export function DevicePickers() {
  const { engine } = useHub();
  const calling = useCalling();
  useEffect(() => {
    void engine.refreshDevices();
  }, [engine]);
  return (
    <>
      <div className="field">
        <label htmlFor="mic-pick">Microphone</label>
        <select id="mic-pick" value={calling.micId ?? ""} onChange={(e) => void engine.setMic(e.target.value)}>
          <option value="">System default</option>
          {calling.inputs.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </div>
      {calling.canPickSpeaker ? (
        <div className="field">
          <label htmlFor="spk-pick">Speaker</label>
          <select id="spk-pick" value={calling.speakerId ?? ""} onChange={(e) => void engine.setSpeaker(e.target.value)}>
            <option value="">System default</option>
            {calling.outputs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p style={{ fontSize: 13, opacity: 0.8 }}>This browser plays calls through the system speaker; choose it in your device's sound settings.</p>
      )}
      {calling.inputs.length === 0 ? <p style={{ fontSize: 13, opacity: 0.8 }}>Device names appear after the browser is allowed to use the microphone.</p> : null}
    </>
  );
}
