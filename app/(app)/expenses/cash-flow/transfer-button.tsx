"use client";

import { useActionState } from "react";
import { Btn, Message } from "@/src/ui/controls";
import { markTransferIn, undoTransferIn, type TransferState } from "./actions";

/**
 * Marks one incoming payment as a transfer, or undoes that. The accessible name includes the
 * description, so each button can be told apart in a list of similar payments.
 */
export function TransferButton({ transactionId, description, marked }: { transactionId: string; description: string; marked: boolean }) {
  const [state, run, pending] = useActionState<TransferState, FormData>(
    () => (marked ? undoTransferIn(transactionId) : markTransferIn(transactionId)),
    {},
  );
  const label = marked ? "Undo" : "Mark as transfer";
  const pendingLabel = marked ? "Undoing…" : "Marking…";

  return (
    <form action={run} className="inline-flex flex-col items-start gap-1">
      {/* Not `disabled` while saving: a disabled button drops keyboard focus. A second press is ignored instead. */}
      <Btn
        type="submit"
        variant="secondary"
        aria-disabled={pending}
        onClick={(e) => {
          if (pending) e.preventDefault();
        }}
        aria-label={`${label}: ${description}`}
      >
        {pending ? pendingLabel : label}
      </Btn>
      <Message error={state.error} message={state.message} />
    </form>
  );
}
