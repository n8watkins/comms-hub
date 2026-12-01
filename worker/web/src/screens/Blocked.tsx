// The block list: numbers whose calls are declined without ringing. The same list the signed email links
// change, so it is always in step with them.

import { useState, type FormEvent } from "react";
import { useResource } from "../app/data";
import { useHub } from "../app/hub";
import { ago, dialable, formatPhone } from "../lib/format";
import { Empty, ListSkeleton, Notice } from "../ui/bits";
import { Icon } from "../ui/icons";
import { useBlockActions } from "./blocking";

export function BlockedScreen() {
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
    <div className="single-pane">
      <h1>Blocked numbers</h1>
      <p className="lede">Calls from these numbers are declined without ringing and cost nothing. Changes apply to the next call.</p>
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
          <p id="block-err" className="field err" role="alert" style={{ gridColumn: "1 / -1" }}>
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
                <div style={{ minWidth: 0 }}>
                  <div className="primary num">{formatPhone(b.number)}</div>
                  <div className="secondary">
                    {[b.note, `blocked ${ago(b.createdAt)}`, b.calls > 0 ? `${b.calls} ${b.calls === 1 ? "call" : "calls"}, last ${ago(b.lastCallAt)}` : null].filter(Boolean).join(". ")}
                  </div>
                </div>
                <button type="button" className="btn" onClick={() => actions.unblock(b.number)} disabled={actions.busy || !online}>
                  Unblock
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
