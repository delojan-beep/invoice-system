"use client";

import { CheckedForm } from "@/src/ui/checked-form";
import { Btn, Input, Label, Message, Select } from "@/src/ui/controls";
import { useFormAction } from "@/src/ui/use-form-action";
import type { FormState } from "../actions";

/** Create or edit a bank account: its name and currency. Statements are imported into one account each. */
export function BankAccountForm({
  action,
  name,
  currencyCode,
  currencies,
  submitLabel,
}: {
  action: (prev: FormState, formData: FormData) => Promise<FormState>;
  name?: string;
  currencyCode?: string;
  currencies: { code: string }[];
  submitLabel: string;
}) {
  const [state, onSubmit, pending] = useFormAction(action);
  return (
    <CheckedForm onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
      <Label text="Account name">
        <Input name="name" type="text" required maxLength={120} defaultValue={name ?? ""} className="min-w-56" />
      </Label>
      <Label text="Currency">
        <Select name="currency" required defaultValue={currencyCode ?? ""}>
          <option value="" disabled>
            Choose
          </option>
          {currencies.map((c) => (
            <option key={c.code} value={c.code}>
              {c.code}
            </option>
          ))}
        </Select>
      </Label>
      <Btn type="submit" variant="secondary" disabled={pending}>
        {pending ? "Saving…" : submitLabel}
      </Btn>
      <div className="w-full">
        <Message error={state.error} message={state.message} />
      </div>
    </CheckedForm>
  );
}
