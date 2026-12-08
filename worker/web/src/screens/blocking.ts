// Blocking and unblocking from anywhere in the app. Both act at once and are undone in place: a call's
// Block becomes Unblock, and a number unblocked on the list stays there with "Block again" until the
// owner leaves. The history then reloads from the server; the sentence is announced, not shown.

import { useCallback, useState } from "react";
import { useHub } from "../app/hub";
import { formatPhone } from "../lib/format";

export function useBlockActions(after?: () => void) {
  const { api, toast, bumpHistory, reportError } = useHub();
  const [busy, setBusy] = useState(false);

  const done = useCallback(() => {
    bumpHistory();
    after?.();
  }, [bumpHistory, after]);

  const block = useCallback(
    (number: string, note: string | null, then?: () => void) => {
      setBusy(true);
      api.block(number, note ?? undefined).then(
        () => {
          setBusy(false);
          done();
          then?.();
          toast(`Blocked ${formatPhone(number)}. Calls from it are declined without ringing.`);
        },
        (error: unknown) => {
          setBusy(false);
          reportError(error);
          toast(`Could not block ${formatPhone(number)}. Nothing changed. Try again.`, { tone: "error" });
        },
      );
    },
    [api, done, toast, reportError],
  );

  const unblock = useCallback(
    (number: string, then?: () => void) => {
      setBusy(true);
      api.unblock(number).then(
        () => {
          setBusy(false);
          done();
          then?.();
          toast(`Unblocked ${formatPhone(number)}. Calls from it ring through again.`);
        },
        (error: unknown) => {
          setBusy(false);
          reportError(error);
          toast(`Could not unblock ${formatPhone(number)}. Nothing changed. Try again.`, { tone: "error" });
        },
      );
    },
    [api, done, toast, reportError],
  );

  return { block, unblock, busy };
}
