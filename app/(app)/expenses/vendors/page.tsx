import { requireAccess } from "@/src/auth/dal";
import { listCategories, listVendors } from "@/src/domain/expense-queries";
import { Card } from "@/src/ui/controls";
import { saveVendor } from "../actions";
import { VendorForm } from "./vendor-form";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

export default async function VendorsPage() {
  await requireAccess(["accounts", "admin"]);
  const [vendors, categories] = await Promise.all([listVendors(), listCategories()]);
  const categoryList = categories.map((c) => ({ id: c.id, name: c.name }));

  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-title font-medium text-ink-900">Vendors</h1>

      <Card title="Add a vendor">
        <VendorForm action={saveVendor.bind(null, null)} categories={categoryList} submitLabel="Add vendor" />
      </Card>

      <Card title={`${vendors.length} vendor${vendors.length === 1 ? "" : "s"}`}>
        {vendors.length === 0 ? (
          <p className="text-base text-ink-600">No vendors yet.</p>
        ) : (
          <div className="flex flex-col gap-6">
            {vendors.map((v) => (
              <details key={v.id} className="group rounded-lg border border-ink-200 p-4">
                <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-base font-medium text-ink-900">
                  <span>{v.name}</span>
                  <span className="text-sm font-normal text-ink-600">
                    {v.category?.name ?? "No default category"}
                    {v.billing_cycle !== "none" ? ` · ${v.billing_cycle}` : ""}
                  </span>
                </summary>
                <div className="mt-4">
                  <VendorForm
                    action={saveVendor.bind(null, v.id)}
                    values={{
                      name: v.name,
                      aliases: v.aliases,
                      categoryId: v.default_category_id,
                      billingCycle: v.billing_cycle,
                    }}
                    categories={categoryList}
                    submitLabel="Save vendor"
                  />
                </div>
              </details>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
