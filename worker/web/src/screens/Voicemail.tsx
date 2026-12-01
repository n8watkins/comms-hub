// Voicemail: every message, newest first, complete in the list: who it is (the number always, the
// contact when there is one), the carrier's verification of the number, every flag (spam included), why
// it went to voicemail, the recording, and what the caller said. New messages are marked until played
// or opened.

import type { CallListItem } from "../api/types";
import { useCallList, useMarkSeen, usePrefetchCall } from "../app/data";
import { useHub } from "../app/hub";
import { ago, formatPhone, listTime } from "../lib/format";
import { hrefFor } from "../lib/router";
import { callerSubParts, callerTitle, carrierWords, flagsOf, whyWords } from "../lib/words";
import { AudioPlayer } from "../ui/AudioPlayer";
import { Empty, Flags, ListSkeleton, Notice } from "../ui/bits";
import { Icon } from "../ui/icons";
import { openCall } from "./Calls";

/** The carrier's word on the caller's number, with a shield; nothing when the Worker does not send it. */
export function Verification({ call }: { call: Pick<CallListItem, "callerAttestation" | "callerAttestationValidated"> }) {
  const words = carrierWords(call);
  if (!words) return null;
  const good = words === "Number verified by carrier";
  return (
    <span className={`verify${good ? " good" : ""}`}>
      <Icon name="shield" size={15} />
      {words}
    </span>
  );
}

/** What the caller said on the recording, or a plain line while it is not there yet. */
export function VoicemailText({ call }: { call: Pick<CallListItem, "voicemailTranscript"> }) {
  return call.voicemailTranscript ? (
    <blockquote className="vm-text">
      <span className="vm-text-label">Transcript</span>
      {call.voicemailTranscript}
    </blockquote>
  ) : (
    <p className="vm-text none">Transcript not available yet.</p>
  );
}

export function VoicemailScreen() {
  const { api, assistant, online } = useHub();
  const list = useCallList("voicemail");
  const markSeen = useMarkSeen();
  const prefetch = usePrefetchCall();
  return (
    <div className="single-pane">
      <h1>Voicemail</h1>
      {!online && list.calls ? <Notice icon="offline">You are offline. Messages from {ago(list.updatedAt)} are shown; playing needs a connection.</Notice> : null}
      {list.error && list.calls && online ? <Notice tone="error">{list.error}</Notice> : null}
      {list.calls === null ? (
        list.error ? (
          <Empty
            icon="voicemail"
            title="Voicemail could not be loaded"
            action={
              <button type="button" className="btn" onClick={list.reload}>
                Try again
              </button>
            }
          >
            {list.error}
          </Empty>
        ) : (
          <ListSkeleton rows={4} label="Loading voicemail" />
        )
      ) : list.calls.length === 0 ? (
        <Empty icon="voicemail" title="No voicemail">
          When a caller leaves a message, it appears here, ready to play, with what they said.
        </Empty>
      ) : (
        <ul className="vm-list">
          {list.calls.map((c) => {
            const title = callerTitle(c);
            const sub = callerSubParts(c);
            // The number shows even when a name does: as the title when there is no name, under it otherwise.
            const number = sub.tel ?? (title === formatPhone(c.from) ? null : formatPhone(c.from) || null);
            const why = whyWords({ ...c, screening: null, endedBy: null }, assistant);
            const unseen = c.seen === false;
            const flags = flagsOf(c);
            return (
              <li key={c.id}>
                <article className={`vm-item${unseen ? " unseen" : ""}`} aria-labelledby={`vm-${c.id}`}>
                  <div className="vm-top">
                    {unseen ? <span className="unseen-dot" aria-hidden="true" /> : null}
                    <a id={`vm-${c.id}`} href={hrefFor({ name: "call", id: c.id })} onClick={(e) => openCall(e, c.id)} onPointerDown={() => prefetch(c.id)}>
                      {title}
                      {unseen ? <span className="sr-only">, new</span> : null}
                    </a>
                    {c.contact ? (
                      <span className="in-contacts" title="In your Google contacts">
                        <Icon name="contact" size={15} />
                        <span className="sr-only">in your contacts</span>
                      </span>
                    ) : null}
                    <span className="when num">{listTime(c.startedAt)}</span>
                  </div>
                  {sub.org || number ? (
                    <p className="vm-who">
                      {sub.org ? (number ? `${sub.org}, ` : sub.org) : null}
                      {number ? <span className="nowrap num">{number}</span> : null}
                    </p>
                  ) : null}
                  {c.callerAttestation !== undefined || flags.length > 0 ? (
                    <div className="vm-facts">
                      <Verification call={c} />
                      <Flags flags={flags} />
                    </div>
                  ) : null}
                  {why ? <p className="vm-why">{why}</p> : null}
                  {c.audio === "ready" ? (
                    <AudioPlayer src={api.audioUrl(c.id)} label={`voicemail from ${title}`} knownSecs={c.recordingSecs} onPlay={unseen ? () => markSeen(c.id) : undefined} />
                  ) : (
                    <p className="vm-why">The recording is still being saved.</p>
                  )}
                  <VoicemailText call={c} />
                </article>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
