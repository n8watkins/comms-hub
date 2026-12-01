// Meetings Hazel proposed on calls: a tentative hold on the owner's Google Calendar that he confirms
// (Google then sends the invitation) or declines (the hold is removed). They have their own page,
// reached from the calendar mark in the phone's top bar or the rail, with the holds waiting for a
// decision first and the confirmed meetings still to come after. A call that produced one shows it too.

import { useState } from "react";
import type { Booking } from "../api/types";
import { useResource } from "../app/data";
import { useHub } from "../app/hub";
import { meetingTime, untilWords } from "../lib/format";
import { hrefFor } from "../lib/router";
import { Empty, ListSkeleton, Notice } from "../ui/bits";
import { Icon } from "../ui/icons";
import { openCall } from "./Calls";

const KIND_WORDS: Record<Booking["kind"], string> = { call: "Call", in_person: "In person", interview: "Interview" };

export function bookingTitle(b: Pick<Booking, "kind" | "guestName">): string {
  return b.kind === "interview" ? `Interview request from ${b.guestName}` : `${KIND_WORDS[b.kind]} with ${b.guestName}`;
}

/** The meetings the server reports: waiting holds and confirmed meetings still to come; null when it has none to report. */
export function useMeetings() {
  const { api } = useHub();
  return useResource("bookings", () => api.bookings(), { live: true });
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
        // The meeting stays where it was, now saying what happened.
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

/**
 * Where a meeting stands, in the Worker's own terms (google/bookings.ts, google/calendar.ts): a held
 * time is a tentative event on the owner's calendar with no guest and no notification, so the caller
 * has not been told anything is confirmed; Confirm makes it a real event and Google invites the caller
 * (a call gets a Meet link), which needs an email address; Decline deletes the hold and tells no one; a
 * hold nobody decided is deleted when it runs out.
 */
export function meetingState(b: Booking): { label: string; line: string; tone: "waiting" | "done" | "gone" } {
  const first = b.guestName.split(" ")[0] || "The caller";
  switch (b.status) {
    case "pending":
      return {
        label: "Not confirmed: a hold on your calendar",
        line: b.hasGuestEmail
          ? `Held${b.expiresAt ? ` until ${meetingTime(b.expiresAt)}` : ""}. ${first} has not been told it is confirmed.`
          : `Held${b.expiresAt ? ` until ${meetingTime(b.expiresAt)}` : ""}. There is no email to invite ${first}, so arrange it with them.`,
        tone: "waiting",
      };
    case "confirmed":
      return { label: "Confirmed: on your calendar", line: `Google sent ${first} the invitation${b.kind === "call" ? " with a Meet link" : ""}.`, tone: "done" };
    case "declined":
      return { label: "Declined", line: `The hold was removed from your calendar; ${first} was not told.`, tone: "gone" };
    case "expired":
      return { label: "Hold expired", line: "It was not decided in time, so the hold was removed from your calendar.", tone: "gone" };
    case "interview":
      return { label: "Interview request", line: "Nothing was put on your calendar; you arrange interviews yourself.", tone: "gone" };
  }
}

/** One meeting: what, when, about what, where it stands, and Confirm or Decline while it waits. */
export function BookingCard({ booking: b, showCall = false }: { booking: Booking; showCall?: boolean }) {
  const { decide, busy } = useDecideBooking();
  const [declining, setDeclining] = useState(false);
  const pending = b.status === "pending";
  const state = meetingState(b);
  const title = bookingTitle(b);
  return (
    <div className={`booking ${state.tone}`}>
      <div className="booking-main">
        <span className="booking-icon" aria-hidden="true">
          <Icon name="calendar" size={18} />
        </span>
        <div className="booking-text">
          <strong className="booking-title">{title}</strong>
          {b.startsAt ? <span className="booking-when">{meetingTime(b.startsAt, b.endsAt)}</span> : null}
          {b.reason ? <span className="booking-why">About: {b.reason}</span> : null}
          <div className="booking-state" role={pending ? undefined : "status"}>
            <span className="booking-state-label">
              <Icon name={state.tone === "done" ? "check" : state.tone === "gone" ? "close" : "clock"} size={15} />
              {state.label}
            </span>
            <span className="booking-state-line">{state.line}</span>
          </div>
          {showCall && b.callId ? (
            <a className="booking-call" href={hrefFor({ name: "call", id: b.callId })} onClick={(e) => b.callId && openCall(e, b.callId)}>
              Open the call
            </a>
          ) : null}
        </div>
      </div>
      {pending ? (
        declining ? (
          <div className="booking-actions" role="group" aria-label={`Decline ${title}?`}>
            <span className="booking-ask">Remove the hold from your calendar? {b.guestName.split(" ")[0]} is not told.</span>
            <button type="button" className="btn btn-danger" disabled={busy === b.id} onClick={() => decide(b, "decline")}>
              Remove hold
            </button>
            <button type="button" className="btn" onClick={() => setDeclining(false)}>
              Keep it
            </button>
          </div>
        ) : (
          <div className="booking-actions">
            {/* Without an email address the Worker cannot confirm (there is no one to invite). */}
            {b.hasGuestEmail ? (
              <button type="button" className="btn btn-primary" disabled={busy === b.id} onClick={() => decide(b, "confirm")} aria-label={`Confirm and invite: ${title}`}>
                <Icon name="check" size={18} /> {busy === b.id ? "Confirming..." : "Confirm and invite"}
              </button>
            ) : null}
            <button type="button" className="btn" disabled={busy === b.id} onClick={() => setDeclining(true)} aria-label={`Decline: ${title}`}>
              Decline
            </button>
          </div>
        )
      ) : null}
    </div>
  );
}

/** How many holds wait for a decision; null when the server reports no meetings. */
export function usePendingCount(): number | null {
  const res = useMeetings();
  return res.data ? res.data.filter((b) => b.status === "pending").length : null;
}

/** The Meetings page: holds waiting for a decision, then confirmed meetings still to come. */
export function MeetingsScreen() {
  const res = useMeetings();
  const all = res.data ?? [];
  // A meeting decided here stays in its place, saying Confirmed or Declined, until the next refresh.
  const decided = (b: Booking) => b.status !== "pending" && b.status !== "confirmed";
  const waiting = all.filter((b) => b.status === "pending" || decided(b));
  const coming = all.filter((b) => b.status === "confirmed");
  const pending = all.filter((b) => b.status === "pending");
  const soonest = pending
    .map((b) => b.expiresAt)
    .filter((e): e is string => Boolean(e))
    .sort()[0];
  return (
    <div className="single-pane meetings-page">
      <h1>Meetings</h1>
      <p className="lede">When Hazel holds a time for a caller, it goes on your calendar as a tentative hold. The caller is invited only when you confirm.</p>
      {res.data === null ? (
        res.error ? (
          <Empty
            icon="calendar"
            title="Meetings could not be loaded"
            action={
              <button type="button" className="btn" onClick={res.reload}>
                Try again
              </button>
            }
          >
            {res.error.message}
          </Empty>
        ) : res.loading ? (
          <ListSkeleton rows={2} label="Loading meetings" />
        ) : (
          <Notice icon="calendar">This server does not report meetings yet. Holds still arrive in the call emails.</Notice>
        )
      ) : all.length === 0 ? (
        <Empty icon="calendar" title="No meetings">
          When Hazel offers a caller a time, the hold appears here for you to confirm.
        </Empty>
      ) : (
        <div className="meeting-columns">
          <section className="meeting-group" aria-labelledby="m-wait">
            <h2 id="m-wait" className="group-title">
              <Icon name="calendar" size={16} /> To confirm
              {/* On the heading's line, so both columns' first cards start level on a desktop. */}
              {soonest ? (
                <span className="group-title-note">
                  {pending.length === 1 ? "The hold ends" : "The first hold ends"} {untilWords(soonest)}
                </span>
              ) : null}
            </h2>
            {waiting.length === 0 ? (
              <p className="quiet meeting-none">Nothing waits for you.</p>
            ) : (
              <ul className="meeting-list">
                {waiting.map((b) => (
                  <li key={b.id} className="card">
                    <BookingCard booking={b} showCall />
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="meeting-group" aria-labelledby="m-coming">
            <h2 id="m-coming" className="group-title">
              <Icon name="check" size={16} /> Coming up
            </h2>
            {coming.length === 0 ? (
              <p className="quiet meeting-none">No confirmed meetings yet.</p>
            ) : (
              <ul className="meeting-list">
                {coming.map((b) => (
                  <li key={b.id} className="card">
                    <BookingCard booking={b} showCall />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
