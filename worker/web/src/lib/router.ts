// A small router: the URL is the state (view, filter, open call, settings section), so reload, share and
// Back restore what the owner saw. Opening a view pushes; changing a filter replaces.
//
// The preview build runs inside a host frame that passes only plain hash names to and from its address
// bar (`#calls`, `#call-demo-0001`, `#hub-settings-line`): letters, digits and hyphens, never a path or a
// query. There the route is such a name, read from `location.hash` on load and on `hashchange`.

import { useSyncExternalStore } from "react";
import type { CallFilter } from "../api/types";

export type SettingsSection = "line" | "lines" | "google" | "calling" | "devices" | "data" | "app" | "display" | "account";
/** The two screening lists: numbers that are declined, and numbers sent straight to voicemail. */
export type ScreenList = "blocked" | "voicemail";

export type View =
  /** `line`: only that line's calls (a line id); missing is every line. */
  | { name: "calls"; filter: CallFilter; line?: string }
  | { name: "call"; id: string }
  | { name: "voicemail" }
  | { name: "meetings" }
  | { name: "blocked"; list: ScreenList }
  | { name: "keypad"; number: string }
  /** `section` null is the list of sections on a phone; a desktop shows the first section beside it. */
  | { name: "settings"; section: SettingsSection | null }
  | { name: "notFound" };

export interface Route {
  view: View;
}

export const FILTERS: CallFilter[] = ["all", "missed", "voicemail", "assistant", "human", "blocked", "flagged"];
export const SECTIONS: SettingsSection[] = ["line", "lines", "google", "calling", "devices", "data", "app", "display", "account"];

const preview = __PREVIEW__;
const isSection = (s: string | null | undefined): s is SettingsSection => SECTIONS.includes(s as SettingsSection);
/** A line id as the Worker makes them (migration 0024): lowercase letters, digits and hyphens. */
const isLineId = (s: string): boolean => /^[a-z0-9-]{1,32}$/.test(s);

// -- Paths (the real app) ----------------------------------------------------------------------------

export function parseRoute(path: string, query: URLSearchParams): Route {
  const clean = path.replace(/\/+$/, "") || "/";
  // Links from before Settings was a page (`/?settings=devices`) open that section.
  const legacy = query.get("settings");
  if (legacy !== null) return { view: { name: "settings", section: isSection(legacy) ? legacy : "line" } };
  const call = /^\/call\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})$/.exec(clean);
  const section = /^\/settings(?:\/([a-z]+))?$/.exec(clean);
  let view: View;
  if (clean === "/") {
    const f = query.get("filter");
    const line = query.get("line");
    view = { name: "calls", filter: f && FILTERS.includes(f as CallFilter) ? (f as CallFilter) : "all", ...(line && isLineId(line) ? { line } : {}) };
  } else if (call?.[1]) view = { name: "call", id: call[1] };
  else if (clean === "/voicemail") view = { name: "voicemail" };
  else if (clean === "/meetings") view = { name: "meetings" };
  else if (clean === "/blocked") view = { name: "blocked", list: query.get("list") === "voicemail" ? "voicemail" : "blocked" };
  else if (clean === "/keypad") view = { name: "keypad", number: query.get("number") ?? "" };
  else if (section && (section[1] === undefined || isSection(section[1]))) view = { name: "settings", section: section[1] ?? null };
  else view = { name: "notFound" };
  return { view };
}

export function pathFor(view: View): string {
  const query = new URLSearchParams();
  let path = "/";
  switch (view.name) {
    case "calls":
      if (view.filter !== "all") query.set("filter", view.filter);
      if (view.line) query.set("line", view.line);
      break;
    case "call":
      path = `/call/${encodeURIComponent(view.id)}`;
      break;
    case "voicemail":
      path = "/voicemail";
      break;
    case "meetings":
      path = "/meetings";
      break;
    case "blocked":
      path = "/blocked";
      if (view.list === "voicemail") query.set("list", "voicemail");
      break;
    case "keypad":
      path = "/keypad";
      if (view.number) query.set("number", view.number);
      break;
    case "settings":
      path = view.section ? `/settings/${view.section}` : "/settings";
      break;
    case "notFound":
      path = "/";
      break;
  }
  const q = query.toString();
  return q ? `${path}?${q}` : path;
}

// -- Hash names (the preview) ------------------------------------------------------------------------

/** A view from a plain hash name; an empty hash is the call list. */
export function parseHashName(hash: string): View {
  const name = hash.replace(/^#/, "");
  if (name === "" || name === "calls") return { name: "calls", filter: "all" };
  // "calls-missed", "calls-line-techforpros", "calls-missed-line-techforpros".
  const list = /^calls(?:-([a-z]+))?(?:-line-([a-z0-9-]{1,32}))?$/.exec(name);
  if (list && (list[1] === undefined || FILTERS.includes(list[1] as CallFilter))) {
    return { name: "calls", filter: (list[1] as CallFilter | undefined) ?? "all", ...(list[2] ? { line: list[2] } : {}) };
  }
  const call = /^call-([A-Za-z0-9][A-Za-z0-9-]{0,99})$/.exec(name)?.[1];
  if (call) return { name: "call", id: call };
  if (name === "voicemail" || name === "meetings") return { name };
  if (name === "blocked") return { name, list: "blocked" };
  if (name === "blocked-voicemail") return { name: "blocked", list: "voicemail" };
  if (name === "keypad") return { name: "keypad", number: "" };
  // The host keeps names starting with "settings" for itself, so the preview's Settings is "hub-settings".
  if (name === "hub-settings") return { name: "settings", section: null };
  const section = /^hub-settings-([a-z]+)$/.exec(name)?.[1];
  if (isSection(section)) return { name: "settings", section };
  return { name: "notFound" };
}

/** The plain hash name of a view: letters, digits and hyphens only. */
export function hashNameFor(view: View): string {
  switch (view.name) {
    case "calls":
      return `#calls${view.filter === "all" ? "" : `-${view.filter}`}${view.line ? `-line-${view.line}` : ""}`;
    case "call":
      return `#call-${view.id.replace(/[^A-Za-z0-9-]/g, "-")}`;
    case "blocked":
      return view.list === "voicemail" ? "#blocked-voicemail" : "#blocked";
    case "settings":
      return view.section ? `#hub-settings-${view.section}` : "#hub-settings";
    case "voicemail":
    case "meetings":
    case "keypad":
      return `#${view.name}`;
    case "notFound":
      return "#calls";
  }
}

/** The link for a view: a path in the app, a hash name in the preview. */
export function hrefFor(view: View): string {
  return preview ? hashNameFor(view) : pathFor(view);
}

// -- The store -----------------------------------------------------------------------------------

const listeners = new Set<() => void>();
let snapshot: Route | null = null;
let snapshotKey = "";

function here(): string {
  return preview ? window.location.hash : `${window.location.pathname}${window.location.search}`;
}

function read(): Route {
  const key = here();
  if (!snapshot || key !== snapshotKey) {
    snapshot = preview ? { view: parseHashName(window.location.hash) } : parseRoute(window.location.pathname, new URLSearchParams(window.location.search));
    snapshotKey = key;
  }
  return snapshot;
}

/** The current route, outside React (keyboard shortcuts). */
export function currentRoute(): Route {
  return read();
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
  // Tapping the tab you are already on changes nothing and adds no history entry.
  if (href === here() || (preview && href === "#calls" && window.location.hash === "")) return;
  if (opts.replace) window.history.replaceState(null, "", href);
  else {
    window.history.pushState(null, "", href);
    pushed += 1;
  }
  emit();
}

export function go(view: View, opts: { replace?: boolean } = {}): void {
  navigate(hrefFor(view), opts);
}

/** Opens Settings, or one of its sections, as a page. */
export function openSettings(section: SettingsSection | null = null): void {
  go({ name: "settings", section });
}
