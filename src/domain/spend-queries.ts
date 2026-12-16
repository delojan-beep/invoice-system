import "server-only";
import { createClient } from "@/src/supabase/server";
import type { BillStatus } from "./expenses";
import { baseCurrencyCode } from "./expense-queries";
import type { CurrencyInfo } from "./money";
import { summariseSpend, type ExchangeRate, type Period, type SpendBill } from "./spend";
import { listCurrencies } from "./staff-queries";

// Reads for the Spend pages. They run with the viewer's own session, so row-level security
// (accounts and admin only) still decides what comes back. Callers check the role first.

const PAGE_SIZE = 1000;

/** Reads every row of a query, one page at a time, so no page of results is silently cut off. */
async function readAll<T>(readPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await readPage(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

/** Bills dated in the period, without voided ones. Paid and unpaid bills both count as spend. */
async function readBills(period: Period): Promise<SpendBill[]> {
  const supabase = await createClient();
  const rows = await readAll((from, to) =>
    supabase
      .from("bills")
      .select("id, bill_date, amount_minor, currency_code, status, vendor:vendors(id, name), category:expense_categories(id, name)")
      .gte("bill_date", period.startDate)
      .lte("bill_date", period.endDate)
      .neq("status", "void")
      .order("bill_date")
      .order("id")
      .range(from, to),
  );
  return rows.map((b) => ({
    id: b.id,
    billDate: b.bill_date,
    amountMinor: b.amount_minor,
    currencyCode: b.currency_code,
    status: b.status as BillStatus,
    vendor: b.vendor ? { id: b.vendor.id, name: b.vendor.name } : null,
    category: b.category ? { id: b.category.id, name: b.category.name } : null,
  }));
}

/** Every stored rate into the base currency for these currencies. The table is small, so it is read in full. */
async function readRates(base: string, currencies: string[]): Promise<ExchangeRate[]> {
  if (currencies.length === 0) return [];
  const supabase = await createClient();
  const rows = await readAll((from, to) =>
    supabase
      .from("exchange_rates")
      .select("rate_date, from_currency, rate")
      .eq("to_currency", base)
      .in("from_currency", currencies)
      .order("rate_date")
      .order("from_currency")
      .range(from, to),
  );
  return rows.map((r) => ({ rate_date: r.rate_date, from_currency: r.from_currency, rate: Number(r.rate) }));
}

/** The spend summary for the period, in the base currency (settings `base_currency`). */
export async function loadSpend(period: Period) {
  const base = await baseCurrencyCode();
  const [bills, currencies] = await Promise.all([readBills(period), listCurrencies()]);
  const foreign = [...new Set(bills.map((b) => b.currencyCode))].filter((code) => code !== base);
  const rates = await readRates(base, foreign);

  const baseCurrency: CurrencyInfo = currencies.find((c) => c.code === base) ?? { code: base, symbol: base, decimal_places: 2 };
  const summary = summariseSpend({ period, base: baseCurrency, currencies, rates, bills });
  return { summary, base: baseCurrency, currencies };
}
