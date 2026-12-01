// The app's shared state: the API, the signed-in session, calling, connectivity, toasts, and a history
// version that bumps whenever the server's history may have changed (a call ended, a number was blocked),
// so every list refetches from the server instead of patching a local copy.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Api } from "../api/client";
import { ApiError, type Session } from "../api/types";
import type { CallingEngine, CallingSnapshot } from "../calling/types";
import { DataStore } from "./data";

export interface Toast {
  id: number;
  text: string;
  tone: "info" | "error";
  action?: { label: string; run: () => void };
}

export type SessionState = { status: "loading" } | { status: "ready"; session: Session } | { status: "signedOut"; expired: boolean } | { status: "error"; message: string };

interface HubValue {
  api: Api;
  engine: CallingEngine;
  /** Every answer from the API during this visit (see data.ts). */
  store: DataStore;
  session: SessionState;
  assistant: string;
  online: boolean;
  historyVersion: number;
  bumpHistory: () => void;
  toast: (text: string, opts?: { tone?: Toast["tone"]; action?: Toast["action"] }) => void;
  toasts: Toast[];
  dismissToast: (id: number) => void;
  /** Reports an API failure: a lost sign-in switches the app to its signed-out screen. */
  reportError: (error: unknown) => void;
  retrySession: () => void;
}

const HubContext = createContext<HubValue | null>(null);

export function useHub(): HubValue {
  const value = useContext(HubContext);
  if (!value) throw new Error("useHub outside HubProvider");
  return value;
}

export function useCalling(): CallingSnapshot {
  const { engine } = useHub();
  return useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
}

function useOnline(): boolean {
  return useSyncExternalStore(
    (cb) => {
      window.addEventListener("online", cb);
      window.addEventListener("offline", cb);
      return () => {
        window.removeEventListener("online", cb);
        window.removeEventListener("offline", cb);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}

const TOAST_MS = 6000;

export function HubProvider({ api, engine, children }: { api: Api; engine: CallingEngine; children: ReactNode }) {
  const [session, setSession] = useState<SessionState>({ status: "loading" });
  const [historyVersion, setHistoryVersion] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextToast = useRef(1);
  const online = useOnline();
  const [store] = useState(() => new DataStore());

  const fetchSession = useCallback(() => {
    api.session().then(
      (s) => setSession({ status: "ready", session: s }),
      (error: unknown) => {
        if (error instanceof ApiError && error.signedOut) setSession({ status: "signedOut", expired: error.code === "signed_out" || error.code === "session_expired" });
        else setSession({ status: "error", message: error instanceof Error ? error.message : "The Hub could not start." });
      },
    );
  }, [api]);

  useEffect(fetchSession, [fetchSession]);
  const retrySession = useCallback(() => {
    setSession({ status: "loading" });
    fetchSession();
  }, [fetchSession]);

  const ready = session.status === "ready";
  useEffect(() => {
    if (!ready) return;
    void engine.start();
  }, [ready, engine]);

  useEffect(() => engine.onCallEnded(() => setHistoryVersion((v) => v + 1)), [engine]);

  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const toast = useCallback<HubValue["toast"]>(
    (text, opts = {}) => {
      const id = nextToast.current++;
      setToasts((t) => [...t.slice(-2), { id, text, tone: opts.tone ?? "info", action: opts.action }]);
      window.setTimeout(() => dismissToast(id), TOAST_MS);
    },
    [dismissToast],
  );

  const reportError = useCallback((error: unknown) => {
    if (error instanceof ApiError && error.signedOut) setSession({ status: "signedOut", expired: true });
  }, []);

  const value = useMemo<HubValue>(
    () => ({
      api,
      engine,
      store,
      session,
      assistant: session.status === "ready" ? session.session.assistantName : "the assistant",
      online,
      historyVersion,
      bumpHistory: () => setHistoryVersion((v) => v + 1),
      toast,
      toasts,
      dismissToast,
      reportError,
      retrySession,
    }),
    [api, engine, store, session, online, historyVersion, toast, toasts, dismissToast, reportError, retrySession],
  );

  return <HubContext.Provider value={value}>{children}</HubContext.Provider>;
}
