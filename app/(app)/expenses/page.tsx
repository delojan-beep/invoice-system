import Link from "next/link";
import { requireAccess } from "@/src/auth/dal";
import { BILL_STATUS_LABELS } from "@/src/domain/expenses";
import { listMissingVendors, loadReconcile, listBankAccounts } from "@/src/domain/expense-queries";
import { formatDate } from "@/src/domain/format";
import { previousMonth } from "@/src/domain/missing-bills";
import { formatMoney } from "@/src/domain/money";
import { listCurrencies } from "@/src/domain/staff-queries";
import { ActionButton } from "@/src/ui/action-button";
import { Card } from "@/src/ui/controls";
import { clearNoBill, matchCharge, markNoBill, matchChargeToBill } from "./actions";
import { ManualMatchForm, NoBillForm } from "./reconcile-forms";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

export default async function ReconcilePage({ searchParams }: PageProps<"/expenses">) {
  await requireAccess(["accounts", "admin"]);
  const sp = await searchParams;
  const pick = (key: string) => {
    const v = sp[key];
    return typeof v === "string" ? v : undefined;
  };
  const account = pick("account") && /^[0-9a-f-]{36}$/i.test(pick("account")!) ? pick("account") : undefined;
  const month = pick("month") && /^\d{4}-\d{2}$/.test(pick("month")!) ? pick("month") : undefined;

  // Last month's expected bills: the month before today (UTC).
  const missingMonth = previousMonth(new Date().toISOString().slice(0, 10));
  const [{ charges, bills, noBill }, accounts, currencies, missingVendors] = await Promise.all([
    loadReconcile({ account, month }),
    listBankAccounts(),
    listCurrencies(),
    listMissingVendors(missingMonth),
  ]);
  const money = (minor: number, code: string) => {
    const currency = currencies.find((c) => c.code === code);
    return currency ? formatMoney(minor, currency) : `${minor} ${code}`;
  };
  const billById = new Map(bills.map((b) => [b.id, b]));
  const billOptions = bills
    .filter((b) => b.remainingMinor > 0)
    .map((b) => ({ id: b.id, label: `${b.vendorName}${b.reference ? ` · ${b.reference}` : ""} · ${money(b.remainingMinor, b.currencyCode)} left` }));

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        <h1 className="text-title font-medium text-ink-900">Reconcile</h1>
        <p className="text-base text-ink-700">
          {charges.length} charge{charges.length === 1 ? "" : "s"} without a bill · {bills.length} bill
          {bills.length === 1 ? "" : "s"} not paid
        </p>
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter charges">
          <label className="flex flex-col gap-1 text-base font-medium text-ink-700">
            Bank account
            <select name="account" defaultValue={account ?? ""} className="min-h-11 rounded-lg border border-ink-400 bg-surface px-3 text-base text-ink-900">
              <option value="">All accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-base font-medium text-ink-700">
            Month
            <input type="month" name="month" defaultValue={month ?? ""} className="min-h-11 rounded-lg border border-ink-400 bg-surface px-3 text-base text-ink-900" />
          </label>
          <button type="submit" className="inline-flex min-h-11 items-center rounded-lg border border-ink-400 bg-surface px-4 text-base font-medium text-ink-800 hover:bg-ink-50">
            Show
          </button>
        </form>
      </div>

      {missingVendors.length > 0 && (
        <Card title="Bills expected but missing">
          <div className="flex flex-col gap-3">
            <p className="text-base text-ink-700">No bill yet for the period shown.</p>
            <ul className="flex flex-col divide-y divide-ink-100">
              {missingVendors.map((v) => (
                <li key={v.id} className="py-1 first:pt-0 last:pb-0">
                  <Link href={`/expenses/bills?vendor=${v.id}`} className="inline-flex min-h-11 items-center font-medium text-brand-700 hover:underline">
                    {v.name}
                  </Link>
                  <span className="text-base text-ink-700"> — no bill dated in {v.windowLabel}</span>
                </li>
              ))}
            </ul>
          </div>
        </Card>
      )}

      <Card title="Charges without a bill">
        {charges.length === 0 ? (
          <p className="text-base text-ink-600">Every charge here has a bill or a reason. Nothing to do.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-ink-100">
            {charges.map((c) => (
              <li key={c.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <div className="min-w-0">
                    <p className="font-medium text-ink-900 break-words">{c.description}</p>
                    <p className="text-sm text-ink-600">
                      {formatDate(`${c.bookedOn}T00:00:00Z`, "UTC")} · {c.bankAccountName}
                      {c.counterparty ? ` · ${c.counterparty}` : ""}
                    </p>
                  </div>
                  <p className="whitespace-nowrap text-base font-medium text-ink-900">
                    {money(c.amountMinor, c.currencyCode)} <span className="text-sm font-normal text-ink-600">out</span>
                    {c.remainingMinor !== c.amountMinor && (
                      <span className="block text-sm font-normal text-ink-600">{money(c.remainingMinor, c.currencyCode)} left to allocate</span>
                    )}
                  </p>
                </div>

                {c.suggestions.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <p className="text-sm font-medium uppercase tracking-wide text-ink-600">Suggested bills</p>
                    <ul className="flex flex-col gap-2">
                      {c.suggestions.map((s) => {
                        const bill = billById.get(s.billId);
                        if (!bill) return null;
                        return (
                          <li key={s.billId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ink-200 px-3 py-2">
                            <div className="min-w-0">
                              <p className="text-base text-ink-900">
                                {bill.vendorName}
                                {bill.reference ? ` · ${bill.reference}` : ""} · {money(bill.remainingMinor, bill.currencyCode)}
                              </p>
                              <p className="text-sm text-ink-600">{s.reason}</p>
                            </div>
                            <ActionButton action={matchCharge.bind(null, c.id, s.billId)} label="Match" pendingLabel="Matching…" />
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}

                <details className="group">
                  <summary className="inline-flex min-h-11 cursor-pointer items-center text-base font-medium text-brand-700 hover:underline">
                    Find another bill, or mark no bill needed
                  </summary>
                  <div className="mt-2 flex flex-col gap-5">
                    {billOptions.length > 0 && (
                      <ManualMatchForm action={matchChargeToBill.bind(null, c.id)} bills={billOptions} />
                    )}
                    <NoBillForm action={markNoBill.bind(null, c.id)} />
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {noBill.length > 0 && (
        <Card title="Marked no bill needed">
          <ul className="flex flex-col divide-y divide-ink-100">
            {noBill.map((n) => (
              <li key={n.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="text-base text-ink-900 break-words">{n.description}</p>
                  <p className="text-sm text-ink-600">
                    {formatDate(`${n.bookedOn}T00:00:00Z`, "UTC")} · {n.reason} · {money(n.amountMinor, n.currencyCode)} out
                  </p>
                </div>
                <ActionButton action={clearNoBill.bind(null, n.id)} label="Undo" pendingLabel="Undoing…" />
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Bills not paid">
        {bills.length === 0 ? (
          <p className="text-base text-ink-600">Every bill is paid or void.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-ink-100">
            {bills.map((b) => (
              <li key={b.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
                <Link href={`/expenses/bills/${b.id}`} className="inline-flex min-h-11 items-center font-medium text-brand-700 hover:underline">
                  {b.vendorName}
                  {b.reference ? ` · ${b.reference}` : ""}
                </Link>
                <span className="text-base text-ink-700">
                  {formatDate(`${b.billDate}T00:00:00Z`, "UTC")} · {money(b.remainingMinor, b.currencyCode)} left of{" "}
                  {money(b.amountMinor, b.currencyCode)} · {BILL_STATUS_LABELS[b.status]}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
