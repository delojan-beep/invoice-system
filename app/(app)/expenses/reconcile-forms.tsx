"use client";

import { useFormAction } from "@/src/ui/use-form-action";
import { Btn, Input, Label, Message, Select } from "@/src/ui/controls";
import { CheckedForm } from "@/src/ui/checked-form";
import { NO_BILL_REASONS } from "@/src/domain/expenses";
import type { FormState } from "./actions";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

/** Picks an unpaid bill for a charge when the suggestions are not the right one. */
export function ManualMatchForm({
  action,
  bills,
}: {
  action: Action;
  bills: { id: string; label: string }[];
}) {
  const [state, onSubmit, pending] = useFormAction(action);
  return (
    <CheckedForm onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
      <Label text="Bill">
        <Select name="bill" required defaultValue="" className="min-w-64">
          <option value="" disabled>
            Choose a bill
          </option>
          {bills.map((b) => (
            <option key={b.id} value={b.id}>
              {b.label}
            </option>
          ))}
        </Select>
      </Label>
      <Btn type="submit" variant="secondary" disabled={pending}>
        {pending ? "Matching…" : "Match to this bill"}
      </Btn>
      <div className="w-full">
        <Message error={state.error} message={state.message} />
      </div>
    </CheckedForm>
  );
}

/** Marks a charge as needing no bill, with a reason. "Other" needs its own detail. */
export function NoBillForm({ action }: { action: Action }) {
  const [state, onSubmit, pending] = useFormAction(action);
  return (
    <CheckedForm onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
      <Label text="Reason">
        <Select name="reason" required defaultValue="" className="min-w-56">
          <option value="" disabled>
            Choose a reason
          </option>
          {NO_BILL_REASONS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </Select>
      </Label>
      <Label text="Details (for Other)">
        <Input name="detail" type="text" maxLength={200} className="min-w-56" />
      </Label>
      <Btn type="submit" variant="secondary" disabled={pending}>
        {pending ? "Saving…" : "No bill needed"}
      </Btn>
      <div className="w-full">
        <Message error={state.error} message={state.message} />
      </div>
    </CheckedForm>
  );
}
