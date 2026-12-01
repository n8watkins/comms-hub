// A small router: the URL is the state (view, filter, open call, open settings), so reload, share and
// Back restore what the owner saw. Opening a view pushes; changing a filter replaces. The preview build
// keeps the route in the hash, because a single file has no server to answer other paths.

import { useSyncExternalStore } from "react";
import type { CallFilter } from "../api/types";

export type View =
  | { name: "calls"; filter: CallFilter }
  | { name: "call"; id: string }
  | { name: "voicemail" }
  | { name: "blocked" }
  | { name: "keypad"; number: string }
  | { name: "notFound" };

export type SettingsSection = "line" | "calling" | "devices" | "display" | "account";

export interface Route {
  view: View;
  settings: SettingsSection | null;
}

const FILTERS: CallFilter[] = ["all", "missed", "voicemail", "assistant", "human", "blocked", "flagged"];
const SECTIONS: SettingsSection[] = ["line", "calling", "devices", "display", "account"];

const useHash = __PREVIEW__;

function currentLocation(): { path: string; query: URLSearchParams } {
  if (useHash) {
    const raw = window.location.hash.replace(/^#/, "") || "/";
    const [path = "/", query = ""] = raw.split("?");
    return { path, query: new URLSearchParams(query) };
  }
  return { path: window.location.pathname, query: new URLSearchParams(window.location.search) };
}

export function parseRoute(path: string, query: URLSearchParams): Route {
  const s = query.get("settings");
  const settings = s === null ? null : SECTIONS.includes(s as SettingsSection) ? (s as SettingsSection) : "line";
  const clean = path.replace(/\/+$/, "") || "/";
  let view: View;
  const call = /^\/call\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})$/.exec(clean);
  if (clean === "/") {
    const f = query.get("filter");
    view = { name: "calls", filter: f && FILTERS.includes(f as CallFilter) ? (f as CallFilter) : "all" };
  } else if (call?.[1]) view = { name: "call", id: call[1] };
  else if (clean === "/voicemail") view = { name: "voicemail" };
  else if (clean === "/blocked") view = { name: "blocked" };
  else if (clean === "/keypad") view = { name: "keypad", number: query.get("number") ?? "" };
  else view = { name: "notFound" };
  return { view, settings };
}

export function hrefFor(view: View, settings: SettingsSection | null = null): string {
  const query = new URLSearchParams();
  let path = "/";
  switch (view.name) {
    case "calls":
      if (view.filter !== "all") query.set("filter", view.filter);
      break;
    case "call":
      path = `/call/${encodeURIComponent(view.id)}`;
      break;
    case "voicemail":
      path = "/voicemail";
      break;
    case "blocked":
      path = "/blocked";
      break;
    case "keypad":
      path = "/keypad";
      if (view.number) query.set("number", view.number);
      break;
    case "notFound":
      path = "/";
      break;
  }
  if (settings) query.set("settings", settings);
  const q = query.toString();
  const url = q ? `${path}?${q}` : path;
  return useHash ? `#${url}` : url;
}

const listeners = new Set<() => void>();
let snapshot: Route | null = null;
let snapshotKey = "";

function read(): Route {
  const { path, query } = currentLocation();
  const key = `${path}?${query.toString()}`;
  if (!snapshot || key !== snapshotKey) {
    snapshot = parseRoute(path, query);
    snapshotKey = key;
  }
  return snapshot;
}

/** How many entries the app itself pushed, so Back never leaves the app when it was opened on a call. */
let pushed = 0;

function emit(): void {
  for (const l of listeners) l();
}

function onPop(): void {
  pushed = Math.max(0, pushed - 1);
  emit();
}

/** Goes back within the app, or to `fallback` when the page was opened directly. */
export function back(fallback: View): void {
  if (pushed > 0) window.history.back();
  else go(fallback, { replace: true });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener("popstate", onPop);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener("popstate", onPop);
    }
  };
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, read, read);
}

export function navigate(href: string, opts: { replace?: boolean } = {}): void {
  const target = useHash ? href.replace(/^#?/, "#") : href;
  if (opts.replace) window.history.replaceState(null, "", target);
  else {
    window.history.pushState(null, "", target);
    pushed += 1;
  }
  emit();
}

export function go(view: View, opts: { replace?: boolean; settings?: SettingsSection | null } = {}): void {
  navigate(hrefFor(view, opts.settings ?? null), opts);
}

/** Opens or closes the settings dialog over the current view. Opening pushes, so Back closes it. */
let settingsPushed = false;

export function openSettings(section: SettingsSection = "line"): void {
  const route = read();
  if (route.settings === null) settingsPushed = true;
  navigate(hrefFor(route.view, section), { replace: route.settings !== null });
}

/** Closes settings. When the app opened it, Back is used, so the history has no extra entry. */
export function closeSettings(): void {
  const route = read();
  if (route.settings === null) return;
  if (settingsPushed) {
    settingsPushed = false;
    window.history.back();
    return;
  }
  navigate(hrefFor(route.view, null), { replace: true });
}
