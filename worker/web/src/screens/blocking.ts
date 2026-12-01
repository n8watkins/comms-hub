// Blocking and unblocking from anywhere in the app. Both act at once and offer Undo, because both are
// easy to reverse; the history then reloads from the server.

import { useCallback, useEffect, useRef, useState } from "react";
import { useHub } from "../app/hub";
import { formatPhone } from "../lib/format";

export function useBlockActions(after?: () => void) {
  const { api, toast, bumpHistory, reportError } = useHub();
  const [busy, setBusy] = useState(false);

  const done = useCallback(() => {
    bumpHistory();
    after?.();
  }, [bumpHistory, after]);

  // Undo of a block calls unblock, which is defined below; a ref breaks the cycle.
  const unblockRef = useRef<(n: string) => void>(() => undefined);

  const block = useCallback(
    (number: string, note: string | null) => {
      setBusy(true);
      api.block(number, note ?? undefined).then(
        () => {
          setBusy(false);
          done();
          toast(`Blocked ${formatPhone(number)}. Calls from it are declined without ringing.`, { action: { label: "Undo", run: () => unblockRef.current(number) } });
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
    (number: string) => {
      setBusy(true);
      api.unblock(number).then(
        () => {
          setBusy(false);
          done();
          toast(`Unblocked ${formatPhone(number)}. Calls from it ring through again.`, { action: { label: "Undo", run: () => block(number, null) } });
        },
        (error: unknown) => {
          setBusy(false);
          reportError(error);
          toast(`Could not unblock ${formatPhone(number)}. Nothing changed. Try again.`, { tone: "error" });
        },
      );
    },
    [api, done, toast, reportError, block],
  );
  useEffect(() => {
    unblockRef.current = unblock;
  }, [unblock]);

  return { block, unblock, busy };
}
