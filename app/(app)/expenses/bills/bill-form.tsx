"use client";

import { useFormAction } from "@/src/ui/use-form-action";
import { CheckedForm } from "@/src/ui/checked-form";
import { Btn, Input, Label, Message, Select, Textarea } from "@/src/ui/controls";
import type { FormState } from "../actions";

type Option = { id: string; name: string };

export type BillFormValues = {
  vendorId: string;
  /** A vendor name to create, for example one read from a bill. */
  newVendor?: string;
  billDate: string;
  dueDate: string | null;
  reference: string | null;
  amountDecimal: string;
  currencyCode: string;
  categoryId: string | null;
  projectId: string | null;
  notes: string | null;
};

/** Create or edit a bill. The vendor can be picked, or typed as a new one. */
export function BillForm({
  action,
  values,
  vendors,
  categories,
  projects,
  currencies,
  submitLabel,
}: {
  action: (prev: FormState, formData: FormData) => Promise<FormState>;
  values?: BillFormValues;
  vendors: Option[];
  categories: Option[];
  /** Every project. Archived ones are offered only on the bill that already has them. */
  projects: { id: string; name: string; archived: boolean }[];
  currencies: { code: string; name?: string }[];
  submitLabel: string;
}) {
  const [state, onSubmit, pending] = useFormAction(action);

  return (
    // Columns follow the form's own width (a container query), not the screen: on the inbox
    // review page the form sits in a narrow side column, where two columns squeezed the amount.
    <div className="@container">
      <CheckedForm onSubmit={onSubmit} className="grid gap-5 @lg:grid-cols-2">
        <div className="flex flex-col gap-3 @lg:col-span-2">
          <Label text="Vendor" hint="Pick an existing vendor, or type a new name below.">
            <Select name="vendorId" defaultValue={values?.vendorId ?? ""}>
              <option value="">Choose a vendor</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </Select>
          </Label>
          <Label text="Or a new vendor">
            <Input name="newVendor" type="text" maxLength={120} defaultValue={values?.newVendor ?? ""} />
          </Label>
        </div>
  
        <Label text="Bill date">
          <Input name="billDate" type="date" required defaultValue={values?.billDate ?? ""} />
        </Label>
        <Label text="Due date" hint="Optional.">
          <Input name="dueDate" type="date" defaultValue={values?.dueDate ?? ""} />
        </Label>
  
        <div className="grid grid-cols-[minmax(0,1fr)_8rem] gap-3">
          <Label text="Amount">
            <Input name="amount" inputMode="decimal" required defaultValue={values?.amountDecimal ?? ""} placeholder="1,240.00" />
          </Label>
          <Label text="Currency">
            <Select name="currency" required defaultValue={values?.currencyCode ?? ""}>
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
        </div>
  
        <Label text="Supplier's invoice number" hint="As printed on the bill.">
          <Input name="reference" type="text" maxLength={120} defaultValue={values?.reference ?? ""} />
        </Label>
        <Label text="Category">
          <Select name="categoryId" defaultValue={values?.categoryId ?? ""}>
            <option value="">No category</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Label>
        <Label text="Project" hint="One project per bill.">
          <Select name="projectId" defaultValue={values?.projectId ?? ""}>
            <option value="">No project</option>
            {projects
              .filter((p) => !p.archived || p.id === values?.projectId)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.archived ? `${p.name} (archived)` : p.name}
                </option>
              ))}
          </Select>
        </Label>

        <div className="@lg:col-span-2">
          <Label text="Notes">
            <Textarea name="notes" rows={3} maxLength={2000} defaultValue={values?.notes ?? ""} />
          </Label>
        </div>
  
        <div className="flex flex-col gap-2 @lg:col-span-2">
          <div>
            <Btn type="submit" disabled={pending}>
              {pending ? "Saving…" : submitLabel}
            </Btn>
          </div>
          <Message error={state.error} message={state.message} />
        </div>
      </CheckedForm>
    </div>
  );
}
