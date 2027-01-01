import { requireAccess } from "@/src/auth/dal";
import { listAllProjects, listCategories, listVendors } from "@/src/domain/expense-queries";
import { listCurrencies } from "@/src/domain/staff-queries";
import { Card } from "@/src/ui/controls";
import { saveBill } from "../../actions";
import { BillForm } from "../bill-form";
import { InboxUploader } from "./inbox-uploader";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

export default async function NewBillPage() {
  await requireAccess(["accounts", "admin"]);
  const [vendors, categories, projects, currencies] = await Promise.all([
    listVendors(),
    listCategories(),
    listAllProjects(),
    listCurrencies(),
  ]);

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
          projects={projects.map((p) => ({ id: p.id, name: p.name, archived: p.archived_at !== null }))}
          currencies={currencies}
          submitLabel="Save bill"
        />
      </Card>
    </div>
  );
}
