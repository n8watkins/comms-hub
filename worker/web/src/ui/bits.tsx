// Small shared pieces: empty states, skeletons, notices, toasts, kind glyphs and flags.

import type { ReactNode } from "react";
import type { FlagItem } from "../api/types";
import { useHub } from "../app/hub";
import type { ShownKind } from "../lib/words";
import { Icon, type IconName } from "./icons";

export const KIND_ICON: Record<ShownKind, IconName> = {
  assistant: "assistant",
  human: "human",
  voicemail: "voicemail",
  missed: "missed",
  blocked: "blocked",
  silent: "silent",
  outgoing: "phone",
};

/** A call's kind: its own icon in its own color on a neutral tile (tokens.css, the kind colors). */
export function KindGlyph({ kind, size = 44 }: { kind: ShownKind; size?: number }) {
  return (
    <span className={`kind-glyph kind-${kind}`} aria-hidden="true" style={size !== 44 ? { width: size, height: size, borderRadius: size / 3 } : undefined}>
      <Icon name={KIND_ICON[kind]} size={Math.round(size * 0.48)} />
    </span>
  );
}

/** Flags are the one place the danger color marks content: each one is something to look at. */
export function Flags({ flags, limit }: { flags: FlagItem[]; limit?: number }) {
  if (flags.length === 0) return null;
  const shown = limit ? flags.slice(0, limit) : flags;
  const more = flags.length - shown.length;
  return (
    <div className="flags" aria-label="Flags">
      {shown.map((f) => (
        <span key={f.code} className="flag">
          {f.label}
        </span>
      ))}
      {more > 0 ? (
        <span className="flag more" aria-label={`${more} more`}>
          +{more}
        </span>
      ) : null}
    </div>
  );
}

export function Empty({ icon, title, children, action }: { icon: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <span className="glyph">
        <Icon name={icon} size={26} />
      </span>
      <h2>{title}</h2>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}

export function ListSkeleton({ rows = 6, label = "Loading calls" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite" className="skeleton-list">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div className="skeleton-row" key={i} aria-hidden="true">
          <span className="sk" style={{ width: 44, height: 44, borderRadius: 14 }} />
          <span className="sk-lines">
            <span className="sk" style={{ height: 14, width: `${55 + ((i * 17) % 35)}%` }} />
            <span className="sk" style={{ height: 12, width: `${35 + ((i * 23) % 40)}%` }} />
          </span>
          <span className="sk" style={{ height: 12, marginTop: 6 }} />
        </div>
      ))}
    </div>
  );
}

export function Notice({ tone = "info", icon = "line", children, action }: { tone?: "info" | "error"; icon?: IconName; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`notice${tone === "error" ? " error" : ""}`} role={tone === "error" ? "alert" : "status"}>
      <Icon name={icon} size={18} />
      <div className="grow">{children}</div>
      {action}
    </div>
  );
}

export function Toasts() {
  const { toasts, dismissToast } = useHub();
  // Nothing here floats over the page, so a message can never cover an action. A finished action shows
  // its result where it happened (the hold says Confirmed, the button says Unblock), and its sentence
  // is only announced to screen readers. A failure is a banner in the page's own flow, at the top of the
  // screen it happened on.
  const errors = toasts.filter((t) => t.tone === "error");
  const done = toasts.filter((t) => t.tone !== "error");
  return (
    <>
      <div className="sr-only" role="status" aria-live="polite">
        {done.map((t) => (
          <span key={t.id}>{t.text}</span>
        ))}
      </div>
      {errors.length > 0 ? (
        <div className="toasts">
          {errors.map((t) => (
            <div key={t.id} className="toast error" role="alert">
              <span className="grow">{t.text}</span>
              <button type="button" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
                <Icon name="close" size={16} />
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
