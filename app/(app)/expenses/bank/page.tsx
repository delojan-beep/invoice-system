import Link from "next/link";
import { requireAccess } from "@/src/auth/dal";
import { listBankAccountsWithImports } from "@/src/domain/expense-queries";
import { formatDateTime } from "@/src/domain/format";
import { listCurrencies } from "@/src/domain/staff-queries";
import { Card } from "@/src/ui/controls";
import { saveBankAccount } from "../actions";
import { BankAccountForm } from "./bank-account-form";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

export default async function BankPage() {
  const viewer = await requireAccess(["accounts", "admin"]);
  const [{ accounts, imports }, currencies] = await Promise.all([listBankAccountsWithImports(), listCurrencies()]);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-title font-medium text-ink-900">Bank</h1>
        <Link
          href="/expenses/bank/import"
          className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand-700 px-4 py-2 text-base font-medium text-on-brand hover:bg-brand-800"
        >
          Import a statement
        </Link>
      </div>

      <Card title="Bank accounts">
        <div className="flex flex-col gap-6">
          {accounts.length === 0 ? (
            <p className="text-base text-ink-600">No bank accounts yet. Add one before importing a statement.</p>
          ) : (
            <ul className="flex flex-col gap-5">
              {accounts.map((a) => (
                <li key={a.id} className="flex flex-col gap-3">
                  <p className="text-base font-medium text-ink-900">
                    {a.name} <span className="font-normal text-ink-600">· {a.currency_code}</span>
                  </p>
                  <BankAccountForm
                    action={saveBankAccount.bind(null, a.id)}
                    name={a.name}
                    currencyCode={a.currency_code}
                    currencies={currencies}
                    submitLabel="Save account"
                  />
                </li>
              ))}
            </ul>
          )}
          <div className="border-t border-ink-200 pt-5">
            <p className="mb-3 text-base font-medium text-ink-900">Add an account</p>
            <BankAccountForm action={saveBankAccount.bind(null, null)} currencies={currencies} submitLabel="Add account" />
          </div>
        </div>
      </Card>

      <Card title="Import history">
        {imports.length === 0 ? (
          <p className="text-base text-ink-600">No statements imported yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-ink-100">
            {imports.map((i) => (
              <li key={i.id} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
                <p className="text-base font-medium text-ink-900 break-all">{i.file_name}</p>
                <p className="text-sm text-ink-600">
                  {formatDateTime(i.created_at, viewer.timezone)} · {i.bank_account?.name} · {i.rows_imported} new,{" "}
                  {i.rows_duplicate} already in the books, {i.rows_auto_flagged} employee payouts
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
