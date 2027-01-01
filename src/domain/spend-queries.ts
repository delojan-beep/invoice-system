import "server-only";
import { createClient } from "@/src/supabase/server";
import type { BillStatus } from "./expenses";
import { baseCurrencyCode, listCategories } from "./expense-queries";
import type { CurrencyInfo } from "./money";
import { summariseSpend, type ExchangeRate, type Period, type SpendBill, type SpendCharge } from "./spend";
import { listCurrencies } from "./staff-queries";

// Reads for the Spend pages. They run with the viewer's own session, so row-level security
// (accounts and admin only) still decides what comes back. Callers check the role first.

const PAGE_SIZE = 1000;
/** Transaction ids per query for matches. Longer lists make the request URL too long for .in(). */
const ID_CHUNK = 100;

/** Reads every row of a query, one page at a time, so no page of results is silently cut off. */
export async function readAll<T>(readPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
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
      .select("id, bill_date, amount_minor, currency_code, status, vendor:vendors(id, name), category:expense_categories(id, name), project:projects(id, name)")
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
    project: b.project ? { id: b.project.id, name: b.project.name } : null,
  }));
}

/** Money-out bank rows booked in the period. Money in is never read here. */
async function readCharges(period: Period) {
  const supabase = await createClient();
  return readAll((from, to) =>
    supabase
      .from("bank_transactions")
      .select("id, booked_on, description, amount_minor, currency_code, no_bill_reason, payment_id")
      .lt("amount_minor", 0)
      .gte("booked_on", period.startDate)
      .lte("booked_on", period.endDate)
      .order("booked_on")
      .order("id")
      .range(from, to),
  );
}

/**
 * Amount already matched to bills, per charge, in the charge's own currency. The charge ids are
 * read in chunks of ID_CHUNK, and each chunk is paged, so every match is read exactly once.
 */
export async function readChargeMatches(transactionIds: string[]): Promise<Map<string, number>> {
  const supabase = await createClient();
  const used = new Map<string, number>();
  for (let i = 0; i < transactionIds.length; i += ID_CHUNK) {
    const chunk = transactionIds.slice(i, i + ID_CHUNK);
    const rows = await readAll((from, to) =>
      supabase
        .from("reconciliation_matches")
        .select("id, transaction_id, charge_amount_minor")
        .in("transaction_id", chunk)
        .order("id")
        .range(from, to),
    );
    for (const m of rows) used.set(m.transaction_id, (used.get(m.transaction_id) ?? 0) + m.charge_amount_minor);
  }
  return used;
}

/** Every stored rate into the base currency for these currencies. The table is small, so it is read in full. */
export async function readRates(base: string, currencies: string[]): Promise<ExchangeRate[]> {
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
  const bankRows = await readCharges(period);
  const [bills, matches, categories, currencies] = await Promise.all([
    readBills(period),
    readChargeMatches(bankRows.map((r) => r.id)),
    listCategories(),
    listCurrencies(),
  ]);
  const charges: SpendCharge[] = bankRows.map((r) => ({
    id: r.id,
    bookedOn: r.booked_on,
    description: r.description,
    amountMinor: r.amount_minor,
    currencyCode: r.currency_code,
    noBillReason: r.no_bill_reason,
    paymentId: r.payment_id,
    matchedMinor: matches.get(r.id) ?? 0,
  }));

  // Rates are needed for bills and charges alike, including charges that end up not explained.
  const foreign = [...new Set([...bills, ...charges].map((item) => item.currencyCode))].filter((code) => code !== base);
  const rates = await readRates(base, foreign);

  const baseCurrency: CurrencyInfo = currencies.find((c) => c.code === base) ?? { code: base, symbol: base, decimal_places: 2 };
  const summary = summariseSpend({ period, base: baseCurrency, currencies, rates, bills, charges, categories });
  return { summary, base: baseCurrency, currencies };
}
