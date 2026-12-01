// Voicemail: every message, newest first, each playable right in the list. New messages are marked until
// played or opened.

import { useCallList, useMarkSeen, usePrefetchCall } from "../app/data";
import { Icon } from "../ui/icons";
import { useHub } from "../app/hub";
import { ago, listTime } from "../lib/format";
import { hrefFor } from "../lib/router";
import { callerSubParts, callerTitle, whyWords } from "../lib/words";
import { AudioPlayer } from "../ui/AudioPlayer";
import { Empty, ListSkeleton, Notice } from "../ui/bits";
import { openCall } from "./Calls";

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
          When a caller leaves a message, it appears here, ready to play.
        </Empty>
      ) : (
        <ul className="vm-list">
          {list.calls.map((c) => {
            const title = callerTitle(c);
            const sub = callerSubParts(c);
            const why = whyWords({ ...c, screening: null, endedBy: null }, assistant);
            const unseen = c.seen === false;
            return (
              <li key={c.id}>
                <div className={`vm-item${unseen ? " unseen" : ""}`}>
                  <div className="vm-top">
                    {unseen ? <span className="unseen-dot" aria-hidden="true" /> : null}
                    <a href={hrefFor({ name: "call", id: c.id })} onClick={(e) => openCall(e, c.id)} onPointerDown={() => prefetch(c.id)}>
                      {unseen ? <span className="sr-only">New: </span> : null}
                      {title}
                    </a>
                    {c.contact ? (
                      <span className="in-contacts" title="In your Google contacts">
                        <Icon name="contact" size={15} />
                        <span className="sr-only">in your contacts</span>
                      </span>
                    ) : null}
                    <span className="when num">{listTime(c.startedAt)}</span>
                  </div>
                  {c.audio === "ready" ? (
                    <AudioPlayer src={api.audioUrl(c.id)} label={`voicemail from ${title}`} knownSecs={c.recordingSecs} onPlay={unseen ? () => markSeen(c.id) : undefined} />
                  ) : (
                    <p className="vm-why">The recording is still being saved.</p>
                  )}
                  {sub.org || sub.tel || why ? (
                    <p className="vm-why">
                      {sub.org ? `${sub.org}${sub.tel ? ", " : ". "}` : null}
                      {sub.tel ? <span className="nowrap">{sub.tel}.</span> : null}
                      {why ? ` ${why}` : null}
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
