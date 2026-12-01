// Loading data from the API. The server is the only source of truth: lists refetch when the window
// regains focus, every minute while visible, and whenever the history version bumps. The last first page
// of each list is kept on this device so a reopened (or offline) app shows something at once, labeled
// with when it was fetched.
//
// State is set only when a request finishes; "loading" is derived (nothing fetched yet for this key),
// so a background refresh never blanks what is on screen.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type CallFilter, type CallListItem, type CallPage } from "../api/types";
import { useHub } from "./hub";

const CACHE_PREFIX = "hub.cache.";
const POLL_MS = 60_000;

interface Cached<T> {
  at: string;
  value: T;
}

function readCache<T>(key: string): Cached<T> | null {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    return raw ? (JSON.parse(raw) as Cached<T>) : null;
  } catch {
    return null;
  }
}

function writeCache<T>(key: string, value: T): string {
  const at = new Date().toISOString();
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ at, value }));
  } catch {
    // Storage full or blocked: the list still works, only the offline copy is missing.
  }
  return at;
}

/** Removes every copy kept on this device (used when signing out). */
export function clearCache(): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(CACHE_PREFIX)) localStorage.removeItem(key);
  } catch {
    // Nothing to clear.
  }
}

/** Calls `refresh` when the page becomes visible again, when the network returns, and every minute while visible. */
function useLiveRefresh(refresh: (() => void) | null): void {
  const ref = useRef(refresh);
  useEffect(() => {
    ref.current = refresh;
  }, [refresh]);
  useEffect(() => {
    const run = () => {
      if (document.visibilityState === "visible" && navigator.onLine) ref.current?.();
    };
    const timer = window.setInterval(run, POLL_MS);
    document.addEventListener("visibilitychange", run);
    window.addEventListener("online", run);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", run);
      window.removeEventListener("online", run);
    };
  }, []);
}

const messageOf = (error: unknown, fallback: string): string => (error instanceof ApiError ? error.message : fallback);

interface ListData {
  filter: CallFilter;
  calls: CallListItem[];
  nextCursor: string | null;
  updatedAt: string;
}

export function useCallList(filter: CallFilter) {
  const { api, historyVersion, reportError } = useHub();
  const [data, setData] = useState<ListData | null>(null);
  const [failure, setFailure] = useState<{ filter: CallFilter; message: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const request = useRef(0);
  const cached = useMemo(() => readCache<CallPage>(`calls.${filter}`), [filter]);

  const fetchFirst = useCallback(() => {
    const id = ++request.current;
    api.calls(filter).then(
      (page) => {
        if (id !== request.current) return;
        setData({ filter, calls: page.calls, nextCursor: page.nextCursor, updatedAt: writeCache(`calls.${filter}`, page) });
        setFailure(null);
      },
      (error: unknown) => {
        if (id !== request.current) return;
        reportError(error);
        setFailure({ filter, message: messageOf(error, "The calls could not be loaded.") });
      },
    );
  }, [api, filter, reportError]);

  useEffect(fetchFirst, [fetchFirst, historyVersion]);
  useLiveRefresh(fetchFirst);

  const fresh = data?.filter === filter ? data : null;
  const shown = fresh ?? (cached ? { filter, calls: cached.value.calls, nextCursor: cached.value.nextCursor, updatedAt: cached.at } : null);
  const error = failure?.filter === filter ? failure.message : null;

  const loadMore = useCallback(() => {
    if (!fresh?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    api.calls(filter, fresh.nextCursor).then(
      (page) => {
        setLoadingMore(false);
        setData((d) =>
          d && d.filter === filter
            ? { ...d, calls: [...d.calls, ...page.calls.filter((c) => !d.calls.some((x) => x.id === c.id))], nextCursor: page.nextCursor }
            : d,
        );
      },
      (err: unknown) => {
        setLoadingMore(false);
        reportError(err);
        setFailure({ filter, message: "More calls could not be loaded." });
      },
    );
  }, [api, filter, fresh, loadingMore, reportError]);

  return {
    calls: shown?.calls ?? null,
    nextCursor: fresh?.nextCursor ?? null,
    updatedAt: shown?.updatedAt ?? null,
    /** True while the shown list is the copy kept on this device, not yet confirmed by the server. */
    stale: fresh === null && shown !== null,
    loading: fresh === null && error === null,
    loadingMore,
    error,
    reload: fetchFirst,
    loadMore,
  };
}

export interface ResourceState<T> {
  data: T | null;
  loading: boolean;
  error: ApiError | null;
  reload: () => void;
}

/** One API resource, refetched when `key` or the history version changes. */
export function useResource<T>(key: string | null, fetcher: () => Promise<T>, opts: { live?: boolean } = {}): ResourceState<T> {
  const { historyVersion, reportError } = useHub();
  const [result, setResult] = useState<{ key: string; data: T | null; error: ApiError | null } | null>(null);
  const fetchRef = useRef(fetcher);
  useEffect(() => {
    fetchRef.current = fetcher;
  }, [fetcher]);
  const request = useRef(0);

  const load = useCallback(() => {
    if (key === null) return;
    const id = ++request.current;
    fetchRef.current().then(
      (data) => {
        if (id === request.current) setResult({ key, data, error: null });
      },
      (error: unknown) => {
        if (id !== request.current) return;
        reportError(error);
        const err = error instanceof ApiError ? error : new ApiError(0, "unknown", "Something went wrong.");
        setResult((r) => ({ key, data: r?.key === key ? r.data : null, error: err }));
      },
    );
  }, [key, reportError]);

  useEffect(load, [load, historyVersion]);
  useLiveRefresh(opts.live ? load : null);

  const current = result?.key === key ? result : null;
  return { data: current?.data ?? null, loading: current === null, error: current?.error ?? null, reload: load };
}
