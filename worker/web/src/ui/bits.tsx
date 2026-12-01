// Small shared pieces: empty states, skeletons, notices, toasts, kind glyphs and flags.

import type { ReactNode } from "react";
import type { CallKind, FlagItem } from "../api/types";
import { useHub } from "../app/hub";
import { Icon, type IconName } from "./icons";

export const KIND_ICON: Record<CallKind, IconName> = {
  assistant: "assistant",
  human: "human",
  voicemail: "voicemail",
  missed: "missed",
  blocked: "blocked",
};

export function KindGlyph({ kind, size = 44 }: { kind: CallKind; size?: number }) {
  return (
    <span className={`kind-glyph kind-${kind}`} style={size !== 44 ? { width: size, height: size, borderRadius: size / 3 } : undefined}>
      <Icon name={KIND_ICON[kind]} size={Math.round(size * 0.48)} />
    </span>
  );
}

const HOT = new Set(["sales_pitch", "robocall", "abusive", "refused_to_identify", "possible_ai_caller"]);
const CARE = new Set(["crisis", "legal_or_official"]);

export function Flags({ flags, limit }: { flags: FlagItem[]; limit?: number }) {
  if (flags.length === 0) return null;
  const shown = limit ? flags.slice(0, limit) : flags;
  const more = flags.length - shown.length;
  return (
    <div className="flags" aria-label="Flags">
      {shown.map((f) => (
        <span key={f.code} className={`flag${HOT.has(f.code) ? " hot" : CARE.has(f.code) ? " care" : ""}`}>
          {f.label}
        </span>
      ))}
      {more > 0 ? <span className="flag">+{more}</span> : null}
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
    <div role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div className="skeleton-row" key={i} aria-hidden="true">
          <span className="sk" style={{ width: 44, height: 44, borderRadius: 14 }} />
          <span style={{ display: "grid", gap: 8, paddingTop: 4 }}>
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
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast${t.tone === "error" ? " error" : ""}`} role={t.tone === "error" ? "alert" : "status"}>
          <span className="grow">{t.text}</span>
          {t.action ? (
            <button
              type="button"
              onClick={() => {
                t.action?.run();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          ) : null}
          <button type="button" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            <Icon name="close" size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}
