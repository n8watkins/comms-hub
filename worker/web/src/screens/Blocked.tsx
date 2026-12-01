// Screening lists. "Blocked": numbers whose calls are declined at once, with no voicemail and no cost;
// the same list the signed email links change, so it is always in step with them. "Straight to
// voicemail": numbers that skip the assistant but can still leave a message (planned on the server; shown
// as coming soon until the Worker has it).

import { useState, type FormEvent } from "react";
import { useResource } from "../app/data";
import { useHub } from "../app/hub";
import { ago, dialable, formatPhone } from "../lib/format";
import { go, hrefFor, type ScreenList } from "../lib/router";
import { Empty, ListSkeleton, Notice } from "../ui/bits";
import { Icon } from "../ui/icons";
import { capitalize } from "../lib/words";
import { useBlockActions } from "./blocking";

const LISTS: Array<{ id: ScreenList; label: string }> = [
  { id: "blocked", label: "Blocked" },
  { id: "voicemail", label: "Voicemail only" },
];

function ListSwitch({ list }: { list: ScreenList }) {
  return (
    <nav className="seg seg-wide" aria-label="Screening lists">
      {LISTS.map((l) => (
        <a
          key={l.id}
          href={hrefFor({ name: "blocked", list: l.id })}
          aria-current={l.id === list ? "page" : undefined}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            go({ name: "blocked", list: l.id }, { replace: true });
          }}
        >
          {l.label}
        </a>
      ))}
    </nav>
  );
}

function BlockedList() {
  const { api, online } = useHub();
  const res = useResource("blocked", () => api.blocked());
  const actions = useBlockActions(res.reload);
  const [number, setNumber] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const e164 = dialable(number);
    if (!e164) {
      setError("Enter a full number with its area code, such as (555) 555-0142.");
      return;
    }
    setError(null);
    actions.block(e164, note.trim() || null);
    setNumber("");
    setNote("");
  };

  return (
    <>
      <p className="lede">Calls from these numbers are declined at once: no ringing, no voicemail and no cost. Changes apply to the next call.</p>
      <form className="card add-form" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="block-number">Number</label>
          <input
            id="block-number"
            className="num"
            inputMode="tel"
            autoComplete="off"
            placeholder="(555) 555-0142"
            value={number}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "block-err" : undefined}
            onChange={(e) => setNumber(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="block-note">Note (optional)</label>
          <input id="block-note" maxLength={120} placeholder="Why you blocked it" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <button type="submit" className="btn btn-primary" disabled={!online || actions.busy}>
          <Icon name="blocked" size={18} /> Block number
        </button>
        {error ? (
          <p id="block-err" className="field err" role="alert">
            {error}
          </p>
        ) : null}
      </form>
      {res.error && res.data ? <Notice tone="error">{res.error.message}</Notice> : null}
      {res.data === null ? (
        res.error ? (
          <Empty
            icon="blocked"
            title="The block list could not be loaded"
            action={
              <button type="button" className="btn" onClick={res.reload}>
                Try again
              </button>
            }
          >
            {res.error.message}
          </Empty>
        ) : (
          <ListSkeleton rows={3} label="Loading blocked numbers" />
        )
      ) : res.data.length === 0 ? (
        <Empty icon="blocked" title="No blocked numbers">
          Block a number here, from a call, or with the link in a call email.
        </Empty>
      ) : (
        <section className="card" aria-labelledby="blocked-h">
          <h2 id="blocked-h">
            {res.data.length} {res.data.length === 1 ? "number" : "numbers"}
          </h2>
          <ul className="rows">
            {res.data.map((b) => (
              <li key={b.number}>
                <div className="row-text">
                  <div className="primary num">{formatPhone(b.number)}</div>
                  <div className="secondary">
                    {[b.note, `Blocked ${ago(b.createdAt)}`, b.calls > 0 ? `${b.calls} ${b.calls === 1 ? "call" : "calls"} since, last ${ago(b.lastCallAt)}` : null]
                      .filter(Boolean)
                      .map((s) => capitalize(String(s).replace(/\.$/, "")))
                      .join(". ")}
                    .
                  </div>
                </div>
                <button type="button" className="btn" onClick={() => actions.unblock(b.number)} disabled={actions.busy || !online} aria-label={`Unblock ${formatPhone(b.number)}`}>
                  Unblock
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function VoicemailOnlyList() {
  const { api } = useHub();
  const res = useResource("voicemail-only", () => api.voicemailOnly());
  return (
    <>
      <p className="lede">Calls from these numbers skip the assistant and go straight to your voicemail: no assistant time spent, and you still get their message.</p>
      {res.data === null && !res.loading && !res.error ? (
        <Empty icon="voicemailOnly" title="Coming in a server update">
          This list needs a change on the server first. Until then, block a number to decline its calls, or let the assistant answer.
        </Empty>
      ) : res.loading ? (
        <ListSkeleton rows={2} label="Loading the list" />
      ) : res.error ? (
        <Notice tone="error">{res.error.message}</Notice>
      ) : res.data && res.data.length === 0 ? (
        <Empty icon="voicemailOnly" title="No numbers here yet">
          Numbers you send straight to voicemail appear here.
        </Empty>
      ) : (
        <section className="card" aria-label="Numbers sent straight to voicemail">
          <ul className="rows">
            {(res.data ?? []).map((b) => (
              <li key={b.number}>
                <div className="row-text">
                  <div className="primary num">{formatPhone(b.number)}</div>
                  <div className="secondary">{[b.note, `Added ${ago(b.createdAt)}`].filter(Boolean).join(". ")}</div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function BlockedScreen({ list }: { list: ScreenList }) {
  return (
    <div className="single-pane">
      <h1>Screening</h1>
      <ListSwitch list={list} />
      {list === "blocked" ? <BlockedList /> : <VoicemailOnlyList />}
    </div>
  );
}
