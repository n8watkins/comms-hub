// One call in full: who and when (and whether they are in the contacts), a meeting Hazel proposed, how
// the call travelled (the route trace), the summary, the recording, the whole conversation, and the
// actions: call back, copy the number, save the contact, block or unblock.
//
// The header and actions come from the call's list row when it is kept, so opening a call shows it at
// once; the summary and conversation fill in when the details arrive.

import { useEffect, useState } from "react";
import type { CallDetail as Detail, CallListItem } from "../api/types";
import { callKey, useListedCall, useMarkSeen, useOtherCalls, useResource } from "../app/data";
import { go, hrefFor } from "../lib/router";
import { openCall } from "./Calls";
import { useCalling, useHub } from "../app/hub";
import { useLines } from "../app/lines";
import { LineMark } from "../ui/LineMark";
import { durationWords, formatDuration, formatPhone, fullTime, pacificNote } from "../lib/format";
import { COPY_BLOCKED, copyText, selectText } from "../lib/copy";
import { callerSubParts, callerTitle, capitalize, flagsOf, kindWithType, shownKind, tidyName, whyWords } from "../lib/words";
import { Verification, VoicemailText } from "./Voicemail";
import { AudioPlayer } from "../ui/AudioPlayer";
import { Empty, Flags, KindGlyph } from "../ui/bits";
import { Icon } from "../ui/icons";
import { useBlockActions } from "./blocking";
import { BookingCard } from "./booking";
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
  const stages: Array<{ key: string; label: string; secs: number | null; tone: "ring" | "strong" | "soft" | "none" }> = [];
  if (call.kind === "blocked") {
    stages.push({ key: "declined", label: "Declined at once", secs: null, tone: "soft" });
  } else {
    if (ring !== null && ring >= 1) stages.push({ key: "ring", label: "Rang", secs: ring, tone: "ring" });
    const talk = Math.max(0, total - (ring ?? 0));
    if (call.kind === "assistant") stages.push({ key: "a", label: capitalize(assistant), secs: talk, tone: "strong" });
    else if (call.kind === "human") stages.push({ key: "h", label: "You", secs: talk, tone: "strong" });
    else if (call.kind === "voicemail") {
      const msg = call.recordingSecs ?? 0;
      stages.push({ key: "g", label: "Greeting", secs: Math.max(0, talk - msg), tone: "soft" });
      stages.push({ key: "m", label: "Message", secs: msg, tone: "strong" });
    } else stages.push({ key: "x", label: "Hung up before the beep", secs: talk, tone: "soft" });
  }
  const sum = stages.reduce((s, x) => s + (x.secs ?? 0), 0) || 1;
  return (
    <div className="trace" aria-label="How the call went">
      <div className="trace-bar" aria-hidden="true">
        {stages.map((s) => (
          <span key={s.key} className={`trace-seg ${s.tone}`} style={{ flexGrow: Math.max(s.secs ?? sum, sum * 0.08) }} />
        ))}
      </div>
      <ul className="trace-labels">
        {stages.map((s) => (
          <li key={s.key}>
            <span className={`dot ${s.tone}`} aria-hidden="true" />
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
  // The caller by first name when there is one, so a long conversation reads like one.
  const named = call.contact?.name ?? (call.name ? tidyName(call.name) : null);
  const caller = named ? (named.split(" ")[0] ?? "Caller") : "Caller";
  return (
    <div className="transcript">
      {call.transcript.map((m, i) => {
        // A turn by the same speaker as the one before keeps going without a second label.
        const same = i > 0 && call.transcript[i - 1]?.role === m.role;
        return (
          <p key={i} className={`bubble ${m.role}${same ? " cont" : ""}`}>
            <span className={`meta${same ? " sr-only" : ""}`}>
              {m.role === "assistant" ? capitalize(assistant) : m.role === "caller" ? caller : "Note"}
              {m.at ? <span className="num"> {relativeTo(call.startedAt, m.at)}</span> : null}
            </span>
            {m.text}
          </p>
        );
      })}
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
          <b>Next step</b>
          {s.nextStep}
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

/** "Save contact": what will be saved, then one tap to save it to Google Contacts. */
function SaveContact({ call, onDone }: { call: Detail; onDone: () => void }) {
  const { api, store, toast, reportError } = useHub();
  const [busy, setBusy] = useState(false);
  const s = call.contactSuggestion;
  if (!s || s.status !== "open") return null;
  const save = () => {
    setBusy(true);
    api.saveContact(call.id).then(
      (contact) => {
        setBusy(false);
        // The caller is now a contact on every call from this number.
        const from = call.from;
        type Row = Pick<CallListItem, "from" | "contact">;
        const set = <T extends Row>(c: T): T => (c.from === from ? { ...c, contact } : c);
        store.update("call", (v) => {
          const page = v as { calls?: Row[] };
          if (Array.isArray(page.calls)) return page.calls.some((c) => c.from === from) ? { ...page, calls: page.calls.map(set) } : v;
          const d = v as Detail;
          return d.from === from ? { ...d, contact, contactSuggestion: d.contactSuggestion ? { ...d.contactSuggestion, status: "done" } : null } : v;
        });
        toast(`Saved ${contact.name} to your Google contacts.`);
        onDone();
      },
      (error: unknown) => {
        setBusy(false);
        reportError(error);
        toast(error instanceof Error && error.message ? error.message : "Could not save the contact. Nothing was changed.", { tone: "error" });
      },
    );
  };
  return (
    <div className="save-contact" role="group" aria-labelledby="save-h">
      <h2 id="save-h">Save to Google Contacts</h2>
      <dl className="facts">
        <dt>Name</dt>
        <dd>{s.name}</dd>
        {s.organization ? (
          <>
            <dt>Company</dt>
            <dd>{s.organization}</dd>
          </>
        ) : null}
        <dt>Phone</dt>
        <dd className="num">{formatPhone(call.from)}</dd>
        <dt>Email</dt>
        <dd>{s.hasEmail ? "The address given on the call" : <span className="none">not given</span>}</dd>
      </dl>
      <div className="row-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>
          <Icon name="contactAdd" size={18} /> {busy ? "Saving..." : "Save contact"}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div role="status" className="detail-skeleton">
      <span className="sr-only">Loading the call</span>
      <span className="sk" style={{ height: 10, width: "100%" }} />
      <span className="sk" style={{ height: 160, width: "100%", borderRadius: 14, marginTop: 8 }} />
      <span className="sk" style={{ height: 120, width: "100%", borderRadius: 14 }} />
    </div>
  );
}

export function CallDetailPane({ id }: { id: string }) {
  const { api, assistant, toast, reportError, bumpHistory } = useHub();
  const { several } = useLines();
  const res = useResource(callKey(id), () => api.call(id));
  const vmList = useResource("voicemail-list", () => api.voicemailList());
  const listed = useListedCall(id);
  const detail = res.data;
  const call: CallListItem | null = detail ?? listed;
  const calling = useCalling();
  const startCall = useStartCall();
  const block = useBlockActions(() => {
    res.reload();
    vmList.reload();
  });
  const [vmBusy, setVmBusy] = useState(false);
  const onVoicemailList = Boolean(call?.from && vmList.data?.some((n) => n.number === call.from));
  /** Puts the number on the voicemail list (which takes it off the block list) or takes it off. */
  const setVoicemail = (on: boolean) => {
    const number = call?.from;
    if (!number) return;
    setVmBusy(true);
    (on ? api.addToVoicemailList(number) : api.removeFromVoicemailList(number)).then(
      () => {
        setVmBusy(false);
        vmList.reload();
        res.reload();
        bumpHistory();
        toast(on ? `${formatPhone(number)} goes straight to voicemail now.` : `${capitalize(assistant)} answers ${formatPhone(number)} again.`);
      },
      (error: unknown) => {
        setVmBusy(false);
        reportError(error);
        toast(error instanceof Error && error.message ? error.message : `Could not change ${formatPhone(number)}. Nothing changed.`, { tone: "error" });
      },
    );
  };
  const markSeen = useMarkSeen();
  const [copied, setCopied] = useState<"idle" | "copied" | "blocked">("idle");
  const [saving, setSaving] = useState(false);
  const unseen = call?.seen === false;

  useEffect(() => {
    if (unseen) markSeen(id);
  }, [unseen, id, markSeen]);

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
          <div role="status" className="detail-skeleton head">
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
  const pacific = pacificNote(call.startedAt);
  const length = call.durationSecs;
  const canCall = Boolean(call.from) && calling.line === "ready" && !calling.call;
  const blockFirst = Boolean(detail?.summary?.blockFirst && !detail.blocked);
  const suggestion = detail?.contactSuggestion?.status === "open" && !call.contact ? detail.contactSuggestion : null;
  const blockButton =
    call.from && detail ? (
      detail.blocked ? (
        <button type="button" className="btn" onClick={() => block.unblock(call.from ?? "")} disabled={block.busy}>
          <Icon name="check" size={18} /> Unblock
        </button>
      ) : (
        <button type="button" className="btn btn-danger" onClick={() => block.block(call.from ?? "", call.name ? tidyName(call.name) : null)} disabled={block.busy}>
          <Icon name="blocked" size={18} /> {blockFirst ? "Block this number" : "Block"}
        </button>
      )
    ) : null;
  // Beside Block: send the number straight to voicemail (or let Hazel answer it again). Shown only when
  // the server has a voicemail list; a number is on one list at a time, as the Worker keeps it.
  const voicemailButton =
    call.from && detail && Array.isArray(vmList.data) ? (
      onVoicemailList ? (
        <button type="button" className="btn" disabled={vmBusy} onClick={() => setVoicemail(false)}>
          <Icon name="assistant" size={18} /> Let {capitalize(assistant)} answer
        </button>
      ) : (
        <button type="button" className="btn" disabled={vmBusy} onClick={() => setVoicemail(true)}>
          <Icon name="voicemailOnly" size={18} /> Send to voicemail
        </button>
      )
    ) : null;

  return (
    <article className="detail" aria-labelledby="call-title" aria-busy={detail ? undefined : true}>
      <header className="detail-head">
        <span className="eyebrow">
          <KindGlyph kind={shownKind(call)} size={24} />
          {kindWithType(call, assistant)}
        </span>
        <h1 id="call-title">{title}</h1>
        {sub.org || sub.tel ? (
          <p className="who">
            {sub.org ? (sub.tel ? `${sub.org}, ` : sub.org) : null}
            {sub.tel ? <span className="nowrap num">{sub.tel}</span> : null}
          </p>
        ) : null}
        {call.contact ? (
          <p className="contact-note">
            <Icon name="contact" size={16} />
            {call.contact.personal ? "In your personal contacts" : "In your contacts"}
            {call.name && tidyName(call.name).toLowerCase() !== call.contact.name.toLowerCase() ? (
              <span className="quiet">, said they were {tidyName(call.name)}</span>
            ) : null}
          </p>
        ) : null}
        <p className="when">
          <span>{fullTime(call.startedAt)}</span>
          {pacific ? <span> ({pacific})</span> : null}
          {length ? <span> for {durationWords(length)}</span> : null}
        </p>
        {several && call.line ? (
          <p className="line-note">
            {call.kind === "outgoing" ? "Called from " : "Called "}
            <LineMark line={call.line} named />
            {call.line.numberLast4 ? <span className="quiet num">, ending {call.line.numberLast4}</span> : null}
          </p>
        ) : null}
        <Verification call={call} />
        <Flags flags={flagsOf(call)} />
      </header>

      <div className="actions">
        {blockFirst ? blockButton : null}
        {call.from ? (
          <button
            type="button"
            className={`btn${blockFirst ? "" : " btn-primary"}`}
            disabled={!canCall}
            title={canCall ? undefined : calling.line === "not_configured" ? "Calling from the browser is not set up yet" : undefined}
            // With several lines, a call back goes out on the line of this call, so the person sees the number they know.
            onClick={() => startCall(call.from ?? "", several ? (call.line?.id ?? null) : null)}
          >
            <Icon name="phone" size={18} /> {several && call.line ? `Call back from ${call.line.name}` : "Call back"}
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
        {suggestion && !saving ? (
          <button type="button" className="btn" onClick={() => setSaving(true)}>
            <Icon name="contactAdd" size={18} /> Save contact
          </button>
        ) : null}
        {blockFirst ? voicemailButton : null}
        {blockFirst ? null : blockButton}
        {blockFirst ? null : voicemailButton}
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
      {detail?.blocked ? (
        <p className="action-note" role="status">
          <Icon name="blocked" size={16} /> This number is blocked: its calls are declined at once, with no voicemail.
        </p>
      ) : onVoicemailList ? (
        <p className="action-note quiet-note" role="status">
          <Icon name="voicemailOnly" size={16} /> This number goes straight to voicemail: {capitalize(assistant)} does not answer it.
        </p>
      ) : null}
      {saving && detail ? <SaveContact call={detail} onDone={() => setSaving(false)} /> : null}

      {call.booking ? (
        <section className="card meeting-card" aria-labelledby="meet-h">
          <div className="card-head">
            <h2 id="meet-h">{call.booking.status === "pending" ? `Meeting ${assistant} proposed` : "Meeting"}</h2>
            <a href={hrefFor({ name: "meetings" })} onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              go({ name: "meetings" });
            }}>
              All meetings
            </a>
          </div>
          <BookingCard booking={call.booking} />
        </section>
      ) : null}

      {detail ? <DetailBody call={detail} title={title} /> : <DetailSkeleton />}
      <OtherCalls id={call.id} from={call.from} />
    </article>
  );
}

/** The caller's other calls, so a repeat caller's story is one tap away. */
function OtherCalls({ id, from }: { id: string; from: string | null }) {
  const { assistant } = useHub();
  const others = useOtherCalls(id, from);
  if (others.length === 0) return null;
  return (
    <section className="card" aria-labelledby="others-h">
      <h2 id="others-h">
        {others.length === 1 ? "1 other call from this number" : `${others.length} other calls from this number`}
      </h2>
      <ul className="others">
        {others.slice(0, 5).map((c) => (
          <li key={c.id}>
            <a href={hrefFor({ name: "call", id: c.id })} onClick={(e) => openCall(e, c.id)}>
              <span className="others-when">{fullTime(c.startedAt)}</span>
              <span className="others-what">{c.gist ?? kindWithType(c, assistant)}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function DetailBody({ call, title }: { call: Detail; title: string }) {
  const { api, assistant } = useHub();
  const why = whyWords(call, assistant);
  return (
    <>
      <RouteTrace call={call} />
      {why ? <p className="why trace-why">{why}</p> : null}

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
          {call.kind === "voicemail" ? <VoicemailText call={call} /> : null}
        </section>
      ) : null}

      <Summary call={call} />

      {call.kind === "assistant" || call.transcript.length > 0 ? (
        <section className="card" aria-labelledby="tr-h">
          <h2 id="tr-h">Conversation</h2>
          <Transcript call={call} />
        </section>
      ) : null}
    </>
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
