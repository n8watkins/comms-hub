// A small router: the URL is the state (view, filter, open call, open settings), so reload, share and
// Back restore what the owner saw. Opening a view pushes; changing a filter replaces.
//
// The preview build runs inside a host frame that passes only plain hash names to and from its address
// bar (`#calls`, `#call-demo-0001`): letters, digits and hyphens, never a path or a query. There the
// route is such a name, read from `location.hash` on load and on `hashchange`, and the settings dialog
// is kept in memory instead of the address.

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

const preview = __PREVIEW__;

// -- Paths (the real app) ----------------------------------------------------------------------------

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

export function pathFor(view: View, settings: SettingsSection | null = null): string {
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
  return q ? `${path}?${q}` : path;
}

// -- Hash names (the preview) ------------------------------------------------------------------------

/** A view from a plain hash name; an empty hash is the call list. */
export function parseHashName(hash: string): View {
  const name = hash.replace(/^#/, "");
  if (name === "" || name === "calls") return { name: "calls", filter: "all" };
  const filter = /^calls-([a-z]+)$/.exec(name)?.[1];
  if (filter && FILTERS.includes(filter as CallFilter)) return { name: "calls", filter: filter as CallFilter };
  const call = /^call-([A-Za-z0-9][A-Za-z0-9-]{0,99})$/.exec(name)?.[1];
  if (call) return { name: "call", id: call };
  if (name === "voicemail" || name === "blocked") return { name };
  if (name === "keypad") return { name: "keypad", number: "" };
  return { name: "notFound" };
}

/** The plain hash name of a view: letters, digits and hyphens only. */
export function hashNameFor(view: View): string {
  switch (view.name) {
    case "calls":
      return view.filter === "all" ? "#calls" : `#calls-${view.filter}`;
    case "call":
      return `#call-${view.id.replace(/[^A-Za-z0-9-]/g, "-")}`;
    case "voicemail":
    case "blocked":
    case "keypad":
      return `#${view.name}`;
    case "notFound":
      return "#calls";
  }
}

/** The link for a view: a path in the app, a hash name in the preview. */
export function hrefFor(view: View, settings: SettingsSection | null = null): string {
  return preview ? hashNameFor(view) : pathFor(view, settings);
}

// -- The store -----------------------------------------------------------------------------------

const listeners = new Set<() => void>();
let snapshot: Route | null = null;
let snapshotKey = "";
/** The preview keeps the open settings section here, never in the address. */
let previewSettings: SettingsSection | null = null;

/** Lets the preview's screenshot runner open settings on load (the address cannot carry it). */
if (preview && typeof window !== "undefined") {
  const start = (window as unknown as { __HUB_START?: { settings?: SettingsSection } }).__HUB_START;
  if (start?.settings && SECTIONS.includes(start.settings)) previewSettings = start.settings;
}

function read(): Route {
  const key = preview ? `${window.location.hash}|${previewSettings ?? ""}` : `${window.location.pathname}${window.location.search}`;
  if (!snapshot || key !== snapshotKey) {
    snapshot = preview
      ? { view: parseHashName(window.location.hash), settings: previewSettings }
      : parseRoute(window.location.pathname, new URLSearchParams(window.location.search));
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
    if (preview) window.addEventListener("hashchange", emit);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener("popstate", onPop);
      if (preview) window.removeEventListener("hashchange", emit);
    }
  };
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, read, read);
}

export function navigate(href: string, opts: { replace?: boolean } = {}): void {
  if (opts.replace) window.history.replaceState(null, "", href);
  else {
    window.history.pushState(null, "", href);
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
  if (preview) {
    previewSettings = section;
    emit();
    return;
  }
  const route = read();
  if (route.settings === null) settingsPushed = true;
  navigate(hrefFor(route.view, section), { replace: route.settings !== null });
}

/** Closes settings. When the app opened it, Back is used, so the history has no extra entry. */
export function closeSettings(): void {
  if (preview) {
    previewSettings = null;
    emit();
    return;
  }
  const route = read();
  if (route.settings === null) return;
  if (settingsPushed) {
    settingsPushed = false;
    window.history.back();
    return;
  }
  navigate(hrefFor(route.view, null), { replace: true });
}
