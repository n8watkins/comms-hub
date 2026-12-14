// Loading data from the API. The server is the only source of truth, and nothing waits for it that does
// not have to: every answer is kept in one store for the visit, so a screen opened again shows what it
// showed last at once and refreshes underneath (stale while revalidate). Screens the owner is likely to
// open next are fetched ahead while the app is idle. Lists refetch when the window regains focus, every
// minute while visible, and whenever the history version bumps. The last first page of each call list is
// also kept on this device, so a reopened (or offline) app shows something at once, labeled with when it
// was fetched.
//
// The store lives in the HubProvider, so every mounted app (and every test) has its own.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, type CallDetail, type CallFilter, type CallListItem, type CallPage } from "../api/types";
import { useHub } from "./hub";

const CACHE_PREFIX = "hub.cache.";
const POLL_MS = 60_000;

interface Entry {
  value: unknown;
  /** When the server answered (ISO). */
  at: string;
  /** Answered by the server during this visit (not only read from the device). */
  confirmed: boolean;
}

/** One visit's answers, keyed by resource ("calls.all", "call:<id>", "blocked", ...). */
export class DataStore {
  private entries = new Map<string, Entry>();
  private errors = new Map<string, ApiError>();
  private inflight = new Map<string, Promise<unknown>>();
  private listeners = new Map<string, Set<() => void>>();
  private versions = new Map<string, number>();

  subscribe = (key: string, listener: () => void): (() => void) => {
    let set = this.listeners.get(key);
    if (!set) this.listeners.set(key, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  };

  private emit(key: string): void {
    this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
    for (const l of this.listeners.get(key) ?? []) l();
  }

  /** A number that changes whenever the key's entry or error changes (for useSyncExternalStore). */
  version(key: string): number {
    return this.versions.get(key) ?? 0;
  }

  get(key: string): Entry | undefined {
    return this.entries.get(key);
  }

  error(key: string): ApiError | null {
    return this.errors.get(key) ?? null;
  }

  /** Puts a copy kept on the device in place, without telling anyone (safe while rendering). */
  seed(key: string, entry: Entry): void {
    if (!this.entries.has(key)) this.entries.set(key, entry);
  }

  set(key: string, value: unknown, opts: { persist?: boolean; confirmed?: boolean } = {}): void {
    const at = opts.persist ? writeDevice(key, value) : new Date().toISOString();
    this.entries.set(key, { value, at, confirmed: opts.confirmed ?? true });
    this.errors.delete(key);
    this.emit(key);
  }

  /** Fetches `key` unless the same request is already on its way; both callers get the one answer. */
  load<T>(key: string, fetcher: () => Promise<T>, opts: { persist?: boolean } = {}): Promise<T> {
    const running = this.inflight.get(key) as Promise<T> | undefined;
    if (running) return running;
    const p = fetcher().then(
      (value) => {
        this.inflight.delete(key);
        this.set(key, value, { persist: opts.persist });
        return value;
      },
      (error: unknown) => {
        this.inflight.delete(key);
        this.errors.set(key, error instanceof ApiError ? error : new ApiError(0, "unknown", "Something went wrong."));
        this.emit(key);
        throw error;
      },
    );
    this.inflight.set(key, p);
    return p;
  }

  /** Fetches ahead: only when nothing is kept for `key` yet. Failures are quiet; the screen retries. */
  prefetch<T>(key: string, fetcher: () => Promise<T>, opts: { persist?: boolean } = {}): void {
    if (this.entries.get(key)?.confirmed || this.inflight.has(key)) return;
    this.load(key, fetcher, opts).catch(() => undefined);
  }

  /** Changes every kept value whose key starts with `prefix` (an optimistic update). */
  update(prefix: string, change: (value: unknown, key: string) => unknown): void {
    for (const [key, entry] of this.entries) {
      if (!key.startsWith(prefix)) continue;
      const next = change(entry.value, key);
      if (next !== entry.value) {
        this.entries.set(key, { ...entry, value: next });
        this.emit(key);
      }
    }
  }

  clear(): void {
    const keys = [...this.entries.keys()];
    this.entries.clear();
    this.errors.clear();
    for (const k of keys) this.emit(k);
  }
}

function readDevice(key: string): Entry | null {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at: string; value: unknown };
    return { value: parsed.value, at: parsed.at, confirmed: false };
  } catch {
    return null;
  }
}

function writeDevice(key: string, value: unknown): string {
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

/** The kept entry for `key`, re-rendering when it changes. */
function useEntry(key: string | null): { entry: Entry | undefined; error: ApiError | null } {
  const { store } = useHub();
  useSyncExternalStore(
    useCallback((cb) => (key === null ? () => undefined : store.subscribe(key, cb)), [store, key]),
    () => (key === null ? -1 : store.version(key)),
    () => -1,
  );
  return key === null ? { entry: undefined, error: null } : { entry: store.get(key), error: store.error(key) };
}

// -- Call lists -------------------------------------------------------------------------------------

/** The store key of a call list; one line's list is kept apart from every line's. */
export const listKey = (filter: CallFilter, line?: string | null): string => (line ? `calls.${filter}.line.${line}` : `calls.${filter}`);
export const callKey = (id: string): string => `call:${id}`;

/**
 * Which calls of the full list a filter shows, as the Worker decides it (worker/src/api/history.ts).
 * Used only to show a filter at once from the list already here; the server's answer replaces it.
 */
export const IN_FILTER: Record<CallFilter, (c: CallListItem) => boolean> = {
  all: () => true,
  missed: (c) => c.route === "voicemail",
  voicemail: (c) => c.route === "voicemail" && c.audio !== "none",
  assistant: (c) => c.route === "assistant",
  human: (c) => c.route === "human",
  blocked: (c) => c.route === "blocked",
  flagged: (c) => c.flags.length > 0,
};

export function useCallList(filter: CallFilter, line: string | null = null) {
  const { api, store, historyVersion, reportError } = useHub();
  const key = listKey(filter, line);
  // Seeds the store once, so a list is never blank while the server answers: the copy kept on this
  // device, else the matching calls of the full list already here.
  if (!store.get(key)) {
    const device = readDevice(key);
    const all = filter === "all" && !line ? undefined : (store.get(listKey("all"))?.value as CallPage | undefined);
    // A call from an older Worker has no line: it is the default line's, which the full list cannot tell apart here.
    const onLine = (c: CallListItem) => !line || c.line?.id === line;
    if (device) store.seed(key, device);
    else if (all) store.seed(key, { value: { calls: all.calls.filter((c) => IN_FILTER[filter](c) && onLine(c)), nextCursor: null }, at: store.get(listKey("all"))?.at ?? new Date().toISOString(), confirmed: false });
  }
  const { entry, error } = useEntry(key);
  const loadingMore = useRef(false);
  const [moreBusy, setMoreBusy] = useState(false);

  const fetchFirst = useCallback(() => {
    store.load(key, () => (line ? api.calls(filter, null, line) : api.calls(filter)), { persist: true }).catch(reportError);
  }, [api, store, key, filter, line, reportError]);

  useEffect(fetchFirst, [fetchFirst, historyVersion]);
  useLiveRefresh(fetchFirst);

  const page = entry?.value as CallPage | undefined;
  const loadMore = useCallback(() => {
    const current = store.get(key)?.value as CallPage | undefined;
    if (!current?.nextCursor || loadingMore.current) return;
    loadingMore.current = true;
    setMoreBusy(true);
    (line ? api.calls(filter, current.nextCursor, line) : api.calls(filter, current.nextCursor)).then(
      (next) => {
        loadingMore.current = false;
        setMoreBusy(false);
        const now = store.get(key)?.value as CallPage | undefined;
        const calls = now?.calls ?? [];
        store.set(key, { calls: [...calls, ...next.calls.filter((c) => !calls.some((x) => x.id === c.id))], nextCursor: next.nextCursor });
      },
      (err: unknown) => {
        loadingMore.current = false;
        setMoreBusy(false);
        reportError(err);
      },
    );
  }, [api, store, key, filter, line, reportError]);

  return {
    calls: page?.calls ?? null,
    nextCursor: entry?.confirmed ? (page?.nextCursor ?? null) : null,
    updatedAt: entry?.at ?? null,
    /** True while the shown list is the copy kept on this device, not yet confirmed by the server. */
    stale: entry !== undefined && !entry.confirmed,
    loading: entry === undefined && error === null,
    loadingMore: moreBusy,
    error: error ? error.message || "The calls could not be loaded." : null,
    reload: fetchFirst,
    loadMore,
  };
}

/** A call's list row, from any list kept this visit: the detail screen shows it while the rest loads. */
export function useListedCall(id: string): CallListItem | null {
  const { store } = useHub();
  for (const filter of ["all", "voicemail", "missed", "assistant", "human", "flagged", "blocked"] as const) {
    const found = (store.get(listKey(filter))?.value as CallPage | undefined)?.calls.find((c) => c.id === id);
    if (found) return found;
  }
  return null;
}

/** Other calls from the same number in the kept full list, newest first (a caller's history). */
export function useOtherCalls(id: string, from: string | null): CallListItem[] {
  const { entry } = useEntry(listKey("all"));
  if (!from) return [];
  return ((entry?.value as CallPage | undefined)?.calls ?? []).filter((c) => c.from === from && c.id !== id);
}

// -- Any other resource -------------------------------------------------------------------------------

export interface ResourceState<T> {
  data: T | null;
  loading: boolean;
  error: ApiError | null;
  reload: () => void;
}

/** One API resource, kept in the store under `key`, refetched when the history version changes. */
export function useResource<T>(key: string | null, fetcher: () => Promise<T>, opts: { live?: boolean } = {}): ResourceState<T> {
  const { store, historyVersion, reportError } = useHub();
  const { entry, error } = useEntry(key);
  const fetchRef = useRef(fetcher);
  useEffect(() => {
    fetchRef.current = fetcher;
  }, [fetcher]);

  const load = useCallback(() => {
    if (key === null) return;
    store.load(key, () => fetchRef.current()).catch(reportError);
  }, [store, key, reportError]);

  useEffect(load, [load, historyVersion]);
  useLiveRefresh(opts.live ? load : null);

  return { data: entry ? (entry.value as T) : null, loading: entry === undefined && error === null, error, reload: load };
}

// -- Fetching ahead and optimistic changes --------------------------------------------------------------

/** Fetches what the owner is likely to open next, once the call list is on screen. */
/** How many detail requests run at once while fetching ahead, so the server and a phone stay unhurried. */
const PREFETCH_AT_ONCE = 3;

/**
 * Fetches everything a tap can open, once the app has its first list: every other screen's data, every
 * Settings section's data, and the details of every call in the loaded lists (newest first). After that
 * no screen shows a loading state. `callIds` is every call id kept; new ones are fetched as they arrive.
 */
export function usePrefetch(enabled: boolean, callIds: readonly string[]): void {
  const { api, store } = useHub();
  const ids = callIds.join(" ");
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    // Safari has no requestIdleCallback; a short timer stands in.
    const hasIdle = typeof window.requestIdleCallback === "function";
    const run = () => {
      store.prefetch(listKey("voicemail"), () => api.calls("voicemail"), { persist: true });
      store.prefetch("blocked", () => api.blocked());
      store.prefetch("voicemail-list", () => api.voicemailList());
      store.prefetch("bookings", () => api.bookings());
      store.prefetch("status", () => api.status());
      store.prefetch("devices", () => api.devices());
      store.prefetch("storage", () => api.storage());
      store.prefetch("retention", () => api.retention());
      store.prefetch("lines", () => api.lines());
      // Then every call's details, a few at a time.
      const queue = ids.split(" ").filter((id) => id !== "" && !store.get(callKey(id))?.confirmed);
      const next = (): void => {
        if (cancelled) return;
        const id = queue.shift();
        if (id === undefined) return;
        store.load(callKey(id), () => api.call(id)).then(next, next);
      };
      for (let i = 0; i < PREFETCH_AT_ONCE; i++) next();
    };
    const handle = hasIdle ? window.requestIdleCallback(run, { timeout: 1000 }) : window.setTimeout(run, 200);
    return () => {
      cancelled = true;
      if (hasIdle) window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
  }, [enabled, ids, api, store]);
}

/** Fetches one call's details ahead (a finger or pointer is on its row). */
export function usePrefetchCall(): (id: string) => void {
  const { api, store } = useHub();
  return useCallback((id: string) => store.prefetch(callKey(id), () => api.call(id)), [api, store]);
}

/** Marks a call seen everywhere it is kept, then tells the server. */
export function useMarkSeen(): (id: string) => void {
  const { api, store } = useHub();
  return useCallback(
    (id: string) => {
      const mark = <T extends { id: string; seen?: boolean }>(c: T): T => (c.id === id && c.seen === false ? { ...c, seen: true } : c);
      store.update("calls.", (v) => {
        const page = v as CallPage;
        return page.calls.some((c) => c.id === id && c.seen === false) ? { ...page, calls: page.calls.map(mark) } : v;
      });
      store.update(callKey(id), (v) => ((v as CallDetail).seen === false ? { ...(v as CallDetail), seen: true } : v));
      api.markSeen(id).catch(() => undefined);
    },
    [api, store],
  );
}
