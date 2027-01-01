import { notFound } from "next/navigation";
import { requireAccess } from "@/src/auth/dal";
import { BILL_STATUS_LABELS } from "@/src/domain/expenses";
import { getBill, listAllProjects, listCategories, listVendors } from "@/src/domain/expense-queries";
import { formatDate, formatFileSize } from "@/src/domain/format";
import { formatMoney } from "@/src/domain/money";
import { listCurrencies } from "@/src/domain/staff-queries";
import { ActionButton } from "@/src/ui/action-button";
import { Card } from "@/src/ui/controls";
import { FileName } from "@/src/ui/file-name";
import { recordBillFile, removeBillFile, saveBill, setBillVoid, unmatch } from "../../actions";
import { BillForm } from "../bill-form";
import { BillUploader } from "./bill-uploader";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

export default async function BillPage({ params }: PageProps<"/expenses/bills/[id]">) {
  await requireAccess(["accounts", "admin"]);
  const { id } = await params;
  const data = await getBill(id);
  if (!data) notFound();
  const { bill, files, matches } = data;

  const [vendors, categories, projects, currencies] = await Promise.all([
    listVendors(),
    listCategories(),
    listAllProjects(),
    listCurrencies(),
  ]);
  const currency = currencies.find((c) => c.code === bill.currency_code);
  const money = (minor: number) => (currency ? formatMoney(minor, currency) : `${minor} ${bill.currency_code}`);
  const paidMinor = matches.reduce((sum, m) => sum + m.bill_amount_minor, 0);
  const isVoid = bill.status === "void";

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <p className="text-sm text-ink-600">Bill</p>
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h1 className="text-title font-medium text-ink-900">
            {bill.vendor?.name ?? "Unknown vendor"}
            {bill.reference ? ` · ${bill.reference}` : ""}
          </h1>
          <p className="text-base text-ink-800">
            {money(bill.amount_minor)} · {BILL_STATUS_LABELS[bill.status]}
            {!isVoid && paidMinor > 0 && ` · ${money(paidMinor)} matched`}
          </p>
        </div>
        {bill.project && (
          <p className="text-base text-ink-700 [overflow-wrap:anywhere]">
            Project: {bill.project.name}
            {bill.project.archived_at !== null && " (archived)"}
          </p>
        )}
        <div>
          <ActionButton
            action={setBillVoid.bind(null, bill.id, !isVoid)}
            label={isVoid ? "Unvoid this bill" : "Void this bill"}
            variant={isVoid ? "secondary" : "danger"}
            confirmText={isVoid ? undefined : "Void this bill? It will stop showing as unpaid. You can unvoid it later."}
          />
        </div>
      </div>

      <Card title="Details">
        <BillForm
          action={saveBill.bind(null, bill.id)}
          values={{
            vendorId: bill.vendor_id,
            billDate: bill.bill_date,
            dueDate: bill.due_date,
            reference: bill.reference,
            amountDecimal: (bill.amount_minor / 10 ** (currency?.decimal_places ?? 2)).toFixed(currency?.decimal_places ?? 2),
            currencyCode: bill.currency_code,
            categoryId: bill.category_id,
            projectId: bill.project_id,
            notes: bill.notes,
          }}
          vendors={vendors.map((v) => ({ id: v.id, name: v.name }))}
          categories={categories.map((c) => ({ id: c.id, name: c.name }))}
          projects={projects.map((p) => ({ id: p.id, name: p.name, archived: p.archived_at !== null }))}
          currencies={currencies}
          submitLabel="Save changes"
        />
      </Card>

      <Card title="Files">
        <div className="flex flex-col gap-4">
          {files.length === 0 ? (
            <p className="text-base text-ink-600">No files yet. Attach the bill so the supplier&apos;s copy is on record.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-ink-100">
              {files.map((f) => (
                <li key={f.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <a href={`/expenses/files/${f.id}`} className="flex min-w-0 min-h-11 items-center text-brand-700 hover:underline">
                    <FileName name={f.file_name} />
                  </a>
                  <div className="flex shrink-0 items-center gap-3">
                    <span className="text-sm text-ink-600">{formatFileSize(f.size_bytes)}</span>
                    <ActionButton
                      action={removeBillFile.bind(null, bill.id, f.id)}
                      label="Remove"
                      variant="link"
                      confirmText={`Remove ${f.file_name} from this bill?`}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <BillUploader billId={bill.id} record={recordBillFile.bind(null, bill.id)} />
        </div>
      </Card>

      <Card title="Matched charges">
        {matches.length === 0 ? (
          <p className="text-base text-ink-600">
            Nothing matched yet. <a href="/expenses" className="text-brand-700 underline">Reconcile</a> pairs a bank charge with this bill.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-ink-100">
            {matches.map((m) => {
              const t = m.transaction;
              return (
                <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="text-base text-ink-900 break-words">{t?.description}</p>
                    <p className="text-sm text-ink-600">
                      {t ? formatDate(`${t.booked_on}T00:00:00Z`, "UTC") : ""} · {t?.bank_account?.name}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-base text-ink-800">{money(m.bill_amount_minor)}</span>
                    <ActionButton action={unmatch.bind(null, m.id)} label="Unmatch" variant="link" confirmText="Unmatch this charge from the bill?" />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
