// The avatar button and its menu: who is signed in, Settings, Display, and Sign out. Follows the
// WAI-ARIA menu button pattern: arrows and Home/End move, Escape closes and returns focus.

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { openSettings } from "../lib/router";
import { useHub } from "./hub";
import { SIGN_OUT_URL, signOut } from "../screens/Settings";
import { Icon } from "../ui/icons";

export function AccountMenu({ placement = "below" }: { placement?: "below" | "above" }) {
  const { session } = useHub();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const who = session.status === "ready" ? session.session.signedInAs : null;
  const label = who ? (who.kind === "access" ? who.email : who.name) : "";
  const initial = (label.trim()[0] ?? "?").toUpperCase();

  useEffect(() => {
    if (!open) return;
    const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    items()[0]?.focus();
    const onDown = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const onKey = (e: KeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const focus = (n: number) => items[(n + items.length) % items.length]?.focus();
    if (e.key === "ArrowDown") focus(i + 1);
    else if (e.key === "ArrowUp") focus(i - 1);
    else if (e.key === "Home") focus(0);
    else if (e.key === "End") focus(items.length - 1);
    else if (e.key === "Escape" || e.key === "Tab") {
      setOpen(false);
      if (e.key === "Escape") button.current?.focus();
      return;
    } else return;
    e.preventDefault();
  };

  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    <div style={{ position: "relative" }}>
      <button
        ref={button}
        type="button"
        className="avatar-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account${label ? `, signed in as ${label}` : ""}`}
        onClick={() => setOpen((o) => !o)}
      >
        {initial}
      </button>
      {open ? (
        <div
          ref={menu}
          className="menu"
          role="menu"
          aria-label="Account"
          onKeyDown={onKey}
          style={placement === "below" ? { right: 0, top: 44 } : { left: 0, bottom: 44 }}
        >
          <div className="who">
            <strong>Signed in</strong>
            {label}
          </div>
          <button type="button" role="menuitem" onClick={pick(() => openSettings("line"))}>
            <Icon name="settings" size={18} /> Settings
          </button>
          <button type="button" role="menuitem" onClick={pick(() => openSettings("display"))}>
            <Icon name="line" size={18} /> Display
          </button>
          <button type="button" role="menuitem" onClick={pick(() => openSettings("devices"))}>
            <Icon name="device" size={18} /> Devices
          </button>
          <a role="menuitem" className="danger" href={SIGN_OUT_URL}
            onClick={(e) => {
              setOpen(false);
              signOut(e);
            }}
          >
            <Icon name="signOut" size={18} /> Sign out
          </a>
        </div>
      ) : null}
    </div>
  );
}
