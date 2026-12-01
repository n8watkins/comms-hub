// The two number lists. "Blocked": calls are declined at once, with no voicemail and no cost; the same
// list the signed email links change. "Voicemail only": calls skip the assistant and go straight to
// voicemail, so the message still arrives (voicemail_numbers). A number is on one list at a time:
// putting it on one takes it off the other, as the Worker does. When the Worker has no voicemail list
// yet, only the block list shows.
//
// Taking a number off a list is undone in place: its row stays, says what changed, and offers to put
// it back, until the owner leaves the screen.

import { useState, type FormEvent } from "react";
import type { BlockedNumber } from "../api/types";
import { useResource, type ResourceState } from "../app/data";
import { useHub } from "../app/hub";
import { ago, dialable, dollars, formatPhone } from "../lib/format";
import { go, hrefFor, type ScreenList } from "../lib/router";
import { capitalize } from "../lib/words";
import { Empty, ListSkeleton, Notice } from "../ui/bits";
import { Icon } from "../ui/icons";
import { useBlockActions } from "./blocking";

/** About what one call that goes straight to voicemail costs (the Worker's VOICEMAIL_CALL_CENTS). */
const VOICEMAIL_CALL_CENTS = 1;

function ListSwitch({ list }: { list: ScreenList }) {
  const lists: Array<[ScreenList, string]> = [
    ["blocked", "Blocked"],
    ["voicemail", "Voicemail only"],
  ];
  return (
    <nav className="seg seg-wide" aria-label="Number lists">
      {lists.map(([id, label]) => (
        <a
          key={id}
          href={hrefFor({ name: "blocked", list: id })}
          aria-current={id === list ? "page" : undefined}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            go({ name: "blocked", list: id }, { replace: true });
          }}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}

interface ListWords {
  lede: string;
  add: string;
  icon: "blocked" | "voicemailOnly";
  remove: string;
  removed: string;
  putBack: string;
  emptyTitle: string;
  emptyText: string;
  verb: string;
}

function rowLine(b: BlockedNumber, verb: string): string {
  return (
    [b.note, `${verb} ${ago(b.createdAt)}`, b.calls > 0 ? `${b.calls} ${b.calls === 1 ? "call" : "calls"} since, last ${ago(b.lastCallAt)}` : null]
      .filter((s): s is string => Boolean(s))
      .map((s) => capitalize(s.replace(/\.$/, "")))
      .join(". ") + "."
  );
}

/** One list: the add form, its numbers, and in-place undo for a number just taken off. */
function NumberList({
  words,
  res,
  add,
  remove,
  busy,
}: {
  words: ListWords;
  res: Pick<ResourceState<BlockedNumber[] | null>, "data" | "error" | "reload">;
  add: (number: string, note: string | null, then: () => void) => void;
  remove: (number: string, then: () => void) => void;
  busy: boolean;
}) {
  const { online } = useHub();
  const [number, setNumber] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Numbers just taken off, shown where they were with a way to put them back.
  const [removed, setRemoved] = useState<BlockedNumber[]>([]);
  const id = words.icon === "blocked" ? "block" : "vm";
  const forget = (n: string) => setRemoved((r) => r.filter((x) => x.number !== n));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const e164 = dialable(number);
    if (!e164) {
      setError("Enter a full number with its area code, such as (555) 555-0142.");
      return;
    }
    setError(null);
    add(e164, note.trim() || null, () => {
      setNumber("");
      setNote("");
      forget(e164);
    });
  };

  const listed = res.data ?? [];
  const rows = [
    ...listed.map((b) => ({ b, gone: false })),
    ...removed.filter((r) => !listed.some((b) => b.number === r.number)).map((b) => ({ b, gone: true })),
  ].sort((x, y) => y.b.createdAt.localeCompare(x.b.createdAt));

  return (
    <>
      <p className="lede">{words.lede}</p>
      <form className="card add-form" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor={`${id}-number`}>Number</label>
          <input
            id={`${id}-number`}
            className="num"
            inputMode="tel"
            autoComplete="off"
            placeholder="(555) 555-0142"
            value={number}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-err` : undefined}
            onChange={(e) => setNumber(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-note`}>Note (optional)</label>
          <input id={`${id}-note`} maxLength={120} placeholder="Why it is on this list" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <button type="submit" className="btn btn-primary" disabled={!online || busy}>
          <Icon name={words.icon} size={18} /> {words.add}
        </button>
        {error ? (
          <p id={`${id}-err`} className="field err" role="alert">
            {error}
          </p>
        ) : null}
      </form>
      {res.error && res.data ? <Notice tone="error">{res.error.message}</Notice> : null}
      {res.data === null ? (
        res.error ? (
          <Empty
            icon={words.icon}
            title="The list could not be loaded"
            action={
              <button type="button" className="btn" onClick={res.reload}>
                Try again
              </button>
            }
          >
            {res.error.message}
          </Empty>
        ) : (
          <ListSkeleton rows={3} label="Loading the list" />
        )
      ) : rows.length === 0 ? (
        <Empty icon={words.icon} title={words.emptyTitle}>
          {words.emptyText}
        </Empty>
      ) : (
        <section className="card" aria-labelledby={`${id}-h`}>
          <h2 id={`${id}-h`}>
            {listed.length} {listed.length === 1 ? "number" : "numbers"}
          </h2>
          <ul className="rows">
            {rows.map(({ b, gone }) => (
              <li key={b.number} className={gone ? "gone" : undefined}>
                <div className="row-text">
                  <div className="primary num">{formatPhone(b.number)}</div>
                  <div className="secondary" role={gone ? "status" : undefined}>
                    {gone ? words.removed : rowLine(b, words.verb)}
                  </div>
                </div>
                {gone ? (
                  <button type="button" className="btn" disabled={busy || !online} onClick={() => add(b.number, b.note, () => forget(b.number))}>
                    {words.putBack}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || !online}
                    aria-label={`${words.remove}, ${formatPhone(b.number)}`}
                    onClick={() => remove(b.number, () => setRemoved((r) => [...r.filter((x) => x.number !== b.number), b]))}
                  >
                    {words.remove}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function BlockedList({ res, reloadOther }: { res: ResourceState<BlockedNumber[]>; reloadOther: () => void }) {
  const actions = useBlockActions(() => {
    res.reload();
    reloadOther();
  });
  return (
    <NumberList
      words={{
        lede: "Calls from these numbers are declined at once: no ringing, no voicemail and no cost. Changes apply to the next call.",
        add: "Block number",
        icon: "blocked",
        remove: "Unblock",
        removed: "Unblocked. Calls from it ring through again.",
        putBack: "Block again",
        emptyTitle: "No blocked numbers",
        emptyText: "Block a number here, from a call, or with the link in a call email.",
        verb: "blocked",
      }}
      res={res}
      add={(n, note, then) => actions.block(n, note, then)}
      remove={(n, then) => actions.unblock(n, then)}
      busy={actions.busy}
    />
  );
}

function VoicemailList({ res, reloadOther }: { res: ResourceState<BlockedNumber[] | null>; reloadOther: () => void }) {
  const { api, assistant, toast, reportError, bumpHistory } = useHub();
  const [busy, setBusy] = useState(false);
  const name = capitalize(assistant);
  const act = (work: Promise<void>, done: string, failed: string, then: () => void) => {
    setBusy(true);
    work.then(
      () => {
        setBusy(false);
        res.reload();
        reloadOther();
        bumpHistory();
        then();
        toast(done);
      },
      (error: unknown) => {
        setBusy(false);
        reportError(error);
        toast(error instanceof Error && error.message ? error.message : failed, { tone: "error" });
      },
    );
  };
  return (
    <NumberList
      words={{
        lede: `Calls from these numbers skip ${name} and go straight to your voicemail: you still get the message, for about ${dollars(VOICEMAIL_CALL_CENTS)} a call. A number is on one list at a time.`,
        add: "Send to voicemail",
        icon: "voicemailOnly",
        remove: `Let ${name} answer`,
        removed: `${name} answers this number again.`,
        putBack: "Send to voicemail",
        emptyTitle: "No numbers here yet",
        emptyText: `Numbers you send straight to voicemail appear here. ${name} does not answer them.`,
        verb: "added",
      }}
      res={res}
      add={(n, note, then) => act(api.addToVoicemailList(n, note ?? undefined), `${formatPhone(n)} goes straight to voicemail now.`, `Could not add ${formatPhone(n)}. Nothing changed.`, then)}
      remove={(n, then) => act(api.removeFromVoicemailList(n), `${name} answers ${formatPhone(n)} again.`, `Could not change ${formatPhone(n)}. Nothing changed.`, then)}
      busy={busy}
    />
  );
}

export function BlockedScreen({ list }: { list: ScreenList }) {
  const { api } = useHub();
  const vm = useResource("voicemail-list", () => api.voicemailList());
  const blocked = useResource("blocked", () => api.blocked());
  // Only a list the server answered with shows the switch: a Worker without one never flashes it.
  const hasVoicemailList = Array.isArray(vm.data);
  const shown: ScreenList = hasVoicemailList ? list : "blocked";
  return (
    <div className="single-pane">
      <h1>{hasVoicemailList ? "Call screening" : "Blocked numbers"}</h1>
      {hasVoicemailList ? <ListSwitch list={shown} /> : null}
      {shown === "blocked" ? <BlockedList res={blocked} reloadOther={vm.reload} /> : <VoicemailList res={vm} reloadOther={blocked.reload} />}
    </div>
  );
}
