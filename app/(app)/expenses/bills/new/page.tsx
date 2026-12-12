import { requireAccess } from "@/src/auth/dal";
import { listCategories, listVendors } from "@/src/domain/expense-queries";
import { listCurrencies } from "@/src/domain/staff-queries";
import { Card } from "@/src/ui/controls";
import { saveBill } from "../../actions";
import { BillForm } from "../bill-form";
import { InboxUploader } from "./inbox-uploader";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

export default async function NewBillPage() {
  await requireAccess(["accounts", "admin"]);
  const [vendors, categories, currencies] = await Promise.all([listVendors(), listCategories(), listCurrencies()]);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-title font-medium text-ink-900">New bill</h1>
      <Card title="Upload">
        <InboxUploader />
      </Card>
      <Card title="Or type it in">
        <BillForm
          action={saveBill.bind(null, null)}
          vendors={vendors.map((v) => ({ id: v.id, name: v.name }))}
          categories={categories.map((c) => ({ id: c.id, name: c.name }))}
          currencies={currencies}
          submitLabel="Save bill"
        />
      </Card>
    </div>
  );
}
