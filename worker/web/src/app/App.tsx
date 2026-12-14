// The app shell: navigation (a rail on desktop, tabs on a phone), the current view, the in-call bar and
// incoming sheet that stay above every view, and the signed-out and error screens. Every destination,
// Settings included, is a page; the only overlays are the incoming call, the in-call bar and the
// microphone prompt. Calls and Settings share one layout: a list pane and the open item beside it on a
// desktop, the list or the item on a phone.

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { useCalling, useHub } from "./hub";
import { useCallList, usePrefetch } from "./data";
import { back, currentRoute, go, hrefFor, useRoute, type View } from "../lib/router";
import { CallsPane } from "../screens/Calls";
import { CallDetailPane, NoCallSelected } from "../screens/CallDetail";
import { VoicemailScreen } from "../screens/Voicemail";
import { BlockedScreen } from "../screens/Blocked";
import { KeypadScreen } from "../screens/Keypad";
import { MeetingsScreen, usePendingCount } from "../screens/booking";
import { SECTION_INFO, SettingsNav, SettingsPanel } from "../screens/Settings";
import { CallBar, IncomingSheet, MicPrompt } from "../screens/calling";
import { Empty, Toasts } from "../ui/bits";
import { Icon, type IconName } from "../ui/icons";
import { BRAND_NAME, BrandIcon } from "../ui/Brand";

type Dest = "calls" | "voicemail" | "keypad" | "blocked" | "settings";

const DESTS: Array<{ id: Dest; label: string; icon: IconName; view: View }> = [
  { id: "calls", label: "Calls", icon: "calls", view: { name: "calls", filter: "all" } },
  { id: "voicemail", label: "Voicemail", icon: "voicemail", view: { name: "voicemail" } },
  { id: "keypad", label: "Keypad", icon: "keypad", view: { name: "keypad", number: "" } },
  // Screening holds both number lists: blocked, and straight to voicemail.
  { id: "blocked", label: "Screening", icon: "blocked", view: { name: "blocked", list: "blocked" } },
  { id: "settings", label: "Settings", icon: "settings", view: { name: "settings", section: null } },
];

function destOf(view: View): Dest | null {
  if (view.name === "calls" || view.name === "call") return "calls";
  if (view.name === "voicemail" || view.name === "keypad" || view.name === "blocked" || view.name === "settings") return view.name;
  return null;
}

/** The screen a view shows, for scroll memory: filters of the call list are the same screen. */
function screenKey(view: View): string {
  if (view.name === "call") return `call:${view.id}`;
  if (view.name === "settings") return `settings:${view.section ?? ""}`;
  return view.name;
}

function link(view: View) {
  return (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    go(view);
  };
}

function titleOf(view: View): string {
  switch (view.name) {
    case "calls":
      return "Calls";
    case "call":
      return "Call";
    case "voicemail":
      return "Voicemail";
    case "meetings":
      return "Meetings";
    case "blocked":
      return "Screening";
    case "keypad":
      return "Keypad";
    case "settings":
      return view.section ? SECTION_INFO[view.section].label : "Settings";
    case "notFound":
      return "Not found";
  }
}

function LineChip() {
  const calling = useCalling();
  const words: Record<typeof calling.line, string> = {
    idle: "Starting",
    connecting: "Connecting",
    ready: "Ready",
    offline: "Offline",
    error: "Problem",
    not_configured: "Calls off",
  };
  return (
    <a
      className="line-chip"
      href={hrefFor({ name: "settings", section: "calling" })}
      onClick={link({ name: "settings", section: "calling" })}
      aria-label={`Browser calling: ${words[calling.line]}. Open calling settings.`}
    >
      <span className={`line-dot ${calling.line}`} aria-hidden="true" />
      {words[calling.line]}
    </a>
  );
}

/**
 * The way to Meetings from every phone screen: a calendar in the top bar with the number of holds
 * waiting for a decision. Hidden when the server reports no meetings.
 */
function MeetingsButton({ count, current }: { count: number | null; current: boolean }) {
  if (count === null) return null;
  const label = count === 0 ? "Meetings" : `Meetings, ${count} to confirm`;
  return (
    <a className="meetings-btn" href={hrefFor({ name: "meetings" })} onClick={link({ name: "meetings" })} aria-label={label} aria-current={current ? "page" : undefined}>
      <Icon name="calendar" size={22} />
      {count > 0 ? (
        <span className="badge num" aria-hidden="true">
          {count}
        </span>
      ) : null}
    </a>
  );
}

function Wordmark() {
  return (
    <a className="wordmark" href={hrefFor({ name: "calls", filter: "all" })} onClick={link({ name: "calls", filter: "all" })}>
      <BrandIcon size={32} />
      <span className="wordmark-text">
        Comms Hub
        <span className="wordmark-line">{BRAND_NAME}</span>
      </span>
    </a>
  );
}

function useScrolled(): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 4);
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return scrolled;
}

/**
 * The page scroll follows the screen: a new screen starts at its top, and coming back to the call list
 * (Back from a call, or the Calls tab) returns to where the owner was in it. A phone scrolls the window;
 * a desktop scrolls each pane, and the detail pane starts at the top for each call.
 */
function useScrollMemory(view: View, pane: RefObject<HTMLDivElement | null>): void {
  const saved = useRef(new Map<string, number>());
  const key = screenKey(view);
  const last = useRef(key);
  useEffect(() => {
    const on = () => saved.current.set(screenKey(currentRoute().view), window.scrollY);
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  useLayoutEffect(() => {
    if (last.current === key) return;
    last.current = key;
    const y = key === "calls" ? (saved.current.get(key) ?? 0) : 0;
    window.scrollTo(0, y);
    pane.current?.scrollTo(0, 0);
  }, [key, pane]);
}

/** Desktop list keys: j and k move to the next and previous call. */
function useListKeys(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== "j" && e.key !== "k")) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (document.querySelector("[aria-modal='true']")) return;
      const rows = [...document.querySelectorAll<HTMLAnchorElement>(".pane-list .call-row")];
      if (rows.length === 0) return;
      const at = rows.findIndex((r) => r.getAttribute("aria-current") === "page");
      const next = rows[at === -1 ? 0 : Math.min(rows.length - 1, Math.max(0, at + (e.key === "j" ? 1 : -1)))];
      if (!next) return;
      e.preventDefault();
      next.click();
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);
}

function NotFound() {
  return (
    <div className="single-pane">
      <Empty
        icon="calls"
        title="There is nothing at this address"
        action={
          <a className="btn btn-primary" href={hrefFor({ name: "calls", filter: "all" })} onClick={link({ name: "calls", filter: "all" })}>
            Go to calls
          </a>
        }
      >
        The link may be old or mistyped.
      </Empty>
    </div>
  );
}

function Shell() {
  const { view } = useRoute();
  const calling = useCalling();
  const scrolled = useScrolled();
  const detailPane = useRef<HTMLDivElement>(null);
  const dest = destOf(view);
  const callsPane = view.name === "calls" || view.name === "call";
  const settingsPane = view.name === "settings";
  const twoPane = callsPane || settingsPane;
  // On a phone the open item replaces its list.
  const showDetail = view.name === "call" || (view.name === "settings" && view.section !== null);
  const hasBar = calling.call !== null && calling.call.phase !== "ringing_in";
  // The call list and voicemail stay loaded on every screen: the tab badge counts new voicemail, and
  // whatever opens next is already here.
  const all = useCallList("all");
  const voicemail = useCallList("voicemail");
  const newVoicemail = voicemail.calls?.filter((c) => c.seen === false).length ?? 0;
  const pendingMeetings = usePendingCount();
  const keptIds = [...new Set([...(all.calls ?? []), ...(voicemail.calls ?? [])].map((c) => c.id))];
  usePrefetch(all.calls !== null && !all.stale, keptIds);
  useScrollMemory(view, detailPane);
  useListKeys(callsPane);

  useEffect(() => {
    // The preview keeps its one title ("Comms Hub Preview"), which its host shows.
    if (__PREVIEW__) return;
    document.title = view.name === "calls" ? "Comms Hub" : `${titleOf(view)}, Comms Hub`;
  }, [view]);

  // Escape on a call returns to its list; on a settings section, to the list of sections.
  useEffect(() => {
    if (view.name !== "call" && !(view.name === "settings" && view.section)) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("[aria-modal='true']")) return;
      const t = e.target as HTMLElement | null;
      if (t && ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return;
      if (view.name === "call") go({ name: "calls", filter: "all" });
      else if (window.matchMedia("(max-width: 1023px)").matches) back({ name: "settings", section: null });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view]);

  let content: ReactNode;
  if (twoPane) {
    content = (
      <>
        {/* One main landmark: the list, or the open item. The elements stay the same, so the list keeps
            its scroll when an item opens beside it. */}
        <div className="main pane-list" role={showDetail ? "region" : "main"} aria-label={showDetail ? (callsPane ? "Calls" : "Settings sections") : undefined}>
          {showDetail ? null : <Toasts />}
          {view.name === "calls" || view.name === "call" ? <CallsPane filter={view.name === "calls" ? view.filter : "all"} line={view.name === "calls" ? (view.line ?? null) : null} selectedId={view.name === "call" ? view.id : null} /> : null}
          {view.name === "settings" ? <SettingsNav section={view.section} /> : null}
        </div>
        <div className="main pane-detail" ref={detailPane} role={showDetail ? "main" : "region"} aria-label={showDetail ? undefined : callsPane ? "Call details" : "Settings section"}>
          {showDetail ? <Toasts /> : null}
          {view.name === "call" ? <CallDetailPane key={view.id} id={view.id} /> : null}
          {view.name === "calls" ? <NoCallSelected /> : null}
          {view.name === "settings" ? <SettingsPanel section={view.section} /> : null}
        </div>
      </>
    );
  } else {
    content = (
      <main className="main">
        <Toasts />
        {view.name === "voicemail" ? <VoicemailScreen /> : null}
        {view.name === "meetings" ? <MeetingsScreen /> : null}
        {view.name === "blocked" ? <BlockedScreen list={view.list} /> : null}
        {view.name === "keypad" ? <KeypadScreen initial={view.number} /> : null}
        {view.name === "notFound" ? <NotFound /> : null}
      </main>
    );
  }

  const backTo: { label: string; view: View } | null =
    view.name === "call"
      ? { label: "Calls", view: { name: "calls", filter: "all" } }
      : view.name === "settings" && view.section
        ? { label: "Settings", view: { name: "settings", section: null } }
        : null;

  return (
    <div className={`app${twoPane ? "" : " single"}${showDetail ? " show-detail" : ""}${hasBar ? " has-callbar" : ""}`} data-view={view.name}>
      {__PREVIEW__ ? (
        <aside className="preview-ribbon" aria-label="Preview">
          Preview with made-up calls; nothing here is real
        </aside>
      ) : null}
      <nav className="rail" aria-label="Main">
        <Wordmark />
        {DESTS.slice(0, 4).map((d) => (
          <a key={d.id} className="rail-link" href={hrefFor(d.view)} aria-current={dest === d.id ? "page" : undefined} onClick={link(d.view)}>
            <Icon name={d.icon} /> {d.label}
            {d.id === "voicemail" && newVoicemail > 0 ? (
              <>
                <span className="sr-only">, {newVoicemail} new</span>
                <span className="count num" aria-hidden="true">
                  {newVoicemail}
                </span>
              </>
            ) : null}
          </a>
        ))}
        {pendingMeetings !== null ? (
          <a className="rail-link" href={hrefFor({ name: "meetings" })} aria-current={view.name === "meetings" ? "page" : undefined} onClick={link({ name: "meetings" })}>
            <Icon name="calendar" /> Meetings
            {pendingMeetings > 0 ? (
              <>
                <span className="sr-only">, {pendingMeetings} to confirm</span>
                <span className="count num" aria-hidden="true">
                  {pendingMeetings}
                </span>
              </>
            ) : null}
          </a>
        ) : null}
        {DESTS.slice(4).map((d) => (
          <a key={d.id} className="rail-link" href={hrefFor(d.view)} aria-current={dest === d.id ? "page" : undefined} onClick={link(d.view)}>
            <Icon name={d.icon} /> {d.label}
          </a>
        ))}
        <div className="rail-foot">
          <LineChip />
        </div>
      </nav>

      <header className={`topbar phone-only${scrolled ? " scrolled" : ""}`}>
        {backTo ? (
          <button type="button" className="btn btn-ghost topbar-back" onClick={() => back(backTo.view)}>
            <Icon name="back" size={20} /> {backTo.label}
          </button>
        ) : null}
        {/* With Back showing, the page's own heading names the screen; the bar keeps only Back. */}
        {backTo ? <span className="topbar-fill" /> : <h1 className="title">{titleOf(view)}</h1>}
        {/* A settings section's page heading is an h2 under the hidden list's h1; this names the page. */}
        {view.name === "settings" && view.section ? <h1 className="sr-only">{`Settings: ${titleOf(view)}`}</h1> : null}
        <MeetingsButton count={pendingMeetings} current={view.name === "meetings"} />
        <LineChip />
      </header>

      {content}

      <nav className="tabbar" aria-label="Main">
        {DESTS.map((d) => (
          <a key={d.id} className="tab" href={hrefFor(d.view)} aria-current={dest === d.id ? "page" : undefined} onClick={link(d.view)}>
            <span className="tab-icon">
              <Icon name={d.icon} size={22} />
              {d.id === "voicemail" && newVoicemail > 0 ? (
                <span className="badge num" aria-hidden="true">
                  {newVoicemail}
                </span>
              ) : null}
            </span>
            <span className="tab-label">{d.label}</span>
            {d.id === "voicemail" && newVoicemail > 0 ? (
              <>
                {/* Sideways the label sits beside the icon, so the count follows the label instead. */}
                <span className="tab-count num" aria-hidden="true">
                  {newVoicemail}
                </span>
                <span className="sr-only">, {newVoicemail} new</span>
              </>
            ) : null}
          </a>
        ))}
      </nav>

      <CallBar />
      <IncomingSheet />
      <MicPrompt />
    </div>
  );
}

function BrandPanelHead() {
  return (
    <span className="wordmark" style={{ pointerEvents: "none" }}>
      <BrandIcon size={36} />
      <span className="wordmark-text">
        Comms Hub
        <span className="wordmark-line">{BRAND_NAME}</span>
      </span>
    </span>
  );
}

function SignedOut({ expired }: { expired: boolean }) {
  return (
    <main className="fullscreen">
      <div className="panel">
        <BrandPanelHead />
        <h1>{expired ? "Your sign-in has ended" : "Sign in to your line"}</h1>
        <p>{expired ? "For your privacy, sessions end after a while. Sign in again to see your calls; nothing was lost." : "Your calls, voicemail and transcripts are private. Sign in with the account this Hub belongs to."}</p>
        <a className="btn btn-primary" href="/" onClick={() => window.location.assign("/")}>
          Sign in
        </a>
      </div>
    </main>
  );
}

function StartError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <main className="fullscreen">
      <div className="panel">
        <BrandPanelHead />
        <h1>The Hub could not start</h1>
        <p>{message} Your calls and voicemail are safe on the server.</p>
        <button type="button" className="btn btn-primary" onClick={retry}>
          Try again
        </button>
      </div>
    </main>
  );
}

function Splash() {
  return (
    <main className="fullscreen" aria-busy="true">
      <div className="panel" role="status">
        <BrandPanelHead />
        <span className="sr-only">Opening your line</span>
      </div>
    </main>
  );
}

export function App() {
  const { session, retrySession } = useHub();
  if (session.status === "loading") return <Splash />;
  if (session.status === "signedOut") return <SignedOut expired={session.expired} />;
  if (session.status === "error") return <StartError message={session.message} retry={retrySession} />;
  return <Shell />;
}
