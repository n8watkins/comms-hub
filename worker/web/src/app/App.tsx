// The app shell: navigation (a rail on desktop, tabs on a phone), the current view, the in-call bar and
// incoming sheet that stay above every view, settings, and the signed-out and error screens.

import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { useCalling, useHub } from "./hub";
import { AccountMenu } from "./AccountMenu";
import { back, go, hrefFor, openSettings, useRoute, type View } from "../lib/router";
import { CallsPane } from "../screens/Calls";
import { CallDetailPane, NoCallSelected } from "../screens/CallDetail";
import { VoicemailScreen } from "../screens/Voicemail";
import { BlockedScreen } from "../screens/Blocked";
import { KeypadScreen } from "../screens/Keypad";
import { SettingsDialog } from "../screens/Settings";
import { CallBar, IncomingSheet, MicPrompt } from "../screens/calling";
import { Empty, Toasts } from "../ui/bits";
import { Icon, type IconName } from "../ui/icons";

type Dest = "calls" | "voicemail" | "keypad" | "blocked";

const DESTS: Array<{ id: Dest; label: string; icon: IconName; view: View }> = [
  { id: "calls", label: "Calls", icon: "calls", view: { name: "calls", filter: "all" } },
  { id: "voicemail", label: "Voicemail", icon: "voicemail", view: { name: "voicemail" } },
  { id: "keypad", label: "Keypad", icon: "keypad", view: { name: "keypad", number: "" } },
  { id: "blocked", label: "Blocked", icon: "blocked", view: { name: "blocked" } },
];

function destOf(view: View): Dest | null {
  if (view.name === "calls" || view.name === "call") return "calls";
  if (view.name === "voicemail" || view.name === "keypad" || view.name === "blocked") return view.name;
  return null;
}

function link(view: View) {
  return (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    go(view);
  };
}

const TITLES: Record<View["name"], string> = {
  calls: "Calls",
  call: "Call",
  voicemail: "Voicemail",
  blocked: "Blocked numbers",
  keypad: "Keypad",
  notFound: "Not found",
};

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
    <button type="button" className="line-chip" onClick={() => openSettings("calling")} aria-label={`Browser calling: ${words[calling.line]}. Open calling settings.`}>
      <span className={`line-dot ${calling.line}`} aria-hidden="true" />
      {words[calling.line]}
    </button>
  );
}

function Wordmark() {
  return (
    <a className="wordmark" href={hrefFor({ name: "calls", filter: "all" })} onClick={link({ name: "calls", filter: "all" })}>
      <span className="mark" aria-hidden="true">
        <Icon name="line" size={18} />
      </span>
      Comms Hub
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
  const { view, settings } = useRoute();
  const calling = useCalling();
  const scrolled = useScrolled();
  const dest = destOf(view);
  const twoPane = view.name === "calls" || view.name === "call";
  const hasBar = calling.call !== null && calling.call.phase !== "ringing_in";

  useEffect(() => {
    // The preview keeps its one title ("Comms Hub Preview"), which its host shows.
    if (__PREVIEW__) return;
    document.title = view.name === "calls" ? "Comms Hub" : `${TITLES[view.name]}, Comms Hub`;
  }, [view.name]);

  // Escape on a call returns to its list (when no dialog is open).
  useEffect(() => {
    if (view.name !== "call") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !settings && !document.querySelector("[aria-modal='true']")) go({ name: "calls", filter: "all" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view.name, settings]);

  let content: ReactNode;
  if (twoPane) {
    content = (
      <>
        <div className="main pane-list">
          <CallsPane filter={view.name === "calls" ? view.filter : "all"} selectedId={view.name === "call" ? view.id : null} />
        </div>
        <div className="main pane-detail">{view.name === "call" ? <CallDetailPane key={view.id} id={view.id} /> : <NoCallSelected />}</div>
      </>
    );
  } else {
    content = (
      <main className="main">
        {view.name === "voicemail" ? <VoicemailScreen /> : null}
        {view.name === "blocked" ? <BlockedScreen /> : null}
        {view.name === "keypad" ? <KeypadScreen initial={view.number} /> : null}
        {view.name === "notFound" ? <NotFound /> : null}
      </main>
    );
  }

  return (
    <div className={`app${twoPane ? "" : " single"}${hasBar ? " has-callbar" : ""}`} data-view={view.name}>
      {__PREVIEW__ ? <div className="preview-ribbon">Preview with made-up calls; nothing here is real</div> : null}
      <nav className="rail" aria-label="Main">
        <Wordmark />
        {DESTS.map((d) => (
          <a key={d.id} className="rail-link" href={hrefFor(d.view)} aria-current={dest === d.id ? "page" : undefined} onClick={link(d.view)}>
            <Icon name={d.icon} /> {d.label}
          </a>
        ))}
        <button type="button" className="rail-link" style={{ border: 0, background: "transparent", font: "inherit", cursor: "pointer", textAlign: "left" }} onClick={() => openSettings("line")}>
          <Icon name="settings" /> Settings
        </button>
        <div className="rail-foot">
          <LineChip />
          <AccountMenu placement="above" />
        </div>
      </nav>

      <header className={`topbar phone-only${scrolled ? " scrolled" : ""}`}>
        {view.name === "call" ? (
          <button
            type="button"
            className="btn btn-ghost"
            style={{ marginLeft: -10, paddingLeft: 8 }}
            onClick={() => back({ name: "calls", filter: "all" })}
          >
            <Icon name="back" size={20} /> Calls
          </button>
        ) : null}
        <h1 className="title" style={view.name === "call" ? { visibility: "hidden" } : undefined}>
          {TITLES[view.name]}
        </h1>
        <LineChip />
        <AccountMenu />
      </header>

      {content}

      <nav className="tabbar" aria-label="Main">
        {DESTS.map((d) => (
          <a key={d.id} className="tab" href={hrefFor(d.view)} aria-current={dest === d.id ? "page" : undefined} onClick={link(d.view)}>
            <span className="tab-icon">
              <Icon name={d.icon} size={22} />
            </span>
            {d.label}
          </a>
        ))}
      </nav>

      <CallBar />
      <IncomingSheet />
      <MicPrompt />
      <SettingsDialog section={settings} />
      <Toasts />
    </div>
  );
}

function SignedOut({ expired }: { expired: boolean }) {
  return (
    <main className="fullscreen">
      <div className="panel">
        <span className="wordmark" style={{ pointerEvents: "none" }}>
          <span className="mark" aria-hidden="true">
            <Icon name="line" size={18} />
          </span>
          Comms Hub
        </span>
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
        <span className="wordmark" style={{ pointerEvents: "none" }}>
          <span className="mark" aria-hidden="true">
            <Icon name="line" size={18} />
          </span>
          Comms Hub
        </span>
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
