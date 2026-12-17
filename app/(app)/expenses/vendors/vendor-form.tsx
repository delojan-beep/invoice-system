"use client";

import { CheckedForm } from "@/src/ui/checked-form";
import { Btn, Input, Label, Message, Select } from "@/src/ui/controls";
import { useFormAction } from "@/src/ui/use-form-action";
import type { FormState } from "../actions";

export type VendorValues = {
  name: string;
  aliases: string[];
  categoryId: string | null;
  billingCycle: string; // none | monthly | quarterly | yearly
};

/** Create or edit a vendor: its name, the names that appear on bank statements, and its default category. */
export function VendorForm({
  action,
  values,
  categories,
  submitLabel,
}: {
  action: (prev: FormState, formData: FormData) => Promise<FormState>;
  values?: VendorValues;
  categories: { id: string; name: string }[];
  submitLabel: string;
}) {
  const [state, onSubmit, pending] = useFormAction(action);
  return (
    <CheckedForm onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
      <Label text="Name">
        <Input name="name" type="text" required maxLength={120} defaultValue={values?.name ?? ""} />
      </Label>
      <Label text="Default category">
        <Select name="categoryId" defaultValue={values?.categoryId ?? ""}>
          <option value="">No default</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Label>
      <div className="sm:col-span-2">
        <Label text="Names on bank statements" hint="Separate with commas. Matching ignores capitals.">
          <Input name="aliases" type="text" maxLength={1000} defaultValue={values?.aliases.join(", ") ?? ""} />
        </Label>
      </div>
      <Label text="Expected bill" hint="Used for the missing-bill email.">
        <Select name="billingCycle" defaultValue={values?.billingCycle ?? "none"}>
          <option value="none">Not expected</option>
          <option value="monthly">Monthly</option>
          <option value="quarterly">Quarterly</option>
          <option value="yearly">Yearly</option>
        </Select>
      </Label>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <div>
          <Btn type="submit" disabled={pending}>
            {pending ? "Saving…" : submitLabel}
          </Btn>
        </div>
        <Message error={state.error} message={state.message} />
      </div>
    </CheckedForm>
  );
}
