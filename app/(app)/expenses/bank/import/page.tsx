import { requireAccess } from "@/src/auth/dal";
import { listBankAccounts } from "@/src/domain/expense-queries";
import { listCurrencies } from "@/src/domain/staff-queries";
import { Card } from "@/src/ui/controls";
import { ImportWizard } from "./import-wizard";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

// Reading a PDF statement with Gemini can take a while, and may retry when the service is busy.
export const maxDuration = 300;

export default async function ImportPage({ searchParams }: PageProps<"/expenses/bank/import">) {
  await requireAccess(["accounts", "admin"]);
  const sp = await searchParams;
  const [accounts, currencies] = await Promise.all([listBankAccounts(), listCurrencies()]);
  const initialAccount = typeof sp.account === "string" ? sp.account : "";

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-title font-medium text-ink-900">Import a bank statement</h1>
      {accounts.length === 0 ? (
        <Card>
          <p className="text-base text-ink-700">
            Add a bank account on the <a href="/expenses/bank" className="text-brand-700 underline">Bank page</a> first.
          </p>
        </Card>
      ) : (
        <ImportWizard
          accounts={accounts.map((a) => ({ id: a.id, name: a.name, currencyCode: a.currency_code, csvMapping: a.csv_mapping }))}
          currencies={currencies.map((c) => ({ code: c.code, symbol: c.symbol, decimal_places: c.decimal_places }))}
          initialAccount={initialAccount}
        />
      )}
    </div>
  );
}
