// The call list: every call newest first, grouped by day, with filters. Rows say who, what kind of call,
// flags, when and how long at a glance; the whole row opens the call.

import type { MouseEvent } from "react";
import type { CallFilter, CallListItem } from "../api/types";
import { useCallList } from "../app/data";
import { useHub } from "../app/hub";
import { ago, clockTime, dayHeading, dayKey, durationWords, formatDuration, listTime } from "../lib/format";
import { go, hrefFor, navigate } from "../lib/router";
import { callerSubParts, callerTitle, kindLabel, kindWithType } from "../lib/words";
import { Empty, Flags, KindGlyph, ListSkeleton, Notice } from "../ui/bits";
import type { IconName } from "../ui/icons";

const FILTERS: Array<{ id: CallFilter; label: string; swatch?: string }> = [
  { id: "all", label: "All" },
  { id: "missed", label: "Missed and voicemail", swatch: "var(--voicemail)" },
  { id: "assistant", label: "Assistant", swatch: "var(--assistant)" },
  { id: "human", label: "You answered", swatch: "var(--human)" },
  { id: "flagged", label: "Flagged", swatch: "var(--blocked)" },
  { id: "blocked", label: "Blocked", swatch: "var(--missed)" },
];

const EMPTY: Record<CallFilter, { icon: IconName; title: string; text: string }> = {
  all: { icon: "calls", title: "No calls yet", text: "Calls to your line appear here as soon as they end, with who called and what they wanted." },
  missed: { icon: "voicemail", title: "Nothing missed", text: "Calls that went to voicemail, with or without a message, appear here." },
  voicemail: { icon: "voicemail", title: "No voicemail", text: "Messages callers leave appear here, ready to play." },
  assistant: { icon: "assistant", title: "No assistant calls", text: "Calls your assistant answers appear here with a summary and the transcript." },
  human: { icon: "human", title: "No calls answered by you", text: "Calls you pick up in the app or on your cell appear here." },
  flagged: { icon: "flag", title: "Nothing flagged", text: "Calls your assistant marks as sales, spam, urgent or unusual appear here." },
  blocked: { icon: "blocked", title: "No blocked calls", text: "Calls from numbers on your block list are declined without being answered, and appear here." },
};

/** Opens a call with pushState so Back returns to the list; keeps Ctrl or Cmd click as a new tab. */
export function openCall(e: MouseEvent<HTMLAnchorElement>, id: string): void {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  go({ name: "call", id });
}

export function CallRow({ call, selected }: { call: CallListItem; selected: boolean }) {
  const { assistant } = useHub();
  const title = callerTitle(call);
  const sub = callerSubParts(call);
  const length = call.kind === "voicemail" ? call.recordingSecs : call.durationSecs;
  const kind = kindLabel(call.kind, assistant);
  return (
    <a
      className={`call-row kind-${call.kind}`}
      href={hrefFor({ name: "call", id: call.id })}
      aria-current={selected ? "page" : undefined}
      onClick={(e) => openCall(e, call.id)}
      aria-label={`${title}, ${kind}, ${listTime(call.startedAt)}${length ? `, ${durationWords(length)}` : ""}${call.flags.length ? `, flagged ${call.flags.map((f) => f.label).join(", ")}` : ""}`}
    >
      <KindGlyph kind={call.kind} />
      <div className="row-main">
        <div className="row-name">
          <strong>{title}</strong>
        </div>
        {sub.org || sub.tel ? (
          <div className="row-sub">
            {sub.org ? (
              <span className="org" title={sub.org}>
                {sub.tel ? `${sub.org},` : sub.org}
              </span>
            ) : null}
            {sub.tel ? <span className="tel num">{sub.tel}</span> : null}
          </div>
        ) : null}
        <span className="row-kind">{kindWithType(call, assistant)}</span>
        {call.gist ? <p className="row-gist">{call.gist}</p> : null}
        <Flags flags={call.flags} limit={2} />
      </div>
      <div className="row-meta">
        <div className="time num">{clockTime(call.startedAt)}</div>
        {length ? <div className="num">{formatDuration(length)}</div> : null}
      </div>
    </a>
  );
}

function group(calls: CallListItem[]): Array<{ key: string; heading: string; calls: CallListItem[] }> {
  const groups: Array<{ key: string; heading: string; calls: CallListItem[] }> = [];
  for (const c of calls) {
    const key = dayKey(c.startedAt);
    const last = groups[groups.length - 1];
    if (last?.key === key) last.calls.push(c);
    else groups.push({ key, heading: dayHeading(c.startedAt), calls: [c] });
  }
  return groups;
}

export function CallsPane({ filter, selectedId }: { filter: CallFilter; selectedId: string | null }) {
  const list = useCallList(filter);
  const { online } = useHub();
  const empty = EMPTY[filter];
  return (
    <>
      <div className="pane-head">
        <h1>Calls</h1>
        <nav className="chips" aria-label="Filter calls">
          {FILTERS.map((f) => (
            <a
              key={f.id}
              className="chip"
              href={hrefFor({ name: "calls", filter: f.id })}
              aria-current={f.id === filter ? "true" : undefined}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey) return;
                e.preventDefault();
                navigate(hrefFor({ name: "calls", filter: f.id }), { replace: true });
              }}
            >
              {f.swatch ? <span className="swatch" style={{ background: f.swatch }} /> : null}
              {f.label}
            </a>
          ))}
        </nav>
      </div>
      {!online && list.calls ? (
        <Notice icon="offline">
          You are offline. These calls are from {ago(list.updatedAt)}; new calls appear when you are back online.
        </Notice>
      ) : list.error && list.calls ? (
        <Notice
          tone="error"
          action={
            <button type="button" className="btn" onClick={list.reload}>
              Retry
            </button>
          }
        >
          {list.error} Showing the calls from {ago(list.updatedAt)}.
        </Notice>
      ) : null}
      {list.calls === null ? (
        list.error ? (
          <Empty
            icon={online ? "calls" : "offline"}
            title={online ? "Calls could not be loaded" : "You are offline"}
            action={
              <button type="button" className="btn" onClick={list.reload}>
                Try again
              </button>
            }
          >
            {online ? list.error : "Your calls appear as soon as you are back online."}
          </Empty>
        ) : (
          <ListSkeleton />
        )
      ) : list.calls.length === 0 ? (
        <Empty icon={empty.icon} title={empty.title}>
          {empty.text}
        </Empty>
      ) : (
        <>
          {group(list.calls).map((g) => (
            <section key={g.key} aria-label={g.heading}>
              <h2 className="day">{g.heading}</h2>
              <ul className="call-list">
                {g.calls.map((c) => (
                  <li key={c.id}>
                    <CallRow call={c} selected={c.id === selectedId} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <div className="list-foot">
            {list.nextCursor ? (
              <button type="button" className="btn" onClick={list.loadMore} disabled={list.loadingMore}>
                {list.loadingMore ? "Loading..." : "Show older calls"}
              </button>
            ) : null}
          </div>
        </>
      )}
    </>
  );
}
