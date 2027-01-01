import Link from "next/link";
import { requireAccess } from "@/src/auth/dal";
import { BILL_STATUS_LABELS, type BillStatus } from "@/src/domain/expenses";
import { listAllProjects, listBillsWithTotals, listVendors } from "@/src/domain/expense-queries";
import { formatDate } from "@/src/domain/format";
import { formatMoney } from "@/src/domain/money";
import { listCurrencies } from "@/src/domain/staff-queries";
import { Card } from "@/src/ui/controls";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

const STATUSES: BillStatus[] = ["unpaid", "paid", "void"];

export default async function BillsPage({ searchParams }: PageProps<"/expenses/bills">) {
  await requireAccess(["accounts", "admin"]);
  const sp = await searchParams;
  const status = STATUSES.find((s) => s === sp.status);
  const vendorParam = typeof sp.vendor === "string" && /^[0-9a-f-]{36}$/i.test(sp.vendor) ? sp.vendor : undefined;
  // "none" means bills without a project. Anything else must be a project id; other values are ignored.
  const projectParam =
    sp.project === "none" ? "none" : typeof sp.project === "string" && /^[0-9a-f-]{36}$/i.test(sp.project) ? sp.project : undefined;

  const [bills, vendors, projects, currencies] = await Promise.all([
    listBillsWithTotals({ status, vendor: vendorParam, project: projectParam }),
    listVendors(),
    listAllProjects(),
    listCurrencies(),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-title font-medium text-ink-900">Bills</h1>
        <Link href="/expenses/bills/new" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand-700 px-4 py-2 text-base font-medium text-on-brand hover:bg-brand-800">
          New bill
        </Link>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter bills">
        <label className="flex max-w-full flex-col gap-1 text-base font-medium text-ink-700">
          Status
          <select name="status" defaultValue={status ?? ""} className="min-h-11 max-w-full rounded-lg border border-ink-400 bg-surface px-3 text-base text-ink-900">
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {BILL_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex max-w-full flex-col gap-1 text-base font-medium text-ink-700">
          Vendor
          <select name="vendor" defaultValue={vendorParam ?? ""} className="min-h-11 max-w-full rounded-lg border border-ink-400 bg-surface px-3 text-base text-ink-900">
            <option value="">All vendors</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex max-w-full flex-col gap-1 text-base font-medium text-ink-700">
          Project
          <select name="project" defaultValue={projectParam ?? ""} className="min-h-11 max-w-full rounded-lg border border-ink-400 bg-surface px-3 text-base text-ink-900">
            <option value="">All projects</option>
            <option value="none">No project</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.archived_at !== null ? `${p.name} (archived)` : p.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="inline-flex min-h-11 items-center rounded-lg border border-ink-400 bg-surface px-4 text-base font-medium text-ink-800 hover:bg-ink-50">
          Show
        </button>
      </form>

      <Card title={`${bills.length} bill${bills.length === 1 ? "" : "s"}`}>
        {bills.length === 0 ? (
          <p className="text-base text-ink-600">No bills match these filters.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-ink-100">
            {bills.map((b) => {
              const currency = currencies.find((c) => c.code === b.currency_code);
              return (
                <li key={b.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <Link href={`/expenses/bills/${b.id}`} className="inline-flex min-h-11 items-center font-medium text-brand-700 hover:underline">
                      {b.vendor?.name ?? "Unknown vendor"}
                      {b.reference ? ` · ${b.reference}` : ""}
                    </Link>
                    <p className="text-sm text-ink-600 [overflow-wrap:anywhere]">
                      {formatDate(`${b.bill_date}T00:00:00Z`, "UTC")}
                      {b.category ? ` · ${b.category.name}` : ""}
                      {b.project ? ` · ${b.project.name}` : ""}
                    </p>
                  </div>
                  <p className="text-base text-ink-800">
                    {currency ? formatMoney(b.amount_minor, currency) : `${b.amount_minor} ${b.currency_code}`} ·{" "}
                    {BILL_STATUS_LABELS[b.status]}
                    {b.status !== "void" && b.paid_minor > 0 && b.status === "unpaid" && " (part paid)"}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
