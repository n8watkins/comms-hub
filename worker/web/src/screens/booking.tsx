// Meetings Hazel proposed on a call: a tentative hold on the owner's Google Calendar that he confirms
// (Google then sends the invitation) or declines (the hold is removed). Shown on the call it came from
// and, while any wait, at the top of the call list.

import { useState } from "react";
import type { Booking } from "../api/types";
import { useResource } from "../app/data";
import { useHub } from "../app/hub";
import { meetingTime, untilWords } from "../lib/format";
import { hrefFor } from "../lib/router";
import { Icon } from "../ui/icons";
import { openCall } from "./Calls";

const KIND_WORDS: Record<Booking["kind"], string> = { call: "Call", in_person: "In person", interview: "Interview" };

export function bookingTitle(b: Pick<Booking, "kind" | "guestName">): string {
  return b.kind === "interview" ? `Interview request from ${b.guestName}` : `${KIND_WORDS[b.kind]} with ${b.guestName}`;
}

/** Confirms or declines a hold, updates every copy of it, and says what happened. */
export function useDecideBooking() {
  const { api, store, toast, reportError, bumpHistory } = useHub();
  const [busy, setBusy] = useState<string | null>(null);
  const decide = (b: Booking, decision: "confirm" | "decline") => {
    setBusy(b.id);
    api.decideBooking(b.id, decision).then(
      (next) => {
        setBusy(null);
        // The hold stays where it was, now saying what happened; the next refresh drops it from the list.
        store.update("bookings", (v) => (v as Booking[] | null)?.map((x) => (x.id === b.id ? next : x)) ?? v);
        // Every kept copy of the call it came from: its detail and its rows in the lists.
        type WithBooking = { booking?: Booking | null };
        const swap = <T extends WithBooking>(c: T): T => (c.booking?.id === b.id ? { ...c, booking: next } : c);
        store.update("call", (v) => {
          const page = v as { calls?: WithBooking[] };
          if (Array.isArray(page.calls)) return page.calls.some((c) => c.booking?.id === b.id) ? { ...page, calls: page.calls.map(swap) } : v;
          return swap(v as WithBooking);
        });
        toast(
          decision === "confirm"
            ? next.hasGuestEmail
              ? `Confirmed. Google sent ${b.guestName} the invitation.`
              : `Confirmed on your calendar. ${b.guestName} has no email address yet, so no invitation went out.`
            : `Declined. The hold for ${b.guestName} is off your calendar.`,
        );
        bumpHistory();
      },
      (error: unknown) => {
        setBusy(null);
        reportError(error);
        toast(error instanceof Error && error.message ? error.message : "Could not reach the server. Nothing was changed.", { tone: "error" });
      },
    );
  };
  return { decide, busy };
}

/** One booking: what, when, how long it is held, and Confirm or Decline while it waits. */
export function BookingCard({ booking: b, compact = false }: { booking: Booking; compact?: boolean }) {
  const { decide, busy } = useDecideBooking();
  const [declining, setDeclining] = useState(false);
  const pending = b.status === "pending";
  const status =
    b.status === "confirmed"
      ? b.hasGuestEmail
        ? "Confirmed. Google sent the invitation."
        : "Confirmed on your calendar"
      : b.status === "declined"
        ? "Declined. The hold is off your calendar."
        : b.status === "expired"
          ? "Released: the hold ran out"
          : b.status === "interview"
            ? "No time was held. You arrange interviews yourself."
            : b.expiresAt
              ? `Held until ${meetingTime(b.expiresAt)}`
              : "Held on your calendar";
  const title = bookingTitle(b);
  if (compact) {
    // One line in the list: what and when, and Confirm. Decline and the details are on the call.
    return (
      <div className="booking compact">
        <span className="booking-icon" aria-hidden="true">
          <Icon name="calendar" size={18} />
        </span>
        <div className="booking-text">
          {b.callId ? (
            <a className="booking-title" href={hrefFor({ name: "call", id: b.callId })} onClick={(e) => b.callId && openCall(e, b.callId)}>
              {title}
            </a>
          ) : (
            <strong className="booking-title">{title}</strong>
          )}
          {b.startsAt ? <span className="booking-when">{meetingTime(b.startsAt)}</span> : null}
        </div>
        {pending ? (
          <button type="button" className="btn btn-primary btn-small" disabled={busy === b.id} onClick={() => decide(b, "confirm")} aria-label={`Confirm ${title}`}>
            {busy === b.id ? "Confirming..." : "Confirm"}
          </button>
        ) : (
          <span className="booking-done" role="status">
            <Icon name="check" size={16} /> {b.status === "confirmed" ? "Confirmed" : b.status === "declined" ? "Declined" : "Done"}
          </span>
        )}
      </div>
    );
  }
  return (
    <div className={`booking${pending ? " pending" : ""}`}>
      <div className="booking-main">
        <span className="booking-icon" aria-hidden="true">
          <Icon name="calendar" size={18} />
        </span>
        <div className="booking-text">
          <strong className="booking-title">{title}</strong>
          {b.startsAt ? <span className="booking-when">{meetingTime(b.startsAt, b.endsAt)}</span> : null}
          {b.reason ? <span className="booking-why">About: {b.reason}</span> : null}
          <span className="booking-status">{status}</span>
          {pending ? (
            <span className="booking-why">
              {b.hasGuestEmail
                ? b.emailIsNew
                  ? "Confirming sends the invitation to the address given on the call."
                  : "Confirming sends the invitation to the address in your contacts."
                : "No email address yet: confirming keeps the time on your calendar without an invitation."}
            </span>
          ) : null}
        </div>
      </div>
      {pending ? (
        declining ? (
          <div className="booking-actions" role="group" aria-label={`Decline ${title}?`}>
            <span className="booking-ask">Remove the hold? {b.guestName.split(" ")[0]} is not told.</span>
            <button type="button" className="btn btn-danger" disabled={busy === b.id} onClick={() => decide(b, "decline")}>
              Decline hold
            </button>
            <button type="button" className="btn" onClick={() => setDeclining(false)}>
              Keep it
            </button>
          </div>
        ) : (
          <div className="booking-actions">
            <button type="button" className="btn btn-primary" disabled={busy === b.id} onClick={() => decide(b, "confirm")}>
              <Icon name="check" size={18} /> {busy === b.id ? "Confirming..." : b.hasGuestEmail ? "Confirm and invite" : "Confirm"}
            </button>
            <button type="button" className="btn" disabled={busy === b.id} onClick={() => setDeclining(true)}>
              Decline
            </button>
          </div>
        )
      ) : null}
    </div>
  );
}

/** The holds still waiting, at the top of the call list. Hidden when there are none or the server has no bookings yet. */
export function PendingHolds() {
  const { api } = useHub();
  const res = useResource("bookings", () => api.pendingBookings(), { live: true });
  // Holds decided here stay in place, saying Confirmed or Declined, until the next refresh.
  const all = res.data ?? [];
  const list = all.filter((b) => b.status === "pending");
  if (all.length === 0) return null;
  const soonest = list
    .map((b) => b.expiresAt)
    .filter((e): e is string => Boolean(e))
    .sort()[0];
  return (
    <section className="holds" aria-labelledby="holds-h">
      <h2 id="holds-h">
        {list.length === 0 ? "No meetings left to confirm" : list.length === 1 ? "1 meeting to confirm" : `${list.length} meetings to confirm`}
        {soonest ? <span className="holds-sub">{list.length === 1 ? "The hold ends" : "The first hold ends"} {untilWords(soonest)}. Open one to decline it.</span> : null}
      </h2>
      <div className="holds-list">
        {all.map((b) => (
          <BookingCard key={b.id} booking={b} compact />
        ))}
      </div>
    </section>
  );
}
