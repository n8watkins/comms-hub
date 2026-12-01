// One call in full: who and when, how it travelled (the route trace), the summary, the recording, the
// whole conversation, and the actions: call back, block or unblock, copy the number.

import { useState } from "react";
import type { CallDetail as Detail } from "../api/types";
import { useResource } from "../app/data";
import { useCalling, useHub } from "../app/hub";
import { durationWords, formatDuration, formatPhone, fullTime, pacificNote } from "../lib/format";
import { COPY_BLOCKED, copyText, selectText } from "../lib/copy";
import { callerSubParts, callerTitle, capitalize, kindWithType, tidyName, whyWords } from "../lib/words";
import { AudioPlayer } from "../ui/AudioPlayer";
import { Empty, Flags, KindGlyph } from "../ui/bits";
import { Icon } from "../ui/icons";
import { useBlockActions } from "./blocking";
import { useStartCall } from "./calling";

function secondsBetween(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  const d = (Date.parse(b) - Date.parse(a)) / 1000;
  return Number.isFinite(d) && d >= 0 ? d : null;
}

/** How the call travelled, as proportional stages: ringing, then who had it and for how long. */
function RouteTrace({ call }: { call: Detail }) {
  const { assistant } = useHub();
  const ring = secondsBetween(call.startedAt, call.answeredAt);
  const total = call.durationSecs ?? 0;
  const stages: Array<{ key: string; label: string; secs: number | null; kind?: string; ring?: boolean }> = [];
  if (call.kind === "blocked") {
    stages.push({ key: "declined", label: "Declined at once", secs: null, kind: "blocked" });
  } else {
    if (ring !== null && ring >= 1) stages.push({ key: "ring", label: "Rang", secs: ring, ring: true });
    const talk = Math.max(0, total - (ring ?? 0));
    if (call.kind === "assistant") stages.push({ key: "a", label: capitalize(assistant), secs: talk, kind: "assistant" });
    else if (call.kind === "human") stages.push({ key: "h", label: "You", secs: talk, kind: "human" });
    else if (call.kind === "voicemail") {
      const msg = call.recordingSecs ?? 0;
      stages.push({ key: "g", label: "Greeting", secs: Math.max(0, talk - msg), kind: "missed" });
      stages.push({ key: "m", label: "Message", secs: msg, kind: "voicemail" });
    } else stages.push({ key: "x", label: "Hung up before the beep", secs: talk, kind: "missed" });
  }
  const sum = stages.reduce((s, x) => s + (x.secs ?? 0), 0) || 1;
  return (
    <div className="trace" aria-label="How the call went">
      <div className="trace-bar" aria-hidden="true">
        {stages.map((s) => (
          <span key={s.key} className={`trace-seg${s.ring ? " ring" : ""}${s.kind ? ` kind-${s.kind}` : ""}`} style={{ flexGrow: Math.max(s.secs ?? sum, sum * 0.08) }} />
        ))}
      </div>
      <ul className="trace-labels">
        {stages.map((s) => (
          <li key={s.key}>
            <span className={`dot${s.ring ? " ring" : ""}${s.kind ? ` kind-${s.kind}` : ""}`} aria-hidden="true" />
            <b>{s.label}</b>
            {s.secs !== null ? <span className="num">{formatDuration(s.secs)}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function relativeTo(start: string, at: string | null): string {
  const s = secondsBetween(start, at);
  return s === null ? "" : formatDuration(s);
}

function Transcript({ call }: { call: Detail }) {
  const { assistant } = useHub();
  if (call.transcript.length === 0) {
    return <p className="why">{call.kind === "assistant" ? "No transcript was saved for this call." : "There is no transcript for this call."}</p>;
  }
  return (
    <div className="transcript">
      {call.transcript.map((m, i) => (
        <p key={i} className={`bubble ${m.role}`}>
          <span className="meta">
            {m.role === "assistant" ? capitalize(assistant) : m.role === "caller" ? "Caller" : "Note"}
            {m.at ? <span className="num"> {relativeTo(call.startedAt, m.at)}</span> : null}
          </span>
          {m.text}
        </p>
      ))}
    </div>
  );
}

function Summary({ call }: { call: Detail }) {
  const s = call.summary;
  if (!s) return null;
  return (
    <section className="card" aria-labelledby="summary-h">
      <h2 id="summary-h">Summary</h2>
      {s.gist ? <p className="gist">{s.gist}</p> : null}
      {s.nextStep ? (
        <div className="next-step">
          <div>
            <b>Next step</b>
            {s.nextStep}
          </div>
        </div>
      ) : null}
      <dl className="facts">
        {s.facts.map((f) => (
          <div key={f.label} style={{ display: "contents" }}>
            <dt>{f.label}</dt>
            <dd>{f.value ? f.value : <span className="none">not given</span>}</dd>
          </div>
        ))}
      </dl>
      {s.missing.length > 0 ? <p className="missing">Still missing: {s.missing.join(", ")}.</p> : null}
    </section>
  );
}

export function CallDetailPane({ id }: { id: string }) {
  const { api, assistant } = useHub();
  const res = useResource(`call:${id}`, () => api.call(id));
  const call = res.data;
  const calling = useCalling();
  const startCall = useStartCall();
  const block = useBlockActions(res.reload);
  const [copied, setCopied] = useState<"idle" | "copied" | "blocked">("idle");

  if (!call) {
    return (
      <div className="detail">
        {res.error ? (
          <Empty
            icon="calls"
            title={res.error.status === 404 ? "This call is not in your history" : "The call could not be loaded"}
            action={
              res.error.status === 404 ? undefined : (
                <button type="button" className="btn" onClick={res.reload}>
                  Try again
                </button>
              )
            }
          >
            {res.error.status === 404 ? "It may have been a link from another line." : res.error.message}
          </Empty>
        ) : (
          <div role="status" style={{ display: "grid", gap: 14, paddingTop: 12 }}>
            <span className="sr-only">Loading the call</span>
            <span className="sk" style={{ height: 14, width: 120 }} />
            <span className="sk" style={{ height: 30, width: "70%" }} />
            <span className="sk" style={{ height: 14, width: "45%" }} />
            <span className="sk" style={{ height: 10, width: "100%", marginTop: 12 }} />
            <span className="sk" style={{ height: 160, width: "100%", borderRadius: 14, marginTop: 8 }} />
          </div>
        )}
      </div>
    );
  }

  const title = callerTitle(call);
  const sub = callerSubParts(call);
  const why = whyWords(call, assistant);
  const pacific = pacificNote(call.startedAt);
  const length = call.durationSecs;
  const canCall = Boolean(call.from) && calling.line === "ready" && !calling.call;
  const blockButton = call.from ? (
    call.blocked ? (
      <button type="button" className="btn" onClick={() => block.unblock(call.from ?? "")} disabled={block.busy}>
        <Icon name="check" size={18} /> Unblock
      </button>
    ) : (
      <button type="button" className={`btn btn-danger`} onClick={() => block.block(call.from ?? "", call.name ? tidyName(call.name) : null)} disabled={block.busy}>
        <Icon name="blocked" size={18} /> {call.summary?.blockFirst ? "Block this number" : "Block"}
      </button>
    )
  ) : null;

  return (
    <article className={`detail kind-${call.kind}`} aria-labelledby="call-title">
      <header className="detail-head">
        <span className="eyebrow">
          <KindGlyph kind={call.kind} size={24} />
          {kindWithType(call, assistant)}
        </span>
        <h1 id="call-title">{title}</h1>
        {sub.org || sub.tel ? (
          <p className="who">
            {sub.org ? (sub.tel ? `${sub.org}, ` : sub.org) : null}
            {sub.tel ? <span className="nowrap">{sub.tel}</span> : null}
          </p>
        ) : null}
        <p className="when">
          <span className="num">{fullTime(call.startedAt)}</span>
          {pacific ? <span className="num"> ({pacific})</span> : null}
          {length ? <span> for {durationWords(length)}</span> : null}
        </p>
        <Flags flags={call.flags} />
      </header>

      <div className="actions">
        {call.summary?.blockFirst && !call.blocked ? blockButton : null}
        {call.from ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canCall}
            title={canCall ? undefined : calling.line === "not_configured" ? "Calling from the browser is not set up yet" : undefined}
            onClick={() => startCall(call.from ?? "")}
          >
            <Icon name="phone" size={18} /> Call back
          </button>
        ) : null}
        {call.from ? (
          <button
            type="button"
            className="btn"
            onClick={() => {
              void copyText(formatPhone(call.from)).then((ok) => {
                setCopied(ok ? "copied" : "blocked");
                if (ok) window.setTimeout(() => setCopied("idle"), 1600);
              });
            }}
          >
            <Icon name={copied === "copied" ? "check" : "copy"} size={18} /> {copied === "copied" ? "Copied" : "Copy number"}
          </button>
        ) : null}
        {call.summary?.blockFirst && !call.blocked ? null : blockButton}
      </div>
      {copied === "blocked" && call.from ? (
        <div className="copy-fallback" role="status">
          <label htmlFor="copy-number" className="sr-only">
            Number
          </label>
          <input id="copy-number" className="num" readOnly value={formatPhone(call.from)} ref={(el) => selectText(el)} onFocus={(e) => e.currentTarget.select()} />
          <p>{COPY_BLOCKED}</p>
        </div>
      ) : null}

      <RouteTrace call={call} />
      {why ? <p className="why" style={{ marginTop: -6, marginBottom: 18 }}>{why}</p> : null}

      {call.kind === "voicemail" || call.audio !== "none" ? (
        <section className="card" aria-labelledby="rec-h">
          <h2 id="rec-h">Voicemail</h2>
          {call.audio === "ready" ? (
            <AudioPlayer src={api.audioUrl(call.id)} label={`voicemail from ${title}`} knownSecs={call.recordingSecs} />
          ) : call.audio === "saving" ? (
            <p className="why">The recording is still being saved. It appears here within a minute.</p>
          ) : (
            <p className="why">There is no recording for this call.</p>
          )}
        </section>
      ) : null}

      <Summary call={call} />

      {call.kind === "assistant" || call.transcript.length > 0 ? (
        <section className="card" aria-labelledby="tr-h">
          <h2 id="tr-h">Conversation</h2>
          <Transcript call={call} />
        </section>
      ) : null}
    </article>
  );
}

export function NoCallSelected() {
  return (
    <div className="detail">
      <Empty icon="calls" title="Pick a call">
        See who called, what they wanted, the whole conversation and any voicemail.
      </Empty>
    </div>
  );
}
