import "server-only";
import { createClient } from "@/src/supabase/server";
import { baseCurrencyCode, listBankAccounts } from "./expense-queries";
import { pickAccountId, summariseCashFlow, type CashFlowRow } from "./cash-flow";
import type { CurrencyInfo } from "./money";
import type { Period } from "./spend";
import { readAll, readChargeMatches, readRates } from "./spend-queries";
import { listCurrencies } from "./staff-queries";

// Reads for the Cash flow pages. They run with the viewer's own session, so row-level security
// (accounts and admin only) still decides what comes back. Callers check the role first.

/** Every bank row booked in the period, money in and money out, for all accounts or one. */
async function readBankRows(period: Period, accountId: string | null) {
  const supabase = await createClient();
  return readAll((from, to) => {
    let query = supabase
      .from("bank_transactions")
      .select("id, booked_on, description, bank_account_id, amount_minor, currency_code, no_bill_reason, payment_id, bank_account:bank_accounts(name)")
      .gte("booked_on", period.startDate)
      .lte("booked_on", period.endDate);
    if (accountId) query = query.eq("bank_account_id", accountId);
    return query.order("booked_on").order("id").range(from, to);
  });
}

/**
 * The cash flow for the period. `accountParam` is the account id from the URL; an unknown or
 * malformed one is ignored, so all accounts are shown. Amounts are in the base currency.
 */
export async function loadCashFlow(period: Period, accountParam: string | null) {
  const [base, accounts, currencies] = await Promise.all([baseCurrencyCode(), listBankAccounts(), listCurrencies()]);
  const accountId = pickAccountId(accountParam, accounts.map((a) => a.id));
  const bankRows = await readBankRows(period, accountId);

  const matches = await readChargeMatches(bankRows.filter((r) => r.amount_minor < 0).map((r) => r.id));
  const rows: CashFlowRow[] = bankRows.map((r) => ({
    id: r.id,
    bookedOn: r.booked_on,
    description: r.description,
    bankAccountId: r.bank_account_id,
    bankAccountName: r.bank_account?.name ?? "",
    currencyCode: r.currency_code,
    amountMinor: r.amount_minor,
    noBillReason: r.no_bill_reason,
    paymentId: r.payment_id,
    matchedMinor: matches.get(r.id) ?? 0,
  }));

  const foreign = [...new Set(rows.map((row) => row.currencyCode))].filter((code) => code !== base);
  const rates = await readRates(base, foreign);

  const baseCurrency: CurrencyInfo = currencies.find((c) => c.code === base) ?? { code: base, symbol: base, decimal_places: 2 };
  const summary = summariseCashFlow({ period, base: baseCurrency, currencies, rates, rows, singleAccount: accountId !== null });
  return { summary, base: baseCurrency, currencies, accounts, accountId, rowCount: rows.length };
}

/** The date of each account's latest bank row, ever (not limited to the period), or null when it has none. */
export async function loadLatestBankRows(accountIds: string[]): Promise<Map<string, string | null>> {
  const supabase = await createClient();
  const latest = await Promise.all(
    accountIds.map(async (id) => {
      const { data, error } = await supabase
        .from("bank_transactions")
        .select("booked_on")
        .eq("bank_account_id", id)
        .order("booked_on", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return [id, data?.booked_on ?? null] as const;
    }),
  );
  return new Map(latest);
}
