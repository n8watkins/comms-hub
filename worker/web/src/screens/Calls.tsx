// The call list: every call newest first, grouped by day, with filters and a search. Rows say who (and
// whether they are in the contacts), what kind of call, flags, when and how long at a glance; new calls
// are marked until opened. The whole row opens the call. Meetings are not shown here: they have their
// own page, and a call's page links to its meeting.

import { useDeferredValue, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { CallFilter, CallListItem } from "../api/types";
import { useCallList, usePrefetchCall } from "../app/data";
import { useHub } from "../app/hub";
import { lineWords, useLines } from "../app/lines";
import { LineMark } from "../ui/LineMark";
import { ago, clockTime, dayHeading, dayKey, durationWords, formatDuration, formatPhone, listTime } from "../lib/format";
import { go, hrefFor, navigate } from "../lib/router";
import { callerSubParts, callerTitle, flagsOf, kindLabel, kindWithType, shownKind } from "../lib/words";
import { Empty, Flags, KindGlyph, ListSkeleton, Notice } from "../ui/bits";
import { Icon, type IconName } from "../ui/icons";

const FILTERS: Array<{ id: CallFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "missed", label: "Missed and voicemail" },
  { id: "assistant", label: "Assistant" },
  { id: "human", label: "You answered" },
  { id: "flagged", label: "Flagged" },
  { id: "blocked", label: "Blocked" },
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

/** The words of a row for a search: who, organization, number in both forms, the gist and the flags. */
export function searchText(call: CallListItem): string {
  return [callerTitle(call), call.name, call.organization, call.contact?.organization, call.from, formatPhone(call.from), call.gist, ...call.flags.map((f) => f.label)]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/** A call matches when every word of the query appears in it; digits also match the number without punctuation. */
export function matches(call: CallListItem, query: string): boolean {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = searchText(call);
  const digits = (call.from ?? "").replace(/\D/g, "");
  return words.every((w) => text.includes(w) || (/^\d+$/.test(w.replace(/\D/g, "")) && w.replace(/\D/g, "").length >= 3 && digits.includes(w.replace(/\D/g, ""))));
}

export function CallRow({ call, selected }: { call: CallListItem; selected: boolean }) {
  const { assistant } = useHub();
  const { several } = useLines();
  const prefetch = usePrefetchCall();
  const title = callerTitle(call);
  const sub = callerSubParts(call);
  const length = call.kind === "voicemail" ? call.recordingSecs : call.durationSecs;
  const kind = kindLabel(call.kind, assistant);
  const unseen = call.seen === false;
  const flags = flagsOf(call);
  return (
    <a
      className={`call-row${unseen ? " unseen" : ""}`}
      href={hrefFor({ name: "call", id: call.id })}
      aria-current={selected ? "page" : undefined}
      onClick={(e) => openCall(e, call.id)}
      // A finger or pointer on the row: fetch the call now, so it is ready when the tap lands.
      onPointerDown={() => prefetch(call.id)}
      onPointerEnter={(e) => e.pointerType === "mouse" && prefetch(call.id)}
      onFocus={() => prefetch(call.id)}
      aria-label={[
        // The name comes first, as it reads on screen, so a voice command with the name finds the row.
        title,
        unseen ? "new" : null,
        call.contact ? "in your contacts" : null,
        kind,
        several && call.line ? `on ${call.line.name}` : null,
        listTime(call.startedAt),
        length ? durationWords(length) : null,
        flags.length ? `flagged ${flags.map((f) => f.label).join(", ")}` : null,
      ]
        .filter(Boolean)
        .join(", ")}
    >
      <KindGlyph kind={shownKind(call)} />
      <div className="row-main">
        <div className="row-name">
          <strong>{title}</strong>
          {call.contact ? (
            <span className="in-contacts" title="In your Google contacts">
              <Icon name="contact" size={15} />
            </span>
          ) : null}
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
        <span className="row-kind">
          {several && call.line ? <LineMark line={call.line} /> : null}
          {kindWithType(call, assistant)}
        </span>
        {call.gist ? <p className="row-gist">{call.gist}</p> : null}
        <Flags flags={flags} limit={2} />
      </div>
      <div className="row-meta">
        <div className="time num">{clockTime(call.startedAt)}</div>
        {length ? <div className="num">{formatDuration(length)}</div> : null}
        <div className="row-marks">
          {/* A flagged call is marked in the right column too, so it stands out while scanning. */}
          {flags.length ? (
            <span className="flag-mark" aria-hidden="true">
              <Icon name="flag" size={15} />
            </span>
          ) : null}
          {unseen ? <span className="unseen-dot" aria-hidden="true" /> : null}
        </div>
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

/** The search field: "/" focuses it from anywhere on the call list (desktop). */
function SearchField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (document.querySelector("[aria-modal='true']")) return;
      e.preventDefault();
      ref.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="search">
      <Icon name="search" size={18} />
      <label htmlFor="call-search" className="sr-only">
        Search calls
      </label>
      <input
        ref={ref}
        id="call-search"
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        placeholder="Search calls"
        aria-keyshortcuts="/"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.stopPropagation();
            onChange("");
          }
        }}
      />
      {value ? (
        <button type="button" className="search-clear" aria-label="Clear" onClick={() => onChange("")}>
          <Icon name="close" size={16} />
        </button>
      ) : null}
    </div>
  );
}

/** All lines, or one: shown only when the account has more than one line. */
function LineFilter({ filter, line }: { filter: CallFilter; line: string | null }) {
  const { all, several } = useLines();
  if (!several) return null;
  const options: Array<{ id: string | null; label: ReactNode; words: string }> = [
    { id: null, label: "All lines", words: "All lines" },
    ...all.map((l) => ({ id: l.id, label: <LineMark line={l} named />, words: lineWords(l) })),
  ];
  return (
    <nav className="chip-group line-chips" aria-label="Show calls on">
      {options.map((o) => {
        const view = { name: "calls" as const, filter, ...(o.id ? { line: o.id } : {}) };
        return (
          <a
            key={o.id ?? "all"}
            className="chip"
            href={hrefFor(view)}
            aria-current={o.id === line ? "true" : undefined}
            aria-label={o.words}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              navigate(hrefFor(view), { replace: true });
            }}
          >
            {o.label}
          </a>
        );
      })}
    </nav>
  );
}

export function CallsPane({ filter, line = null, selectedId }: { filter: CallFilter; line?: string | null; selectedId: string | null }) {
  const { several, byId } = useLines();
  // A line filter from a link stays in the address, but with one line (or an unknown line) every call is shown.
  const shownLine = several && byId(line) ? line : null;
  const list = useCallList(filter, shownLine);
  const { online } = useHub();
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const empty = EMPTY[filter];
  const shown = list.calls?.filter((c) => matches(c, deferred)) ?? null;
  const filterLabel = FILTERS.find((f) => f.id === filter)?.label ?? "All";
  return (
    <>
      <div className="pane-head">
        <h1>Calls</h1>
        <SearchField value={query} onChange={setQuery} />
        {/* One chip row (it scrolls on a phone): the kinds, then, with several lines, the lines. */}
        <div className="chips">
          <nav className="chip-group" aria-label="Filter calls">
            {FILTERS.map((f) => (
              <a
                key={f.id}
                className="chip"
                href={hrefFor({ name: "calls", filter: f.id, ...(shownLine ? { line: shownLine } : {}) })}
                aria-current={f.id === filter ? "true" : undefined}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey) return;
                  e.preventDefault();
                  navigate(hrefFor({ name: "calls", filter: f.id, ...(shownLine ? { line: shownLine } : {}) }), { replace: true });
                }}
              >
                {f.label}
              </a>
            ))}
          </nav>
          <LineFilter filter={filter} line={shownLine} />
        </div>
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
      {shown === null ? (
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
      ) : shown.length === 0 ? (
        deferred ? (
          <Empty
            icon="search"
            title={`Nothing matches "${deferred.trim()}"`}
            action={
              <button type="button" className="btn" onClick={() => setQuery("")}>
                Clear the search
              </button>
            }
          >
            {filter === "all" ? "The search covers the calls loaded here: names, numbers, companies and what callers wanted." : `The search looks in ${filterLabel.toLowerCase()} only.`}
          </Empty>
        ) : (
          <Empty icon={empty.icon} title={empty.title}>
            {empty.text}
          </Empty>
        )
      ) : (
        <>
          {deferred ? (
            <p className="search-count" role="status">
              {shown.length} {shown.length === 1 ? "call matches" : "calls match"}
            </p>
          ) : null}
          {group(shown).map((g) => (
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
