// The dial pad. Type or tap a number; US numbers group as they are typed. Holding 0 types +.

import { useRef, useState } from "react";
import { useCalling } from "../app/hub";
import { lineWords, useLines } from "../app/lines";
import { LineMark } from "../ui/LineMark";
import { dialable, formatPhone, formatTyping } from "../lib/format";
import { navigate, hrefFor, openSettings } from "../lib/router";
import { Notice } from "../ui/bits";
import { Icon } from "../ui/icons";
import { useStartCall } from "./calling";
import { KEYS } from "./keys";

export function LineNotice() {
  const calling = useCalling();
  switch (calling.line) {
    case "not_configured":
      return (
        <Notice
          icon="phone"
          action={
            <button type="button" className="btn" onClick={() => openSettings("calling")}>
              Details
            </button>
          }
        >
          Calling from the browser is not set up yet. Everything else works as usual.
        </Notice>
      );
    case "offline":
      return <Notice icon="offline">You are offline. Calling resumes when you are back online.</Notice>;
    case "error":
      return <Notice tone="error">{calling.message ?? "Calling is not available right now."}</Notice>;
    case "connecting":
    case "idle":
      return <Notice icon="line">Connecting to your line...</Notice>;
    case "ready":
      return calling.simulated ? <Notice icon="line">Preview: calls are simulated and nothing is dialed.</Notice> : null;
  }
}

/** Which line the call goes out on: shown only with more than one line; the main line is chosen at first. */
function FromLine({ value, onChange }: { value: string | null; onChange: (id: string) => void }) {
  const { all, several } = useLines();
  if (!several) return null;
  return (
    <div className="from-line">
      <span className="from-label" id="from-line">
        Call from
      </span>
      <div className="seg" role="group" aria-labelledby="from-line">
        {all.map((l) => (
          <button key={l.id} type="button" aria-pressed={value === l.id} aria-label={lineWords(l)} onClick={() => onChange(l.id)}>
            <LineMark line={l} named />
          </button>
        ))}
      </div>
    </div>
  );
}

export function KeypadScreen({ initial }: { initial: string }) {
  const calling = useCalling();
  const startCall = useStartCall();
  const { all, several } = useLines();
  const [picked, setPicked] = useState<string | null>(null);
  // The main line until the owner picks another; null (the Worker decides) while there is only one line.
  const fromLine = several ? (picked ?? all.find((l) => l.isDefault)?.id ?? null) : null;
  const call = (n: string) => startCall(n, fromLine);
  const [value, setValue] = useState(initial);
  const holdTimer = useRef<number | null>(null);
  const held = useRef(false);
  const number = dialable(value);
  const busy = calling.call !== null;
  const canCall = Boolean(number) && calling.line === "ready" && !busy;

  const press = (digit: string) => setValue((v) => (v + digit).slice(0, 20));
  const sync = (next: string) => navigate(hrefFor({ name: "keypad", number: next }), { replace: true });

  return (
    <div className="single-pane">
      <h1>Keypad</h1>
      <LineNotice />
      <div className="keypad-wrap">
        <FromLine value={fromLine} onChange={setPicked} />
        <div className="dial-display">
          <label htmlFor="dial" className="sr-only">
            Number to call
          </label>
          <input
            id="dial"
            className="num"
            inputMode="tel"
            autoComplete="tel"
            placeholder="Enter a number"
            value={formatTyping(value)}
            onChange={(e) => {
              const next = e.target.value.replace(/[^\d+*#]/g, "").slice(0, 20);
              setValue(next);
              sync(next);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canCall && number) call(number);
            }}
          />
        </div>
        <p className="dial-hint" aria-live="polite">
          {value && !number ? "Enter a full number with its area code." : busy ? "Finish the current call first." : ""}
        </p>
        <div className="keys">
          {KEYS.map(([digit, letters]) => (
            <button
              key={digit}
              type="button"
              className="key"
              aria-label={digit === "0" ? "0, hold for plus" : digit}
              onPointerDown={() => {
                if (digit !== "0") return;
                held.current = false;
                holdTimer.current = window.setTimeout(() => {
                  held.current = true;
                  setValue((v) => (v.includes("+") ? v : `+${v}`).slice(0, 20));
                }, 550);
              }}
              onPointerUp={() => {
                if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
              }}
              onPointerLeave={() => {
                if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
              }}
              onClick={() => {
                if (digit === "0" && held.current) {
                  held.current = false;
                  return;
                }
                press(digit);
              }}
            >
              <span className="digit num">{digit}</span>
              <span className="letters" aria-hidden="true">
                {letters}
              </span>
            </button>
          ))}
        </div>
        <div className="dial-row">
          <span />
          <button type="button" className="call-btn" aria-label={number ? `Call ${formatPhone(number)}${fromLine ? ` from ${all.find((l) => l.id === fromLine)?.name ?? fromLine}` : ""}` : "Call"} disabled={!canCall} onClick={() => number && call(number)}>
            <Icon name="phone" size={30} />
          </button>
          {value ? (
            <button type="button" className="icon-btn" aria-label="Delete last digit" onClick={() => setValue((v) => v.slice(0, -1))}>
              <Icon name="backspace" size={24} />
            </button>
          ) : (
            <span />
          )}
        </div>
      </div>
    </div>
  );
}
